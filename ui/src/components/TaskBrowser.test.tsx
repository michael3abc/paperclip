// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskBrowserStatus } from "@paperclipai/shared";
import { ApiError } from "@/api/api-error";
import { taskBrowserApi } from "@/api/task-browser";
import { loadBrowserRfb } from "@/lib/task-browser-rfb";
import { isKeyboardShortcutTextInputTarget } from "@/lib/keyboardShortcuts";
import { TaskBrowser, TaskBrowserTabContent } from "./TaskBrowser";

vi.mock("@/api/task-browser", () => ({ taskBrowserApi: { status: vi.fn(), open: vi.fn(), ticket: vi.fn(), take: vi.fn(), release: vi.fn() } }));
vi.mock("@/lib/task-browser-rfb", () => ({ loadBrowserRfb: vi.fn() }));
const pageVisibility = vi.hoisted(() => ({ visible: true }));
vi.mock("@/lib/page-visibility", () => ({ usePageVisibility: () => ({ visible: pageVisibility.visible, focused: pageVisibility.visible }) }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

class Rfb extends EventTarget {
  viewOnly = false; scaleViewport = false; resizeSession = true; showDotCursor = false;
  disconnect = vi.fn();
  readonly canvas = document.createElement("canvas");
  inputs: Array<{ type: string; x: number; y: number }> = [];
  keys: Array<[number, string | null, boolean]> = [];
  /** Key events that reached noVNC's own canvas listener, which swallows them (preventDefault + stopPropagation). */
  nativeKeys: string[] = [];
  sendKey = vi.fn((keysym: number, code: string | null, down: boolean) => { if (!this.viewOnly) this.keys.push([keysym, code, down]); });
  /** Text offered as the server clipboard; noVNC ignores the call while view-only. */
  clipboard: string[] = [];
  clipboardPasteFrom = vi.fn((text: string) => { if (!this.viewOnly) this.clipboard.push(text); });
  constructor(readonly target: HTMLElement, readonly url: string) {
    super(); sockets.push(this); this.canvas.tabIndex = 0; target.append(this.canvas);
    for (const type of ["keydown", "keyup"] as const) this.canvas.addEventListener(type, event => {
      this.nativeKeys.push(`${type}:${event.key}`); event.preventDefault(); event.stopPropagation();
    });
    this.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 } as DOMRect);
    this.canvas.addEventListener("mousedown", event => {
      if (!this.viewOnly) this.inputs.push({ type: event.type, x: event.clientX, y: event.clientY });
      // The pinned noVNC captures mouseup on window and proxies it to its canvas.
      window.addEventListener("mouseup", up => {
        if (!this.viewOnly) this.inputs.push({ type: up.type, x: up.clientX, y: up.clientY });
      }, { once: true });
    });
  }
}
let sockets: Rfb[], root: Root, container: HTMLDivElement, client: QueryClient, value: TaskBrowserStatus, leases: number;
beforeEach(() => {
  vi.clearAllMocks(); sockets = []; pageVisibility.visible = true; leases = 0;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  value = { configured: true, personalProfile: null, session: { id: "session-1", state: "ready", control: { mode: "agent", isMe: false, since: "now" },
    takeoverRequest: { reason: "請登入", at: "now" }, createdAt: "now", pageTitle: "測試頁面", profile: null, consent: false,
    backend: "linux", label: null, backendStatus: null } };
  vi.mocked(taskBrowserApi.status).mockImplementation(async () => structuredClone(value));
  vi.mocked(taskBrowserApi.ticket).mockResolvedValue({ ticket: "one-use", wsPath: "/api/issues/task/browser-session/vnc?ticket=one-use", expiresAt: "later" });
  vi.mocked(loadBrowserRfb).mockResolvedValue(Rfb);
  vi.mocked(taskBrowserApi.take).mockImplementation(async () => grant());
  // The server ignores a lease that is no longer current.
  vi.mocked(taskBrowserApi.release).mockImplementation(async (_id, lease) => {
    if (value.session?.control.lease === lease) value.session.control = { mode: "agent", isMe: false, since: "later" };
  });
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); });
/** What the server does on a take: this viewer's user controls the browser under a new lease. */
function grant() {
  const lease = `lease-${++leases}`;
  value.session!.control = { mode: "human", isMe: true, since: "later", lease };
  return { ok: true as const, lease };
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
async function mount(enabled = true) {
  await act(async () => root.render(<QueryClientProvider client={client}><TaskBrowser issueId="task" enabled={enabled} /></QueryClientProvider>));
  await settle();
}
function button(text: string) {
  const buttons = [...document.querySelectorAll("button")];
  const found = buttons.find(button => button.textContent === text) ?? buttons.find(button => button.textContent?.includes(text));
  if (!found) throw new Error(`Missing button: ${text}`); return found;
}
async function click(text: string) {
  await act(async () => button(text).click());
  await settle();
}
async function open(label = "查看瀏覽器") {
  await mount(); await click(label);
  expect(sockets).toHaveLength(1);
  await act(async () => sockets[0].dispatchEvent(new Event("connect")));
}
function pressCanvas(socket = sockets[0]) {
  socket.canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 41, clientY: 29 }));
}
/** A canvas press plus the take, status read and replay that follow it. */
async function press(socket = sockets[0]) {
  await act(async () => pressCanvas(socket));
  await settle();
}
async function pointerDown(node: Element) {
  await act(async () => { node.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true })); });
  await settle();
}
/** A status poll, then the batched query update that reaches the components. */
async function refetchStatus() {
  await act(async () => { await client.refetchQueries({ queryKey: ["task-browser", "task"] }); });
  await settle();
}
const viewerId = () => vi.mocked(taskBrowserApi.ticket).mock.calls[0]![1];
function deferredTake() {
  let finish!: () => void;
  vi.mocked(taskBrowserApi.take).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(grant()); }));
  return async () => { await act(async () => finish()); await settle(); };
}
it("takes agent control on the first canvas press, replays it once and focuses input", async () => {
  await open();
  expect(viewerId()).toMatch(/^[0-9a-f]{32}$/);
  expect(document.body.textContent).toContain("點擊畫面即可接手操作。");
  await press();
  expect(taskBrowserApi.take).toHaveBeenCalledExactlyOnceWith("task", viewerId());
  expect(sockets[0].viewOnly).toBe(false);
  expect(sockets[0].inputs).toEqual([{ type: "mousedown", x: 41, y: 29 }, { type: "mouseup", x: 41, y: 29 }]);
  expect(document.activeElement).toBe(sockets[0].canvas);
  expect(document.body.textContent).toContain("你正在操作；點畫面外或離開此面板會自動交回 Agent。");
  await act(async () => sockets[0].canvas.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 })));
  expect(sockets[0].inputs).toHaveLength(2);
});
it("takes control on a touch and suppresses the original touch gesture", async () => {
  await open();
  const event = new TouchEvent("touchstart", { bubbles: true, cancelable: true,
    touches: [{ clientX: 41, clientY: 29 } as Touch] });
  const originalGesture = vi.fn(); sockets[0].canvas.addEventListener("touchstart", originalGesture);
  await act(async () => { sockets[0].canvas.dispatchEvent(event); }); await settle();
  expect(event.defaultPrevented).toBe(true); expect(originalGesture).not.toHaveBeenCalled();
  expect(taskBrowserApi.take).toHaveBeenCalledExactlyOnceWith("task", viewerId());
  expect(sockets[0].inputs).toHaveLength(2); expect(sockets[0].viewOnly).toBe(false);
});
it.each(["take", "status", "denied"])("does not replay a first click after %s failure", async failure => {
  await open();
  if (failure === "take") vi.mocked(taskBrowserApi.take).mockRejectedValueOnce(new Error("failed"));
  if (failure === "status") vi.mocked(taskBrowserApi.status).mockRejectedValueOnce(new Error("offline"));
  if (failure === "denied") vi.mocked(taskBrowserApi.take).mockResolvedValueOnce({ ok: true, lease: "not-current" });
  await press();
  expect(sockets[0].viewOnly).toBe(true); expect(sockets[0].inputs).toHaveLength(0);
  if (failure === "take") {
    expect(document.body.querySelector("[role='alert']")?.textContent).toBe("無法接手，請再點一次畫面。");
    // Another press is a new attempt.
    await press(); expect(taskBrowserApi.take).toHaveBeenCalledTimes(2);
    expect(sockets[0].viewOnly).toBe(false); expect(document.body.querySelector("[role='alert']")).toBeNull();
  }
  if (failure === "status") expect(document.body.querySelector("[role='alert']")?.textContent).toContain("無法取得瀏覽器狀態");
});
function setTiny11(backendStatus: NonNullable<NonNullable<TaskBrowserStatus["session"]>["backendStatus"]>) {
  value.session = { ...value.session!, profile: "tiny11", consent: true, backend: "tiny11", label: "Tiny11 Chrome", backendStatus };
  value.personalProfile = { name: "tiny11", backend: "tiny11", label: "Tiny11 Chrome", holder: null };
}

it.each([
  ["tiny11_agent_active", 409, "Agent 正在操作 Tiny11 Chrome，請等它完成後再點一次畫面。"],
  ["tiny11_lock_busy", 409, "Tiny11 Chrome 正由其他入口（桌面或本機工具）使用，現在無法接手。"],
  ["tiny11_unavailable", 503, "Tiny11 Chrome 目前離線（VM 或接手服務未執行），不會改用其他瀏覽器。"],
])("shows the server's %s message and suppresses the refused click", async (code, status, message) => {
  setTiny11({ state: "online", holder: "none" });
  await open("查看 Tiny11 Chrome");
  vi.mocked(taskBrowserApi.take).mockRejectedValueOnce(new ApiError(message, status, { error: message, details: { code } }));
  await press();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(message);
  expect(sockets[0].viewOnly).toBe(true);
  expect(sockets[0].inputs).toHaveLength(0);
  expect(taskBrowserApi.open).not.toHaveBeenCalled();
});

it("shows Tiny11's offline state and the viewer's own connection failure", async () => {
  setTiny11({ state: "offline", holder: "none" });
  await open("查看 Tiny11 Chrome");
  expect(document.body.textContent).toContain("Tiny11 Chrome 目前離線（VM 或接手服務未執行）。");
  await press();
  expect(taskBrowserApi.take).not.toHaveBeenCalled();
  for (const [holder, text] of [["agent", "Agent 正在操作 Tiny11 Chrome。"], ["external", "Tiny11 Chrome 正由其他入口使用。"]] as const) {
    setTiny11({ state: "online", holder });
    await refetchStatus();
    expect(document.body.textContent).toContain(text);
  }
  await act(async () => sockets[0].dispatchEvent(new Event("disconnect")));
  expect(document.body.textContent).toContain("Tiny11 Chrome 畫面離線，正在重新連線…");
  expect(taskBrowserApi.open).not.toHaveBeenCalled();
});

it("has no bottom control rows; a press on the screen is the only control", async () => {
  await open();
  const dialog = document.querySelector("[role='dialog']")!;
  expect(dialog.querySelector(".task-browser-controls")).toBeNull();
  const labels = [...dialog.querySelectorAll("button")].map(button => button.textContent ?? "");
  for (const label of ["放大至原始大小", "縮放至符合視窗", "重新連線", "重新整理狀態", "關閉瀏覽器", "交回", "接手"]) {
    expect(labels.some(text => text.includes(label))).toBe(false);
  }
  expect(sockets[0].scaleViewport).toBe(true);
});
it("does not take another human's control by pressing the canvas", async () => {
  value.session!.control = { mode: "human", isMe: false, since: "now" };
  await open(); await press();
  expect(taskBrowserApi.take).not.toHaveBeenCalled(); expect(sockets[0].viewOnly).toBe(true);
  expect(document.body.textContent).toContain("另一位使用者正在操作；目前僅供觀看。");
});
it("deduplicates repeated presses while takeover is pending", async () => {
  await open(); const finish = deferredTake();
  await act(async () => { pressCanvas(); pressCanvas(); });
  expect(taskBrowserApi.take).toHaveBeenCalledTimes(1); expect(sockets[0].viewOnly).toBe(true);
  expect(document.body.textContent).toContain("正在接手…");
  await press(); expect(taskBrowserApi.take).toHaveBeenCalledTimes(1);
  await finish(); expect(sockets[0].inputs).toHaveLength(2);
});
it("preserves the clicked remote position when the canvas moves and scales during takeover", async () => {
  await open(); const finish = deferredTake();
  await press();
  sockets[0].canvas.getBoundingClientRect = () => ({ left: 10, top: 20, width: 400, height: 200, right: 410, bottom: 220 } as DOMRect);
  await finish();
  expect(sockets[0].inputs).toEqual([{ type: "mousedown", x: 92, y: 78 }, { type: "mouseup", x: 92, y: 78 }]);
});
it("does not replay a pending takeover into a viewer that disconnected", async () => {
  await open(); const finish = deferredTake();
  await press();
  await act(async () => sockets[0].dispatchEvent(new Event("disconnect")));
  await finish(); expect(sockets[0].inputs).toHaveLength(0); expect(sockets[0].viewOnly).toBe(true);
});
it.each(["disconnect", "securityfailure"])("ignores canvas presses after %s", async event => {
  await open(); await act(async () => sockets[0].dispatchEvent(new Event(event)));
  await press(); expect(taskBrowserApi.take).not.toHaveBeenCalled();
});
it("reconnects automatically with the same viewer after the connection drops, keeping this viewer's control", async () => {
  await open(); await press(); expect(sockets[0].viewOnly).toBe(false);
  await act(async () => sockets[0].dispatchEvent(new Event("disconnect")));
  expect(document.body.textContent).toContain("連線中斷，正在重新連線…"); expect(sockets[0].viewOnly).toBe(true);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); });
  expect(sockets).toHaveLength(2); expect(sockets[0].disconnect).toHaveBeenCalled();
  expect(vi.mocked(taskBrowserApi.ticket).mock.calls.map(call => call[1])).toEqual([viewerId(), viewerId()]);
  await act(async () => sockets[1].dispatchEvent(new Event("connect")));
  expect(sockets[1].viewOnly).toBe(false); expect(sockets[1].inputs).toHaveLength(0);
  expect(taskBrowserApi.release).not.toHaveBeenCalled();
});
it("does no work without human admin eligibility", async () => {
  await mount(false); expect(taskBrowserApi.status).not.toHaveBeenCalled(); expect(container.textContent).toBe("");
});
it.each([{ configured: false, session: null, personalProfile: null }, { configured: true, session: null, personalProfile: null }])("hides absent or disabled browser: %j", async status => {
  value = status; await mount(); expect(container.textContent).toBe(""); expect(loadBrowserRfb).not.toHaveBeenCalled();
});
it("highlights the agent's request and starts view-only and fitted to the viewport", async () => {
  await open(); const socket = sockets[0];
  expect(document.body.textContent).toContain("Agent 請你接手");
  expect(socket.viewOnly).toBe(true); expect(socket.scaleViewport).toBe(true); expect(socket.resizeSession).toBe(false);
  expect(socket.showDotCursor).toBe(false);
  expect(socket.url).toMatch(/^ws.*\/api\/issues\/task\/browser-session\/vnc\?ticket=one-use$/);
});
it("shows a local dot cursor on Tiny11 before and while this viewer holds control (HOM-1256)", async () => {
  setTiny11({ state: "online", holder: "none" });
  await open("查看 Tiny11 Chrome");
  expect(sockets).toHaveLength(1); expect(sockets[0].showDotCursor).toBe(true);
  await press(); expect(sockets[0].viewOnly).toBe(false); expect(sockets[0].showDotCursor).toBe(true);
  expect(sockets).toHaveLength(1);
});
it("returns control once when the user presses outside the viewer region, but not inside it", async () => {
  await open(); await press();
  await pointerDown(document.querySelector("[role='dialog'] h2")!);
  await press();
  expect(taskBrowserApi.release).not.toHaveBeenCalled(); expect(sockets[0].viewOnly).toBe(false);
  const outside = document.createElement("button"); document.body.append(outside);
  try { await pointerDown(outside); } finally { outside.remove(); }
  expect(taskBrowserApi.release).toHaveBeenCalledExactlyOnceWith("task", "lease-1");
  expect(sockets[0].viewOnly).toBe(true);
  expect(value.session!.control.mode).toBe("agent");
});
it("returns control when the page is hidden for good (pagehide)", async () => {
  await open(); await press();
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  expect(taskBrowserApi.release).toHaveBeenCalledExactlyOnceWith("task", "lease-1");
  expect(sockets[0].viewOnly).toBe(true);
});
it("releases a take that finishes after the user already left, without replaying it", async () => {
  await open(); const finish = deferredTake();
  await press();
  const outside = document.createElement("div"); document.body.append(outside);
  try { await pointerDown(outside); } finally { outside.remove(); }
  expect(taskBrowserApi.release).not.toHaveBeenCalled();
  await finish(); await settle();
  expect(taskBrowserApi.release).toHaveBeenCalledExactlyOnceWith("task", "lease-1");
  expect(sockets[0].inputs).toHaveLength(0);
});
it("retries a failed automatic release; a later release attempt is harmless", async () => {
  await open(); await press();
  vi.mocked(taskBrowserApi.release).mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<div />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); });
  expect(vi.mocked(taskBrowserApi.release).mock.calls).toEqual([["task", "lease-1"], ["task", "lease-1"]]);
  expect(value.session!.control.mode).toBe("agent");
});
it("revokes local input when another viewer of this user or another person takes control", async () => {
  await open(); await press(); expect(sockets[0].viewOnly).toBe(false);
  // This user's other viewer took control under a new lease.
  value.session!.control = { mode: "human", isMe: true, since: "later", lease: "lease-other" };
  await refetchStatus();
  expect(sockets[0].viewOnly).toBe(true);
  expect(document.body.textContent).toContain("你在其他畫面持有控制權；點擊畫面即可改在此操作。");
  // A press here moves control back to this viewer under a new lease.
  await press();
  expect(taskBrowserApi.take).toHaveBeenCalledTimes(2); expect(sockets[0].viewOnly).toBe(false);
  value.session!.control = { mode: "human", isMe: false, since: "later" };
  await refetchStatus();
  expect(sockets[0].viewOnly).toBe(true); expect(document.body.textContent).toContain("另一位使用者正在操作");
  // Leaving now must not return the other person's control.
  await act(async () => root.render(<div />));
  expect(taskBrowserApi.release).not.toHaveBeenCalled();
});
it("stops input on a status failure and retries the status automatically", async () => {
  await open(); await press(); expect(sockets[0].viewOnly).toBe(false);
  vi.mocked(taskBrowserApi.status).mockRejectedValueOnce(new Error("offline"));
  await refetchStatus();
  expect(sockets[0].viewOnly).toBe(true);
  expect(document.body.querySelector("[role='alert']")?.textContent).toBe("無法取得瀏覽器狀態，已停止輸入；正在重試。");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); });
  expect(sockets[0].viewOnly).toBe(false); expect(document.body.querySelector("[role='alert']")).toBeNull();
});
it("cleans up an open viewer and returns its control when its task unmounts", async () => {
  await open(); const socket = sockets[0];
  await press();
  await act(async () => root.render(<div />)); expect(socket.disconnect).toHaveBeenCalledOnce();
  expect(taskBrowserApi.release).toHaveBeenCalledExactlyOnceWith("task", "lease-1");
});

it("keeps task shortcuts blocked while the browser dialog owns the keyboard", async () => {
  await open();
  const { hasBlockingShortcutDialog } = await import("@/lib/keyboardShortcuts");
  expect(hasBlockingShortcutDialog()).toBe(true);
});

function paste(text: string, target: HTMLElement = sockets[0].canvas) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: (type: string) => (type === "text/plain" ? text : "") } });
  act(() => { target.dispatchEvent(event); });
  return event;
}
const releases = [0xffe1, 0xffe2, 0xffe3, 0xffe4, 0xffe7, 0xffe8, 0xffe9, 0xffea, 0xffeb, 0xffec, 0xfe03]
  .map(keysym => [keysym, null, false]);

describe("keypad and paste input (HOM-411)", () => {
  function key(type: "keydown" | "keyup", init: KeyboardEventInit) {
    const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
    act(() => { sockets[0].canvas.dispatchEvent(event); });
    return event;
  }
  async function openWithInput() {
    await open(); await press(); expect(sockets[0].viewOnly).toBe(false);
  }

  it("sends NumLock-on keypad digits as main-row digits and keeps NumLock local", async () => {
    await openWithInput();
    const down = key("keydown", { key: "7", code: "Numpad7", location: 3 });
    const up = key("keyup", { key: "7", code: "Numpad7", location: 3 });
    expect(down.defaultPrevented && up.defaultPrevented).toBe(true);
    expect(sockets[0].keys).toEqual([[0x37, "Digit7", true], [0x37, "Digit7", false]]);
    key("keydown", { key: "NumLock", code: "NumLock", location: 0 }); key("keyup", { key: "NumLock", code: "NumLock", location: 0 });
    // NumLock-off navigation, keypad operators and modified digits stay with noVNC unchanged.
    key("keydown", { key: "End", code: "Numpad1", location: 3 });
    key("keydown", { key: "+", code: "NumpadAdd", location: 3 });
    key("keydown", { key: "1", code: "Numpad1", location: 3, ctrlKey: true });
    key("keydown", { key: "1", code: "Digit1", location: 0 });
    expect(sockets[0].nativeKeys).toEqual(["keydown:End", "keydown:+", "keydown:1", "keydown:1"]);
    expect(sockets[0].keys).toHaveLength(2);
  });

  it("lets the browser paste, then types the local clipboard into the remote page", async () => {
    await openWithInput();
    const shortcut = key("keydown", { key: "v", code: "KeyV", ctrlKey: true });
    expect(shortcut.defaultPrevented).toBe(false); expect(sockets[0].nativeKeys).toEqual([]);
    const event = paste("aB1 #\r\nx\n");
    expect(event.defaultPrevented).toBe(true);
    const typed = [0x61, 0x42, 0x31, 0x20, 0x23, 0xff0d, 0x78].flatMap(keysym => [[keysym, null, true], [keysym, null, false]]);
    expect(sockets[0].keys).toEqual([...releases, ...typed]);
    expect(sockets[0].clipboardPasteFrom).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("可能無法完整輸入");
    key("keydown", { key: "Insert", code: "Insert", shiftKey: true });
    expect(sockets[0].nativeKeys).toEqual([]);
  });

  it("warns that non-ASCII text may not fully arrive and refuses oversized pastes", async () => {
    await openWithInput();
    paste("é中");
    expect(sockets[0].keys.slice(releases.length)).toEqual([[0xe9, null, true], [0xe9, null, false], [0x01004e2d, null, true], [0x01004e2d, null, false]]);
    expect(document.body.textContent).toContain("可能無法完整輸入");
    sockets[0].keys = [];
    paste("x".repeat(10_001));
    expect(sockets[0].keys).toEqual([]); expect(document.body.textContent).toContain("超過 10000 字元，未送出");
  });

  it("leaves keys and paste alone while view-only", async () => {
    await open(); expect(sockets[0].viewOnly).toBe(true);
    key("keydown", { key: "7", code: "Numpad7", location: 3 });
    key("keydown", { key: "v", code: "KeyV", ctrlKey: true });
    expect(paste("secret").defaultPrevented).toBe(false);
    expect(sockets[0].nativeKeys).toEqual(["keydown:7", "keydown:v"]); expect(sockets[0].sendKey).not.toHaveBeenCalled();
  });
});

describe("touch keyboard input (HOM-1195)", () => {
  const keyboard = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="遠端瀏覽器輸入"]');
  async function openKeyboard() {
    await open(); await press();
    const trigger = button("鍵盤");
    expect(trigger.closest("[data-task-browser-region]")).not.toBeNull();
    await pointerDown(trigger);
    await click("鍵盤");
    const field = keyboard()!;
    expect(document.activeElement).toBe(field);
    return field;
  }
  function edit(field: HTMLElement, type: "beforeinput" | "input", inputType: string, init: InputEventInit = {}) {
    const event = new InputEvent(type, { bubbles: true, cancelable: type === "beforeinput", inputType, ...init });
    act(() => { field.dispatchEvent(event); });
    return event.defaultPrevented;
  }
  function compose(field: HTMLTextAreaElement, type: "compositionstart" | "compositionend", data = "") {
    act(() => { field.dispatchEvent(new CompositionEvent(type, { bubbles: true, data })); });
  }
  function expectKeys(...keysyms: number[]) {
    expect(sockets[0].keys).toEqual([...releases, ...keysyms.flatMap(keysym => [[keysym, null, true], [keysym, null, false]])]);
    sockets[0].keys = [];
  }

  it("focuses an editable field inside the region without returning control and types via beforeinput", async () => {
    const field = await openKeyboard();
    expect(field.autocomplete).toBe("off");
    expect(field.getAttribute("autocapitalize")).toBe("off");
    expect(field.getAttribute("autocorrect")).toBe("off");
    expect(field.getAttribute("spellcheck")).toBe("false");
    expect(taskBrowserApi.release).not.toHaveBeenCalled();
    act(() => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Unidentified", keyCode: 229, bubbles: true })); });
    expect(sockets[0].sendKey).not.toHaveBeenCalled();
    expect(edit(field, "beforeinput", "insertText", { data: "Ab" })).toBe(true);
    expectKeys(0x41, 0x62);
  });

  it("restores a deletable buffer after a non-cancelable backspace and forwards Enter", async () => {
    const field = await openKeyboard();
    const initial = field.value;
    expect(initial.length).toBeGreaterThan(0);
    expect(field.selectionStart).toBe(initial.length);
    expect(edit(field, "beforeinput", "deleteContentBackward", { cancelable: false })).toBe(false);
    expect(sockets[0].sendKey).not.toHaveBeenCalled();
    field.value = "";
    edit(field, "input", "deleteContentBackward");
    expectKeys(0xff08);
    expect(field.value).toBe(initial);
    expect(field.selectionStart).toBe(initial.length);
    expect(edit(field, "beforeinput", "deleteContentBackward")).toBe(true);
    expectKeys(0xff08);
    for (const inputType of ["insertLineBreak", "insertParagraph"]) {
      expect(edit(field, "beforeinput", inputType)).toBe(true);
      expectKeys(0xff0d);
    }
  });

  it("reads inserted text from input when beforeinput has no data", async () => {
    const field = await openKeyboard();
    expect(edit(field, "beforeinput", "insertText")).toBe(false);
    field.value += "b";
    edit(field, "input", "insertText");
    expectKeys(0x62);
  });

  it("uses the same limits, trailing-newline stripping and warnings for both mobile paste events", async () => {
    const field = await openKeyboard();
    await pointerDown(field);
    expect(taskBrowserApi.release).not.toHaveBeenCalled();
    expect(paste("é中\r\n", field).defaultPrevented).toBe(true);
    expectKeys(0xe9, 0x01004e2d);
    expect(document.body.textContent).toContain("可能無法完整輸入");
    expect(edit(field, "beforeinput", "insertFromPaste", { data: "a\r\nb\n" })).toBe(true);
    expectKeys(0x61, 0xff0d, 0x62);
    expect(edit(field, "beforeinput", "insertFromPaste", { data: "x".repeat(10_001) })).toBe(true);
    expect(sockets[0].keys).toEqual([]);
    expect(document.body.textContent).toContain("超過 10000 字元，未送出");
  });

  it("sends only the IME commit and ignores a cancelled composition", async () => {
    const field = await openKeyboard();
    compose(field, "compositionstart");
    edit(field, "beforeinput", "insertCompositionText", { data: "z", isComposing: true, cancelable: false });
    edit(field, "input", "insertCompositionText", { data: "zh", isComposing: true });
    edit(field, "input", "insertFromComposition", { data: "中" });
    expect(sockets[0].sendKey).not.toHaveBeenCalled();
    compose(field, "compositionend", "中");
    expectKeys(0x01004e2d);
    compose(field, "compositionstart");
    compose(field, "compositionend");
    expect(sockets[0].keys).toEqual([]);
  });

  it("keeps the touch keyboard hidden without control", async () => {
    await open();
    expect(keyboard()).toBeNull();
    expect(document.body.textContent).not.toContain("鍵盤");
    edit(sockets[0].canvas, "beforeinput", "insertText", { data: "a" });
    expect(sockets[0].sendKey).not.toHaveBeenCalled();
  });

  it.each(["disconnect", "pagehide", "control loss"])("retires the focused input on %s", async reason => {
    const field = await openKeyboard();
    compose(field, "compositionstart");
    if (reason === "control loss") {
      value.session!.control = { mode: "human", isMe: false, since: "later" };
      await refetchStatus();
    } else {
      await act(async () => {
        const target = reason === "disconnect" ? sockets[0] : window;
        target.dispatchEvent(new Event(reason));
        field.dispatchEvent(new CompositionEvent("compositionend", { data: "中" }));
      });
    }
    expect(document.activeElement).not.toBe(field);
    expect(keyboard()).toBeNull();
    expect(edit(field, "beforeinput", "insertText", { data: "a" })).toBe(false);
    expect(sockets[0].sendKey).not.toHaveBeenCalled();
  });
});

describe("Tiny11 native paste (Owner 2026-12-12)", () => {
  /** Ctrl+V as QEMU scancodes: Control first, then the other modifiers released, then V. */
  const controlV = (holdingControlLeft = false) => [
    [0xffe3, "ControlLeft", true],
    [0xffe1, "ShiftLeft", false], [0xffe2, "ShiftRight", false], [0xffe9, "AltLeft", false], [0xffea, "AltRight", false],
    [0xffeb, "MetaLeft", false], [0xffec, "MetaRight", false],
    [0x76, "KeyV", true], [0x76, "KeyV", false],
    ...(holdingControlLeft ? [] : [[0xffe3, "ControlLeft", false]]),
  ];
  function key(type: "keydown" | "keyup", init: KeyboardEventInit) {
    const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
    act(() => { sockets[0].canvas.dispatchEvent(event); });
    return event;
  }
  /** Opens Tiny11 with this viewer in control, then switches to fake timers for the Ctrl+V delay. */
  async function openTiny11(keyboard = false) {
    setTiny11({ state: "online", holder: "none" });
    await open("查看 Tiny11 Chrome"); await press();
    expect(sockets[0].viewOnly).toBe(false);
    let field: HTMLTextAreaElement | null = null;
    if (keyboard) {
      await pointerDown(button("鍵盤")); await click("鍵盤");
      field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="遠端瀏覽器輸入"]');
      expect(document.activeElement).toBe(field);
    }
    vi.useFakeTimers();
    return field;
  }
  const elapse = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  /** The keys sent so far, cleared for the next step. */
  function takeKeys() { const keys = sockets[0].keys; sockets[0].keys = []; return keys; }
  afterEach(() => { vi.useRealTimers(); });

  it("offers the local clipboard to the guest, then presses Ctrl+V", async () => {
    await openTiny11();
    key("keydown", { key: "Control", code: "ControlLeft", ctrlKey: true });
    const shortcut = key("keydown", { key: "v", code: "KeyV", ctrlKey: true });
    expect(shortcut.defaultPrevented).toBe(false);
    expect(sockets[0].nativeKeys).toEqual(["keydown:Control"]);
    const text = "Hello, World! ~@#$%^&*()_+{}|:\"<>?\r\n中文第二行 é😀";
    expect(paste(text).defaultPrevented).toBe(true);
    expect(sockets[0].clipboard).toEqual([text]);
    expect(sockets[0].keys).toEqual([]);
    elapse(199); expect(sockets[0].keys).toEqual([]);
    // Left Control is still held locally, so it stays pressed in the guest for the next shortcut.
    elapse(1); expect(takeKeys()).toEqual(controlV(true));
    key("keyup", { key: "Control", code: "ControlLeft" });
    paste("x"); elapse(200);
    expect(takeKeys()).toEqual(controlV());
    expect(sockets[0].clipboard).toEqual([text, "x"]);
    expect(document.body.textContent).not.toContain("可能無法完整輸入");
  });

  it("presses its own Control for Cmd+V and Shift+Insert, and forgets Control when the canvas loses focus", async () => {
    await openTiny11();
    key("keydown", { key: "Meta", code: "MetaLeft", metaKey: true });
    key("keydown", { key: "v", code: "KeyV", metaKey: true });
    paste("Cmd"); elapse(200);
    expect(takeKeys()).toEqual(controlV());
    key("keydown", { key: "Insert", code: "Insert", shiftKey: true });
    paste("Insert"); elapse(200);
    expect(takeKeys()).toEqual(controlV());
    key("keydown", { key: "Control", code: "ControlLeft", ctrlKey: true });
    act(() => { sockets[0].canvas.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    paste("blurred"); elapse(200);
    expect(takeKeys()).toEqual(controlV());
    expect(sockets[0].nativeKeys).toEqual(["keydown:Meta", "keydown:Control"]);
  });

  it("refuses clipboard text over 512 KB and ignores an empty clipboard", async () => {
    await openTiny11();
    paste("中".repeat(174_763)); elapse(200);
    expect(sockets[0].clipboardPasteFrom).not.toHaveBeenCalled(); expect(sockets[0].keys).toEqual([]);
    expect(document.body.textContent).toContain("貼上內容超過 512 KB，未送出。");
    paste(""); elapse(200);
    expect(sockets[0].clipboardPasteFrom).not.toHaveBeenCalled(); expect(sockets[0].keys).toEqual([]);
    paste("a".repeat(512 * 1024)); elapse(200);
    expect(sockets[0].clipboard).toHaveLength(1); expect(takeKeys()).toEqual(controlV());
    expect(document.body.textContent).not.toContain("512 KB");
  });

  it("does not press Ctrl+V after control returns before the delay ends", async () => {
    await openTiny11();
    paste("late");
    expect(sockets[0].clipboard).toEqual(["late"]);
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(sockets[0].viewOnly).toBe(true);
    elapse(1000);
    expect(sockets[0].sendKey).not.toHaveBeenCalled();
  });

  it("types shifted US characters with Shift from the touch keyboard and pastes other text natively", async () => {
    const field = (await openTiny11(true))!;
    act(() => { field.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Ab!" })); });
    const tapKey = (keysym: number) => [[keysym, null, true], [keysym, null, false]];
    const shifted = (keysym: number) => [[0xffe1, null, true], ...tapKey(keysym), [0xffe1, null, false]];
    expect(takeKeys()).toEqual([...releases, ...shifted(0x41), ...tapKey(0x62), ...shifted(0x21)]);
    act(() => { field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
    act(() => { field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" })); });
    expect(sockets[0].clipboard).toEqual(["中文"]);
    elapse(200); expect(takeKeys()).toEqual(controlV());
    expect(paste("Copied\r\n", field).defaultPrevented).toBe(true);
    expect(sockets[0].clipboard).toEqual(["中文", "Copied\r\n"]);
    elapse(200); expect(takeKeys()).toEqual(controlV());
    act(() => { field.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" })); });
    expect(takeKeys()).toEqual([...releases, ...tapKey(0xff08)]);
  });
});

describe("side-panel tab content (HOM-1101)", () => {
  async function renderPanel(enabled = true, extra: React.ReactNode = null, props: Partial<React.ComponentProps<typeof TaskBrowserTabContent>> = {}) {
    await act(async () => root.render(<QueryClientProvider client={client}>{extra}<TaskBrowserTabContent issueId="task" enabled={enabled} {...props} /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  it("does no work and explains itself without human admin eligibility", async () => {
    await renderPanel(false);
    expect(taskBrowserApi.status).not.toHaveBeenCalled(); expect(taskBrowserApi.ticket).not.toHaveBeenCalled();
    expect(container.textContent).toContain("無法使用");
  });
  it("connects view-only without any click, scales to the panel and shows the agent's reason", async () => {
    await renderPanel();
    expect(sockets).toHaveLength(1);
    expect(sockets[0].viewOnly).toBe(true); expect(sockets[0].scaleViewport).toBe(true); expect(sockets[0].resizeSession).toBe(false);
    expect(container.textContent).toContain("Agent 請你接手：請登入");
    expect(container.textContent).toContain("測試頁面");
    expect(document.querySelector("[role='dialog']")).toBeNull();
    await act(async () => sockets[0].dispatchEvent(new Event("connect")));
    expect(container.querySelectorAll("button")).toHaveLength(0);
    await press(); expect(sockets[0].viewOnly).toBe(false);
    expect([...container.querySelectorAll("button")].map(node => node.textContent)).toEqual(["鍵盤"]);
    await pointerDown(button("鍵盤"));
    await click("鍵盤");
    expect(document.activeElement).toBe(container.querySelector("textarea"));
    expect(taskBrowserApi.release).not.toHaveBeenCalled();
  });
  it("keeps control for presses inside the tab and returns it on a press in Chat", async () => {
    const chat = <button type="button" data-testid="chat">Chat</button>;
    await renderPanel(true, chat);
    await act(async () => sockets[0].dispatchEvent(new Event("connect")));
    await press();
    await pointerDown(container.querySelector("[role='status']")!);
    expect(taskBrowserApi.release).not.toHaveBeenCalled(); expect(sockets[0].viewOnly).toBe(false);
    await pointerDown(container.querySelector("[data-testid='chat']")!);
    expect(taskBrowserApi.release).toHaveBeenCalledExactlyOnceWith("task", "lease-1");
    expect(sockets[0].viewOnly).toBe(true);
    expect(container.textContent).toContain("點擊畫面即可接手操作。");
  });
  it("keeps page and task shortcuts out of the focused viewer, view-only included", async () => {
    await renderPanel();
    const viewer = container.querySelector<HTMLElement>("[data-task-browser-viewer='true']")!;
    expect(viewer).toBeTruthy();
    const canvas = document.createElement("canvas"); viewer.append(canvas); // noVNC's own focus target
    expect(sockets[0].viewOnly).toBe(true);
    expect(isKeyboardShortcutTextInputTarget(canvas)).toBe(true);
    expect(isKeyboardShortcutTextInputTarget(container.querySelector("button"))).toBe(false);
  });
  it("disconnects while the page is hidden and reconnects later with a fresh single-use ticket", async () => {
    await renderPanel(); const first = sockets[0];
    pageVisibility.visible = false; await renderPanel();
    expect(first.disconnect).toHaveBeenCalledOnce(); expect(first.viewOnly).toBe(true);
    expect(container.textContent).toContain("已暫停連線"); expect(sockets).toHaveLength(1);
    pageVisibility.visible = true; await renderPanel();
    expect(sockets).toHaveLength(2); expect(taskBrowserApi.ticket).toHaveBeenCalledTimes(2);
    expect(sockets[1]).not.toBe(first);
  });
  it("disconnects when the tab is left and takes nothing it did not hold", async () => {
    await renderPanel(); const socket = sockets[0];
    await act(async () => root.render(<div />));
    expect(socket.disconnect).toHaveBeenCalledOnce();
    expect(taskBrowserApi.take).not.toHaveBeenCalled(); expect(taskBrowserApi.release).not.toHaveBeenCalled();
  });
  it("returns control when the user switches to another tab", async () => {
    await renderPanel(); await act(async () => sockets[0].dispatchEvent(new Event("connect")));
    await press();
    await act(async () => root.render(<div />));
    expect(sockets[0].disconnect).toHaveBeenCalledOnce();
    expect(taskBrowserApi.release).toHaveBeenCalledExactlyOnceWith("task", "lease-1");
  });
  it("keeps this viewer's control while the page is hidden; the server grace period covers it", async () => {
    await renderPanel(); await act(async () => sockets[0].dispatchEvent(new Event("connect")));
    await press();
    pageVisibility.visible = false; await renderPanel();
    expect(sockets[0].disconnect).toHaveBeenCalledOnce(); expect(taskBrowserApi.release).not.toHaveBeenCalled();
    pageVisibility.visible = true; await renderPanel();
    await act(async () => sockets[1].dispatchEvent(new Event("connect")));
    expect(sockets[1].viewOnly).toBe(false);
    expect(vi.mocked(taskBrowserApi.ticket).mock.calls.map(call => call[1])).toEqual([viewerId(), viewerId()]);
  });
  it.each([
    ["closed", { configured: true, session: null }],
    ["disabled", { configured: false, session: null }],
  ])("shows %s state without connecting", async (_name, status) => {
    value = status as TaskBrowserStatus; await renderPanel();
    expect(sockets).toHaveLength(0); expect(taskBrowserApi.ticket).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(_name === "closed" ? /瀏覽器已關閉/ : /未啟用/);
  });
  it("shows the closed state after the agent closes the browser", async () => {
    await renderPanel();
    value = { configured: true, session: null, personalProfile: null }; await refetchStatus();
    expect(sockets[0].disconnect).toHaveBeenCalled(); expect(container.textContent).toContain("瀏覽器已關閉");
  });
  it("shows the personal-profile error and opens only when the button is pressed", async () => {
    value = { configured: true, personalProfile: { name: "owner-fixture", backend: "linux", label: "Linux Chrome", holder: null }, session: null };
    const onOpen = vi.fn();
    const openError = new Error("瀏覽器服務尚未支援從 Paperclip 開啟。");
    await renderPanel(true, null, { onOpen, openError });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(openError.message);
    expect(onOpen).not.toHaveBeenCalled();
    await click("開啟 Linux Chrome");
    expect(onOpen).toHaveBeenCalledOnce();
    await renderPanel(true, null, { onOpen, opening: true });
    expect(container.textContent).toContain("Linux Chrome 啟動中");
  });
  it("does not attach to a replacement browser with the wrong profile", async () => {
    await renderPanel(true, null, { expectedProfile: "owner-fixture" });
    expect(container.textContent).toContain("此設定檔的瀏覽器工作階段已關閉");
    expect(taskBrowserApi.ticket).not.toHaveBeenCalled();
  });
  it("surfaces a status failure with a manual refresh and no polling", async () => {
    vi.mocked(taskBrowserApi.status).mockRejectedValueOnce(new Error("offline"));
    await renderPanel(); expect(container.textContent).toContain("無法取得瀏覽器狀態"); expect(sockets).toHaveLength(0);
    await click("重新整理"); expect(sockets).toHaveLength(1);
  });
  it("shares one poll timer between the header button and the tab", async () => {
    vi.useFakeTimers();
    try {
      await act(async () => root.render(<QueryClientProvider client={client}>
        <TaskBrowser issueId="task" enabled /><TaskBrowserTabContent issueId="task" enabled />
      </QueryClientProvider>));
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      const initial = vi.mocked(taskBrowserApi.status).mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(vi.mocked(taskBrowserApi.status).mock.calls.length - initial).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
      expect(vi.mocked(taskBrowserApi.status).mock.calls.length - initial).toBe(3);
    } finally { vi.useRealTimers(); }
  });
});
