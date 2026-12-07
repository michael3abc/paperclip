// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskBrowserStatus } from "@paperclipai/shared";
import { taskBrowserApi } from "@/api/task-browser";
import { loadBrowserRfb } from "@/lib/task-browser-rfb";
import { TaskBrowser } from "./TaskBrowser";

vi.mock("@/api/task-browser", () => ({ taskBrowserApi: { status: vi.fn(), ticket: vi.fn(), control: vi.fn(), close: vi.fn() } }));
vi.mock("@/lib/task-browser-rfb", () => ({ loadBrowserRfb: vi.fn() }));
vi.mock("@/lib/page-visibility", () => ({ usePageVisibility: () => ({ visible: true, focused: true }) }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

class Rfb extends EventTarget {
  viewOnly = false; scaleViewport = false; resizeSession = true;
  disconnect = vi.fn();
  constructor(readonly target: HTMLElement, readonly url: string) { super(); sockets.push(this); }
}
let sockets: Rfb[], root: Root, container: HTMLDivElement, client: QueryClient, value: TaskBrowserStatus;
beforeEach(() => {
  vi.clearAllMocks(); sockets = [];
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
