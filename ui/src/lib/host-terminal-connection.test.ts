// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Row = { text: string; wrapped: boolean };
type Link = { text: string; range: { start: { x: number; y: number }; end: { x: number; y: number } }; activate(event: MouseEvent, text: string): void };
const xterm = vi.hoisted(() => ({
  instance: null as null | {
    keyHandler: (event: KeyboardEvent) => boolean;
    selection: string;
    pasted: string[];
    options: Record<string, unknown>;
    cols: number;
    rows: Row[];
    links(y: number): Link[] | undefined;
  },
}));

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    keyHandler: (event: KeyboardEvent) => boolean = () => true;
    selection = "";
    pasted: string[] = [];
    cols = 80;
    rows: { text: string; wrapped: boolean }[] = [];
    data: (data: string) => void = () => {};
    provider: { provideLinks(y: number, callback: (links: never) => void): void } | null = null;
    constructor(public options: Record<string, unknown>) { xterm.instance = this as never; }
    loadAddon() {}
    onData(handler: (data: string) => void) { this.data = handler; }
    registerLinkProvider(provider: NonNullable<typeof this.provider>) { this.provider = provider; return { dispose() {} }; }
    links(y: number) { let found: unknown; this.provider!.provideLinks(y, links => { found = links; }); return found; }
    get buffer() {
      const { rows, cols } = this;
      return { active: { getNullCell: () => ({}), getLine: (y: number) => rows[y] && {
        isWrapped: rows[y].wrapped, length: cols,
        getCell: (x: number) => ({ getWidth: () => 1, getChars: () => rows[y].text[x] ?? "" }),
      } } };
    }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { this.keyHandler = handler; }
    hasSelection() { return this.selection.length > 0; }
    getSelection() { return this.selection; }
    clearSelection() { this.selection = ""; }
    paste(text: string) { this.pasted.push(text); this.data(text); }
    open() {}
    focus() {}
    write() {}
    dispose() {}
  },
}));

class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) { this.sent.push(data); }
  close() {}
}

const clipboard = { writeText: vi.fn(async (_text: string) => {}), readText: vi.fn(async () => "pasted text") };

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
  clipboard.writeText.mockReset().mockImplementation(async () => {});
  clipboard.readText.mockReset().mockImplementation(async () => "pasted text");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function connection() {
  const { HostTerminalConnection } = await import("./host-terminal-connection");
  const current = new HostTerminalConnection({ id: "s", token: "t", wsPath: "/ws", expiresAt: "" } as never, () => {});
  const socket = (current as unknown as { ws: FakeSocket }).ws;
  socket.onmessage?.({ data: JSON.stringify({ type: "ready" }) });
  const element = (current as unknown as { element: HTMLElement }).element;
  const notify = vi.fn();
  const node = document.createElement("div");
  current.attach(node, notify);
  const inputs = () => socket.sent.map(frame => JSON.parse(frame)).filter(frame => frame.type === "input").map(frame => frame.data);
  return { current, element, term: xterm.instance!, notify, inputs };
}
const rightClick = (element: HTMLElement) => element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const key = (key: string) => ({ type: "keydown", key, ctrlKey: true, altKey: false, shiftKey: false }) as KeyboardEvent;

it("sends Ctrl+C to the shell even when text is selected, and leaves Ctrl+V to the browser", async () => {
  const { term } = await connection();
  term.selection = "chosen";
  expect(term.keyHandler(key("c"))).toBe(true);
  expect(term.keyHandler(key("v"))).toBe(false);
  expect(term.options.rightClickSelectsWord).toBe(false);
});

it("copies the selection on right-click", async () => {
  const { element, term } = await connection();
  term.selection = "chosen";
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  element.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith("chosen"));
  expect(term.selection).toBe("");
  expect(clipboard.readText).not.toHaveBeenCalled();
});

it("pastes on right-click when nothing is selected", async () => {
  const { element, term } = await connection();
  element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(term.pasted).toEqual(["pasted text"]));
  expect(clipboard.writeText).not.toHaveBeenCalled();
});

it("sends Enter typed while a right-click paste waits for the clipboard after the pasted text", async () => {
  const { current, element, term, inputs } = await connection();
  const read = deferred<string>();
  clipboard.readText.mockImplementation(() => read.promise);
  rightClick(element);
  current.input("\r");
  expect(inputs()).toEqual([]);
  read.resolve("verification-code");
  await vi.waitFor(() => expect(inputs()).toEqual(["verification-code", "\r"]));
  expect(term.pasted).toEqual(["verification-code"]);
});

it("says so when the clipboard cannot be read, and still sends the held keys", async () => {
  const { current, element, notify, inputs } = await connection();
  const read = deferred<string>();
  clipboard.readText.mockImplementation(() => read.promise);
  rightClick(element);
  current.input("\r");
  read.reject(new DOMException("denied", "NotAllowedError"));
  await vi.waitFor(() => expect(inputs()).toEqual(["\r"]));
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("無法讀取剪貼簿"));
});

it("stops holding keys when the clipboard never answers and drops the late paste", async () => {
  vi.useFakeTimers();
  const { current, element, term, notify, inputs } = await connection();
  const read = deferred<string>();
  clipboard.readText.mockImplementation(() => read.promise);
  rightClick(element);
  current.input("x");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(inputs()).toEqual(["x"]);
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("逾時"));
  read.resolve("late");
  await vi.advanceTimersByTimeAsync(0);
  expect(term.pasted).toEqual([]);
  expect(inputs()).toEqual(["x"]);
});

it("says so when the selection cannot be copied", async () => {
  const { element, term, notify } = await connection();
  term.selection = "chosen";
  clipboard.writeText.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
  rightClick(element);
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith("無法複製到剪貼簿。"));
});

it("opens a URL wrapped across rows on Ctrl+click only", async () => {
  const { term } = await connection();
  const open = vi.fn();
  vi.stubGlobal("open", open);
  term.cols = 10;
  term.rows = [
    { text: "see https:", wrapped: false },
    { text: "//a.test/x", wrapped: true },
    { text: "?q=1). ok", wrapped: true },
  ];
  const [link] = term.links(2)!;
  expect(link.text).toBe("https://a.test/x?q=1");
  expect(link.range).toEqual({ start: { x: 5, y: 1 }, end: { x: 4, y: 3 } });
  expect(term.links(3)?.[0]?.text).toBe("https://a.test/x?q=1");
  link.activate(new MouseEvent("click"), link.text);
  expect(open).not.toHaveBeenCalled();
  link.activate(new MouseEvent("click", { ctrlKey: true }), link.text);
  expect(open).toHaveBeenCalledWith("https://a.test/x?q=1", "_blank", "noopener,noreferrer");
});

it("finds no link on a row without one", async () => {
  const { term } = await connection();
  term.rows = [{ text: "plain text", wrapped: false }, { text: "http://b.test", wrapped: false }];
  expect(term.links(1)).toBeUndefined();
  expect(term.links(2)?.[0]?.range).toEqual({ start: { x: 1, y: 2 }, end: { x: 13, y: 2 } });
});
