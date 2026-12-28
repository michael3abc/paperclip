// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Agent, Issue } from "@paperclipai/shared";
import { AgentChatTabs } from "./AgentChatTabs";
import { queryKeys } from "@/lib/queryKeys";
import { TooltipProvider } from "./ui/tooltip";

const prefetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/issueDetailCache", () => ({ prefetchIssueDetailForNavigation: prefetch }));
const fixture = vi.hoisted(() => ({ chats: [] as Issue[], navigate: vi.fn(), close: vi.fn(), company: "tabs-tests" }));
vi.mock("@/hooks/useAgentChatNavigation", () => ({ useAgentChatNavigation: () => ({ companyId: fixture.company, userId: "viewer", chats: { data: fixture.chats, isSuccess: true } }) }));
vi.mock("./CoordinatorAgentSwitcher", () => ({ CoordinatorAgentSwitcher: () => null }));
vi.mock("@/api/agentChats", () => ({ agentChatsApi: { close: (...args: unknown[]) => fixture.close(...args) } }));
vi.mock("@/lib/router", () => ({ Link: ({ to, children, ...rest }: { to: string; children: ReactNode }) => <a href={to} {...rest}>{children}</a>, useNavigate: () => fixture.navigate }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, container: HTMLDivElement, client: QueryClient;
const main = { id: "main", companyId: "tabs-tests", name: "Main", urlKey: "main", adapterType: "ccpocket_bridge", adapterConfig: { role: "main" }, runtimeConfig: { heartbeat: { maxConcurrentRuns: 3 } } } as unknown as Agent;
const chat = (slot: number, extra = {}) => ({ id: `chat-${slot}`, companyId: "tabs-tests", conversationAgentId: main.id, conversationSlot: slot, conversationUserId: "viewer", title: `Topic ${slot}`, ...extra }) as Issue;
beforeEach(() => {
  vi.clearAllMocks(); fixture.chats = [chat(1), chat(2)]; fixture.company = crypto.randomUUID(); fixture.close.mockResolvedValue({});
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); client.clear(); });
async function render(slot = 2, agent = main) { await act(async () => root.render(<QueryClientProvider client={client}><TooltipProvider><AgentChatTabs agent={agent} currentSlot={slot} currentIssue={fixture.chats.find(c => c.conversationSlot === slot)} /></TooltipProvider></QueryClientProvider>)); }
const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
describe("main Chat tabs", () => {
  it.each(["pointerover", "focusin", "pointerdown"])("warms the saved slot on %s without creating a draft", async event => {
    await render();
    const link = container.querySelector<HTMLAnchorElement>('a[href="/chats/main"]')!;
    await act(async () => link.dispatchEvent(new Event(event, { bubbles: true })));
    expect(prefetch).toHaveBeenCalledWith(client, "chat-1", { issue: fixture.chats[0], history: true });
    await act(async () => button("新增 Chat")!.click());
    prefetch.mockClear();
    await act(async () => container.querySelector('a[href="/chats/main/3"]')!.dispatchEvent(new Event(event, { bubbles: true })));
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("highlights the selected route, shows title, running and unread state, and never closes Chat 1", async () => {
    fixture.chats[1] = chat(2, { activeRun: { status: "running", agentId: main.id }, isUnreadForMe: true });
    await render();
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe("/chats/main/2");
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute("title")).toBe("Topic 2");
    expect(container.querySelector('[aria-label="執行中"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="未讀訊息"]')).not.toBeNull();
    expect(button("關閉 Chat 1")).toBeNull();
    expect(button("關閉 Chat 2")?.disabled).toBe(true);
    expect(button("關閉 Chat 2")?.parentElement?.title).toContain("Stop");
  });
  it.each(["queued", "running", "scheduled_retry"])("only locks the Chat with %s work, even if idle Chats remain active", async status => {
    fixture.chats = [chat(1), chat(3, { conversationState: "active" }), chat(4, { conversationState: "active" })];
    const feed = queryKeys.liveRuns(main.companyId);
    client.setQueryData(feed, [
      { id: "other", issueId: "chat-4", agentId: main.id, status },
      { id: "done", issueId: "chat-3", agentId: main.id, status: "succeeded" },
      { id: "unbound", issueId: null, agentId: main.id, status: "running" },
    ]);
    await render(3);
    expect(container.querySelectorAll('[aria-label="執行中"]')).toHaveLength(1);
    expect(container.querySelector('a[aria-current="page"] [aria-label="執行中"]')).toBeNull();
    expect(button("關閉 Chat 3")?.disabled).toBe(false);
    expect(button("關閉 Chat 4")?.disabled).toBe(true);
    await act(async () => { client.setQueryData(feed, []); await new Promise(resolve => setTimeout(resolve, 5)); });
    expect(button("關閉 Chat 4")?.disabled).toBe(false);
    expect(container.querySelector('[aria-label="執行中"]')).toBeNull();
  });
  it("keeps the server's pending-run veto without a live feed", async () => {
    fixture.chats[1] = chat(2, { conversationCloseDisabledReason: "仍有待執行工作" });
    await render();
    expect(button("關閉 Chat 2")?.disabled).toBe(true);
    expect(button("關閉 Chat 2")?.parentElement?.title).toBe("仍有待執行工作");
  });
  it("opens the smallest empty slot as a draft without creating a task, and hides + at capacity", async () => {
    fixture.chats = [chat(1), chat(3)]; await render(1);
    await act(async () => button("新增 Chat")!.click());
    expect(fixture.navigate).toHaveBeenCalledWith("/chats/main/2");
    expect(fixture.close).not.toHaveBeenCalled();
    await render(2);
    expect(button("新增 Chat")).toBeNull();
    expect(container.querySelector('nav')?.classList.contains("overflow-x-auto")).toBe(true);
  });
  it("keeps tabs after a cap reduction and hides the bar for a single-slot main or other agents", async () => {
    await render(2, { ...main, runtimeConfig: { heartbeat: { maxConcurrentRuns: 1 } } });
    expect(container.textContent).toContain("Chat 2"); expect(button("新增 Chat")).toBeNull();
    fixture.chats = [chat(1)]; await render(1, { ...main, runtimeConfig: { heartbeat: { maxConcurrentRuns: 1 } } });
    expect(container.querySelector("nav")).toBeNull();
    await render(1, { ...main, adapterType: "process" }); expect(container.querySelector("nav")).toBeNull();
  });
  it("disables close with the server's unfinished-task explanation", async () => {
    fixture.chats[1] = chat(2, { conversationCloseDisabledReason: "交辦 task 尚未結束" }); await render();
    expect(button("關閉 Chat 2")?.disabled).toBe(true);
    expect(button("關閉 Chat 2")?.parentElement?.title).toBe("交辦 task 尚未結束");
  });
  it("confirms a close, keeps API failures visible, then closes and returns to Chat 1", async () => {
    fixture.close.mockRejectedValueOnce(new Error("請先按 Stop")); await render();
    await act(async () => button("關閉 Chat 2")!.click());
    expect(document.body.textContent).toContain("紀錄會保留成一般已完成的 task");
    const confirm = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent === "關閉 Chat")!;
    await act(async () => { confirm().click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(document.body.textContent).toContain("請先按 Stop"); expect(fixture.navigate).not.toHaveBeenCalled();
    await act(async () => { confirm().click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(fixture.close).toHaveBeenLastCalledWith(main.companyId, main.id, 2);
    expect(fixture.navigate).toHaveBeenCalledWith("/chats/main");
  });
});
