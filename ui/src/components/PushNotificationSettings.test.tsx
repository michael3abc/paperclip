// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PUSH_CATEGORIES } from "@paperclipai/shared";
import { PushNotificationSettings } from "./PushNotificationSettings";
const api = vi.hoisted(() => ({ get: vi.fn(), localTest: vi.fn(), checkDevice: vi.fn(), preferences: vi.fn(), test: vi.fn(), remove: vi.fn(), mutes: vi.fn(), mute: vi.fn() }));
vi.mock("@/api/push", () => ({ pushApi: api }));
vi.mock("@/api/agents", () => ({ agentsApi: { list: vi.fn(async () => [{ id: "main", name: "michael" }, { id: "worker", name: "worker" }]) } }));
vi.mock("@/lib/web-push", () => ({ currentPushBinding: () => ({ userId: "alice", subscriptionId: "phone", companyId: "company" }),
  pushSupportMessage: () => null, testLocalNotification: api.localTest, checkWebPushDevice: () => api.checkDevice(), enableWebPush: vi.fn(), disableWebPush: vi.fn(), clearLocalPush: vi.fn() }));
describe("Push notification settings", () => {
  let container: HTMLDivElement; let root: Root; let client: QueryClient;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    api.checkDevice.mockResolvedValue(null);
    api.get.mockResolvedValue({ userId: "alice", configured: true, publicKey: "fixture", preferences: { enabled: true, categories: DEFAULT_PUSH_CATEGORIES },
      devices: [{ id: "phone", name: "iPhone", active: true, createdAt: new Date().toISOString() }], recent: [] });
    api.mutes.mockImplementation(async (companyId: string) => ({ userId: "alice", companyId, companyMuted: false, agentIds: [] }));
    api.mute.mockResolvedValue({});
    api.preferences.mockImplementation(async (_companyId, _userId, preferences) => preferences);
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  });
  afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); vi.unstubAllGlobals(); });
  async function render() {
    await act(async () => root.render(<QueryClientProvider client={client}><PushNotificationSettings userId="alice" companyId="company" companies={[{ id: "company", name: "Home" }, { id: "shopee", name: "Shopee" }]} /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  it("renders the agreed defaults and saves category changes at account scope", async () => {
    await render();
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(inputs.slice(0, 8).map(i => i.checked)).toEqual([true, true, true, true, true, true, false, false]);
    await act(async () => inputs[6].click());
    expect(api.preferences).toHaveBeenCalledWith("company", "alice", { enabled: true, categories: { ...DEFAULT_PUSH_CATEGORIES, progress: true } });
  });
  it("calls the dedicated test endpoint and describes queued delivery honestly", async () => {
    await render(); const button = [...container.querySelectorAll("button")].find(b => b.textContent === "發送測試通知")!;
    await act(async () => button.click());
    expect(api.test).toHaveBeenCalledWith("company", "alice", "phone");
    expect(container.textContent).toContain("已排入佇列");
  });
  it("offers a separate local banner check without sending a provider test", async () => {
    await render();
    const button = [...container.querySelectorAll("button")].find(b => b.textContent === "測試本機通知")!;
    await act(async () => button.click());
    expect(api.localTest).toHaveBeenCalledWith("alice", "phone");
    expect(api.test).not.toHaveBeenCalled();
  });
  it("lets the caller mute each company and filter agents in a selected company", async () => {
    await render();
    const toggle = container.querySelector<HTMLInputElement>('input[aria-label="啟用公司通知 Shopee"]')!;
    expect(toggle.checked).toBe(true);
    await act(async () => toggle.click());
    expect(api.mute).toHaveBeenCalledWith("shopee", "alice", null, true);
    expect(container.textContent).toContain("Inbox、任務頁與 Chat 照常");
    const filter = container.querySelector<HTMLInputElement>('input[aria-label="篩選 agent"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(filter, "michael"); filter.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(container.querySelector('input[aria-label="啟用 Agent 通知 michael"]')).not.toBeNull();
    expect(container.querySelector('input[aria-label="啟用 Agent 通知 worker"]')).toBeNull();
    await act(async () => (container.querySelector('input[aria-label="啟用 Agent 通知 michael"]') as HTMLInputElement).click());
    expect(api.mute).toHaveBeenCalledWith("company", "alice", "main", true);
  });
  it("shows saved opt-outs unchecked and enables without altering other preferences", async () => {
    api.mutes.mockImplementation(async (companyId: string) => ({
      userId: "alice", companyId, companyMuted: companyId === "shopee", agentIds: ["main"],
    }));
    await render();
    const company = container.querySelector<HTMLInputElement>('input[aria-label="啟用公司通知 Shopee"]')!;
    const agent = container.querySelector<HTMLInputElement>('input[aria-label="啟用 Agent 通知 michael"]')!;
    expect([company.checked, agent.checked]).toEqual([false, false]);
    expect(container.textContent).not.toContain("靜音");
    expect(api.mute).not.toHaveBeenCalled();
    await act(async () => company.click());
    expect(api.mute).toHaveBeenCalledWith("shopee", "alice", null, false);
    await act(async () => agent.click());
    expect(api.mute).toHaveBeenCalledWith("company", "alice", "main", false);
    expect(api.preferences).not.toHaveBeenCalled();
  });
  it("does not offer a server test as working when the browser subscription is gone", async () => {
    api.checkDevice.mockResolvedValue("瀏覽器訂閱已失效");
    await render();
    expect(container.textContent).toContain("瀏覽器訂閱已失效");
    expect(container.textContent).toContain("修復此裝置");
    expect([...container.querySelectorAll("button")].find(b => b.textContent === "發送測試通知")?.disabled).toBe(true);
  });
  it("shows mute load and write failures instead of an unmuted state", async () => {
    api.mutes.mockRejectedValue(new Error("靜音讀取失敗"));
    await render();
    expect(container.textContent).toContain("靜音讀取失敗");
    expect(container.querySelector('input[aria-label="啟用公司通知 Home"]')).toBeNull();
  });
  it("keeps the last saved mute state and exposes a rejected write", async () => {
    api.mute.mockRejectedValue(new Error("靜音儲存失敗")); await render();
    const toggle = container.querySelector<HTMLInputElement>('input[aria-label="啟用公司通知 Home"]')!;
    await act(async () => toggle.click());
    await vi.waitFor(() => expect(container.textContent).toContain("靜音儲存失敗"));
    expect(toggle.checked).toBe(true);
  });
  it("changes agent scope without changing the board's company selection", async () => {
    await render();
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Agent 通知公司"]')!;
    await act(async () => { select.value = "shopee"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    await act(async () => (container.querySelector('input[aria-label="啟用 Agent 通知 worker"]') as HTMLInputElement).click());
    expect(api.mute).toHaveBeenCalledWith("shopee", "alice", "worker", true);
  });
  it("surfaces configuration failures and does not request notification permission", async () => {
    api.get.mockRejectedValue(new Error("伺服器設定錯誤")); await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("伺服器設定錯誤");
    expect(container.textContent).not.toContain("發送測試通知");
  });
});
