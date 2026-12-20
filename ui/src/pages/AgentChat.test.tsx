// @vitest-environment jsdom
import { ChatModelContext } from "@/components/task-chat/chat-model";
import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Routes, Route, Link, useLocation, useParams } from "react-router-dom";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Issue } from "@paperclipai/shared";
import { queryKeys } from "@/lib/queryKeys";
import { AgentChat } from "./AgentChat";

const fixture = vi.hoisted(() => ({ get: vi.fn(), ensure: vi.fn(), saveModel: vi.fn(), list: vi.fn(), session: vi.fn(), resolved: vi.fn() }));
vi.mock("@/api/agentChats", () => ({ agentChatsApi: { get: fixture.get, ensure: fixture.ensure, saveModel: fixture.saveModel } }));
vi.mock("@/api/agents", () => ({ agentsApi: { list: fixture.list } }));
vi.mock("@/api/auth", () => ({ authApi: { getSession: fixture.session } }));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "company" }) }));
vi.mock("@/hooks/useAgentChatEnabled", () => ({ useAgentChatEnabled: () => ({ enabled: true, loaded: true }) }));
vi.mock("@/lib/router", () => ({ Link: (props: import("react").ComponentProps<typeof Link>) => <Link {...props} />, useLocation: () => useLocation(), useParams: () => useParams() }));
vi.mock("./IssueDetail", () => ({ TaskDetailSurface: ({ conversation }: { conversation: { slot: number; issue: Issue | null; ensureIssue: () => Promise<Issue> } }) => {
  const control = useContext(ChatModelContext)!;
  return <>
  <p>{conversation.slot}:{conversation.issue?.id ?? "draft"}</p>
  <button onClick={() => { void conversation.ensureIssue().then(fixture.resolved); }}>First send</button><Link to="/chats/main/3">Switch to Chat 3</Link>
  <button id="select" onClick={() => {
    const pending = control.save({ provider: "claude", model: "host/claude/sonnet", effort: "high", serviceTier: "standard" });
    control.barrier.pending = pending;
    void pending.then(() => { delete control.barrier.pending; });
  }}>Claude</button>
  <span id="provider">{control.selection?.provider ?? "default"}</span>
</>;
} }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, container: HTMLDivElement, client: QueryClient;
const chat = (slot: number) => ({ id: `chat-${slot}`, companyId: "company", conversationAgentId: "main", conversationSlot: slot }) as Issue;
beforeEach(() => {
  vi.clearAllMocks(); fixture.get.mockResolvedValue(null); fixture.ensure.mockResolvedValue(chat(2));
  fixture.list.mockResolvedValue([{ id: "main", urlKey: "main", name: "Main", companyId: "company" }]);
  fixture.session.mockResolvedValue({ user: { id: "viewer" } });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); client.clear(); });
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
async function render(path = "/chats/main/2") {
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/chats/:agentRef" element={<AgentChat />} /><Route path="/chats/:agentRef/:slot" element={<AgentChat />} />
  </Routes></MemoryRouter></QueryClientProvider>));
  for (let i = 0; i < 6; i++) await flush();
}
describe("AgentChat numbered routes", () => {
  it("keeps the draft local until the first write and carries its selection once", async () => {
    await render();
    await act(async () => container.querySelector<HTMLButtonElement>("#select")!.click());
    expect(fixture.ensure).not.toHaveBeenCalled();
    expect(fixture.saveModel).not.toHaveBeenCalled();
    expect(container.querySelector("#provider")!.textContent).toBe("claude");
    await act(async () => container.querySelector("button")!.click());
    expect(fixture.ensure).toHaveBeenCalledExactlyOnceWith("company", "main", 2,
      { provider: "claude", model: "host/claude/sonnet", effort: "high", serviceTier: "standard" });
  });
  it("waits for a delayed write and keeps its response on the original issue", async () => {
    let finish!: (result: unknown) => void;
    fixture.saveModel.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    fixture.get.mockImplementation(async (_company, _main, slot) => chat(slot));
    await render();
    await act(async () => container.querySelector<HTMLButtonElement>("#select")!.click());
    await act(async () => container.querySelector("button")!.click());
    expect(fixture.resolved).not.toHaveBeenCalled();
    await act(async () => container.querySelector("a")!.click());
    for (let i = 0; i < 3; i++) await flush();
    await act(async () => finish({ revision: "new", selection: { provider: "claude" } }));
    await flush();
    expect(fixture.resolved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "chat-2" }));
    expect(container.querySelector("#provider")!.textContent).toBe("default");
    expect(client.getQueryData(queryKeys.agentChats.detail("company", "viewer", "main", 3))).toEqual(chat(3));
  });
  it("starts a numbered lookup before the roster and adopts its pending read", async () => {
    let resolveRoster!: (value: unknown[]) => void;
    fixture.list.mockReturnValue(new Promise(resolve => { resolveRoster = resolve; }));
    await render();
    expect(fixture.get).toHaveBeenCalledExactlyOnceWith("company", "main", 2);
    await act(async () => resolveRoster([{ id: "main", urlKey: "main", name: "Main", companyId: "company" }]));
    for (let index = 0; index < 3; index++) await flush();
    expect(container.textContent).toContain("2:draft");
    expect(fixture.get).toHaveBeenCalledTimes(1);
    expect(fixture.ensure).not.toHaveBeenCalled();
  });
  it("reads a bookmarked slot without creating it, creates only on first send, and isolates route changes", async () => {
    await render(); expect(container.textContent).toContain("2:draft");
    expect(fixture.get).toHaveBeenCalledWith("company", "main", 2); expect(fixture.ensure).not.toHaveBeenCalled();
    await act(async () => container.querySelector("button")!.click()); await flush();
    expect(fixture.ensure).toHaveBeenCalledWith("company", "main", 2);
    expect(fixture.resolved).toHaveBeenCalledWith(expect.objectContaining({ conversationSlot: 2 }));
    await act(async () => container.querySelector("a")!.click()); for (let i = 0; i < 3; i++) await flush();
    expect(container.textContent).toContain("3:draft"); expect(fixture.get).toHaveBeenLastCalledWith("company", "main", 3);
    expect(fixture.ensure).toHaveBeenCalledTimes(1);
  });
  it("selects only its slot from cached history and keeps the old URL on Chat 1", async () => {
    client.setQueryData(queryKeys.agentChats.list("company", "viewer"), [chat(3), chat(2), chat(1)]);
    fixture.get.mockResolvedValue(chat(1)); await render("/chats/main");
    expect(container.textContent).toContain("1:chat-1"); expect(fixture.get).toHaveBeenCalledWith("company", "main", 1);
    expect(fixture.ensure).not.toHaveBeenCalled();
  });
});
