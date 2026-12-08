// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskBrowserStatus } from "@paperclipai/shared";
import { taskBrowserApi } from "@/api/task-browser";
import { loadBrowserRfb } from "@/lib/task-browser-rfb";
import { isKeyboardShortcutTextInputTarget } from "@/lib/keyboardShortcuts";
import { TaskBrowser, TaskBrowserTabContent } from "./TaskBrowser";

vi.mock("@/api/task-browser", () => ({ taskBrowserApi: { status: vi.fn(), ticket: vi.fn(), control: vi.fn(), close: vi.fn() } }));
vi.mock("@/lib/task-browser-rfb", () => ({ loadBrowserRfb: vi.fn() }));
const pageVisibility = vi.hoisted(() => ({ visible: true }));
vi.mock("@/lib/page-visibility", () => ({ usePageVisibility: () => ({ visible: pageVisibility.visible, focused: pageVisibility.visible }) }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

class Rfb extends EventTarget {
  viewOnly = false; scaleViewport = false; resizeSession = true;
  disconnect = vi.fn();
  readonly canvas = document.createElement("canvas");
  inputs: Array<{ type: string; x: number; y: number }> = [];
  constructor(readonly target: HTMLElement, readonly url: string) {
    super(); sockets.push(this); this.canvas.tabIndex = 0; target.append(this.canvas);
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
let sockets: Rfb[], root: Root, container: HTMLDivElement, client: QueryClient, value: TaskBrowserStatus;
beforeEach(() => {
  vi.clearAllMocks(); sockets = []; pageVisibility.visible = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  value = { configured: true, session: { id: "session-1", state: "ready", control: { mode: "agent", isMe: false, since: "now" },
    takeoverRequest: { reason: "請登入", at: "now" }, createdAt: "now", pageTitle: "測試頁面" } };
  vi.mocked(taskBrowserApi.status).mockImplementation(async () => structuredClone(value));
  vi.mocked(taskBrowserApi.ticket).mockResolvedValue({ ticket: "one-use", wsPath: "/api/issues/task/browser-session/vnc?ticket=one-use", expiresAt: "later" });
  vi.mocked(loadBrowserRfb).mockResolvedValue(Rfb);
  vi.mocked(taskBrowserApi.control).mockImplementation(async (_id, { mode }) => {
    value.session!.control = { mode, isMe: mode === "human", since: "later" }; return { ok: true };
  });
  vi.mocked(taskBrowserApi.close).mockImplementation(async () => { value.session = null; return { ok: true }; });
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); });
async function mount(enabled = true) {
  await act(async () => root.render(<QueryClientProvider client={client}><TaskBrowser issueId="task" enabled={enabled} /></QueryClientProvider>));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
}
function button(text: string) {
  const buttons = [...document.querySelectorAll("button")];
  const found = buttons.find(button => button.textContent === text) ?? buttons.find(button => button.textContent?.includes(text));
  if (!found) throw new Error(`Missing button: ${text}`); return found;
}
async function click(text: string) {
  await act(async () => button(text).click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
}
async function open() {
  await mount(); await click("查看瀏覽器");
  expect(sockets).toHaveLength(1);
  await act(async () => sockets[0].dispatchEvent(new Event("connect")));
}
function pressCanvas() {
  sockets[0].canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 41, clientY: 29 }));
}
it("takes agent control on the first canvas press, replays it once and focuses input", async () => {
  await open();
  expect(document.body.textContent).toContain("點擊畫面即可接手操作。");
  await act(async () => pressCanvas());
  expect(taskBrowserApi.control).toHaveBeenCalledExactlyOnceWith("task", { mode: "human" });
  expect(sockets[0].viewOnly).toBe(false);
  expect(sockets[0].inputs).toEqual([{ type: "mousedown", x: 41, y: 29 }, { type: "mouseup", x: 41, y: 29 }]);
  expect(document.activeElement).toBe(sockets[0].canvas);
  await act(async () => sockets[0].canvas.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 })));
  expect(sockets[0].inputs).toHaveLength(2);
});
it("takes control on a touch and suppresses the original touch gesture", async () => {
  await open();
  const event = new TouchEvent("touchstart", { bubbles: true, cancelable: true,
    touches: [{ clientX: 41, clientY: 29 } as Touch] });
  const originalGesture = vi.fn(); sockets[0].canvas.addEventListener("touchstart", originalGesture);
  await act(async () => { sockets[0].canvas.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true); expect(originalGesture).not.toHaveBeenCalled();
  expect(taskBrowserApi.control).toHaveBeenCalledExactlyOnceWith("task", { mode: "human" });
  expect(sockets[0].inputs).toHaveLength(2); expect(sockets[0].viewOnly).toBe(false);
});
it.each(["control", "status", "denied"])("does not replay a first click after %s failure", async failure => {
  await open();
  if (failure === "control") vi.mocked(taskBrowserApi.control).mockRejectedValueOnce(new Error("failed"));
  if (failure === "status") vi.mocked(taskBrowserApi.status).mockRejectedValueOnce(new Error("offline"));
  if (failure === "denied") vi.mocked(taskBrowserApi.control).mockResolvedValueOnce({ ok: true });
  await act(async () => pressCanvas());
  expect(sockets[0].viewOnly).toBe(true); expect(sockets[0].inputs).toHaveLength(0);
  if (failure !== "denied") {
    await act(async () => pressCanvas()); expect(taskBrowserApi.control).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector("[role='alert']")).toBeTruthy();
  }
});
it("does not take control while closing is pending", async () => {
  await open(); let finish!: () => void;
  vi.mocked(taskBrowserApi.close).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true }); }));
  await click("關閉瀏覽器"); await act(async () => pressCanvas());
  expect(taskBrowserApi.control).not.toHaveBeenCalled(); expect(sockets[0].viewOnly).toBe(true);
  await act(async () => finish());
});
it("does not take another human's control by pressing the canvas", async () => {
  value.session!.control = { mode: "human", isMe: false, since: "now" };
  await open(); await act(async () => pressCanvas());
  expect(taskBrowserApi.control).not.toHaveBeenCalled(); expect(sockets[0].viewOnly).toBe(true);
});
it("deduplicates repeated presses while takeover is pending", async () => {
  await open(); let finish!: () => void;
  vi.mocked(taskBrowserApi.control).mockImplementationOnce(() => new Promise(resolve => { finish = () => {
    value.session!.control = { mode: "human", isMe: true, since: "later" }; resolve({ ok: true });
  }; }));
  await act(async () => { pressCanvas(); pressCanvas(); });
  expect(taskBrowserApi.control).toHaveBeenCalledTimes(1); expect(sockets[0].viewOnly).toBe(true);
  await act(async () => pressCanvas()); expect(taskBrowserApi.control).toHaveBeenCalledTimes(1);
  await act(async () => finish()); expect(sockets[0].inputs).toHaveLength(2);
});
it("preserves the clicked remote position when the canvas moves and scales during takeover", async () => {
  await open(); let finish!: () => void;
  vi.mocked(taskBrowserApi.control).mockImplementationOnce(() => new Promise(resolve => { finish = () => {
    value.session!.control = { mode: "human", isMe: true, since: "later" }; resolve({ ok: true });
  }; }));
  await act(async () => pressCanvas());
  sockets[0].canvas.getBoundingClientRect = () => ({ left: 10, top: 20, width: 400, height: 200, right: 410, bottom: 220 } as DOMRect);
  await act(async () => finish());
  expect(sockets[0].inputs).toEqual([{ type: "mousedown", x: 92, y: 78 }, { type: "mouseup", x: 92, y: 78 }]);
});
it("does not replay a pending takeover into a viewer that disconnected", async () => {
  await open(); let finish!: () => void;
  vi.mocked(taskBrowserApi.control).mockImplementationOnce(() => new Promise(resolve => { finish = () => {
    value.session!.control = { mode: "human", isMe: true, since: "later" }; resolve({ ok: true });
  }; }));
  await act(async () => pressCanvas());
  await act(async () => sockets[0].dispatchEvent(new Event("disconnect")));
  await act(async () => finish()); expect(sockets[0].inputs).toHaveLength(0);
  await click("重新連線"); await act(async () => sockets[1].dispatchEvent(new Event("connect")));
  expect(sockets[1].inputs).toHaveLength(0);
});
it.each(["disconnect", "securityfailure"])("ignores canvas presses after %s", async event => {
  await open(); await act(async () => sockets[0].dispatchEvent(new Event(event)));
  await act(async () => pressCanvas()); expect(taskBrowserApi.control).not.toHaveBeenCalled();
});
it("does no work without human admin eligibility", async () => {
  await mount(false); expect(taskBrowserApi.status).not.toHaveBeenCalled(); expect(container.textContent).toBe("");
});
it.each([{ configured: false, session: null }, { configured: true, session: null }])("hides absent or disabled browser: %j", async status => {
  value = status; await mount(); expect(container.textContent).toBe(""); expect(loadBrowserRfb).not.toHaveBeenCalled();
});
it("highlights takeover, starts view-only, enables only own control and returns it", async () => {
  await open(); const socket = sockets[0];
  expect(document.body.textContent).toContain("Agent 請你接手");
  expect(socket.viewOnly).toBe(true); expect(socket.scaleViewport).toBe(true); expect(socket.resizeSession).toBe(false);
  expect(socket.url).toMatch(/^ws.*\/api\/issues\/task\/browser-session\/vnc\?ticket=one-use$/);
  await click("接手"); expect(taskBrowserApi.control).toHaveBeenCalledWith("task", { mode: "human" });
  expect(socket.viewOnly).toBe(false);
  await click("交回"); expect(socket.viewOnly).toBe(true);
  await click("原始大小"); expect(socket.scaleViewport).toBe(false);
  await click("符合視窗"); expect(socket.scaleViewport).toBe(true);
});
it("keeps another controller view-only and revokes local input when ownership changes", async () => {
  value.session!.control = { mode: "human", isMe: true, since: "now" };
  await open(); expect(sockets[0].viewOnly).toBe(false);
  value.session!.control.isMe = false;
  await click("重新整理狀態");
  expect(sockets[0].viewOnly).toBe(true); expect(document.body.textContent).toContain("另一位使用者已接手");
});
it("shows disconnect and creates a fresh ticket/RFB on explicit reconnect", async () => {
  await open(); const socket = sockets[0];
  await act(async () => socket.dispatchEvent(new Event("disconnect")));
  expect(document.body.textContent).toContain("連線已中斷"); expect(socket.viewOnly).toBe(true);
  await click("重新連線");
  expect(socket.disconnect).toHaveBeenCalled(); expect(sockets).toHaveLength(2);
  expect(taskBrowserApi.ticket).toHaveBeenCalledTimes(2);
});
it("surfaces status errors, disables input and allows explicit refresh", async () => {
  value.session!.control = { mode: "human", isMe: true, since: "now" };
  await open(); expect(sockets[0].viewOnly).toBe(false);
  vi.mocked(taskBrowserApi.status).mockRejectedValueOnce(new Error("offline"));
  await click("重新整理狀態");
  expect(sockets[0].viewOnly).toBe(true); expect(document.body.textContent).toContain("無法取得瀏覽器狀態");
  expect(button("交回").disabled).toBe(true);
  await click("重新整理狀態"); expect(sockets[0].viewOnly).toBe(false);
});
it("shows failed takeover without enabling input, and closes the browser with cleanup", async () => {
  await open(); vi.mocked(taskBrowserApi.control).mockRejectedValueOnce(new Error("failed"));
  await click("接手"); expect(sockets[0].viewOnly).toBe(true); expect(document.body.textContent).toContain("操作失敗");
  await click("關閉瀏覽器");
  expect(taskBrowserApi.close).toHaveBeenCalledWith("task"); expect(sockets[0].disconnect).toHaveBeenCalled();
  expect(document.body.textContent).toContain("瀏覽器已關閉");
});
it("keeps uncertain controls read-only until an explicit successful status refresh", async () => {
  value.session!.control = { mode: "human", isMe: true, since: "now" };
  await open(); expect(sockets[0].viewOnly).toBe(false);
  vi.mocked(taskBrowserApi.control).mockRejectedValueOnce(new Error("unknown outcome"));
  await click("交回"); expect(sockets[0].viewOnly).toBe(true);
  await click("重新整理狀態"); expect(sockets[0].viewOnly).toBe(false);
});
it("cleans up an open viewer when its task unmounts", async () => {
  await open(); const socket = sockets[0];
  await act(async () => root.render(<div />)); expect(socket.disconnect).toHaveBeenCalledOnce();
});

it("keeps task shortcuts blocked while the browser dialog owns the keyboard", async () => {
  await open();
  const { hasBlockingShortcutDialog } = await import("@/lib/keyboardShortcuts");
  expect(hasBlockingShortcutDialog()).toBe(true);
});

describe("side-panel tab content (HOM-1101)", () => {
  async function renderPanel(enabled = true, extra: React.ReactNode = null) {
    await act(async () => root.render(<QueryClientProvider client={client}>{extra}<TaskBrowserTabContent issueId="task" enabled={enabled} /></QueryClientProvider>));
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
    await act(async () => pressCanvas()); expect(sockets[0].viewOnly).toBe(false);
    await click("原始大小"); expect(sockets[0].scaleViewport).toBe(false);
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
  it("disconnects when the tab is left and does not replay control", async () => {
    await renderPanel(); const socket = sockets[0];
    await act(async () => root.render(<div />));
    expect(socket.disconnect).toHaveBeenCalledOnce(); expect(taskBrowserApi.control).not.toHaveBeenCalled();
  });
  it.each([
    ["closed", { configured: true, session: null }],
    ["disabled", { configured: false, session: null }],
  ])("shows %s state without connecting", async (_name, status) => {
    value = status as TaskBrowserStatus; await renderPanel();
    expect(sockets).toHaveLength(0); expect(taskBrowserApi.ticket).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(_name === "closed" ? /瀏覽器已關閉/ : /未啟用/);
  });
  it("shows the closed state after the browser is closed from the tab", async () => {
    await renderPanel(); await click("關閉瀏覽器");
    expect(taskBrowserApi.close).toHaveBeenCalledWith("task"); expect(sockets[0].disconnect).toHaveBeenCalled();
    expect(container.textContent).toContain("瀏覽器已關閉");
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
