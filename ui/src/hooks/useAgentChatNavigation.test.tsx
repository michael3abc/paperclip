// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Agent, Issue } from "@paperclipai/shared";
import { queryKeys } from "@/lib/queryKeys";
import { recordAgentChatVisit } from "@/lib/recent-agent-chats";
import { resetIssueChatBootstrapsForTest } from "@/lib/issue-chat-bootstrap";
import { TASK_COLLECTION_PAINTED_EVENT } from "@/lib/issue-detail-preload-events";
import { useAgentChatNavigation } from "./useAgentChatNavigation";

const f = vi.hoisted(() => ({ companyId: "company", userId: "viewer", navigationKey: "one", bootstrap: vi.fn(), prefetch: vi.fn() }));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: f.companyId }) }));
vi.mock("@/lib/router", () => ({ useLocation: () => ({ key: f.navigationKey }), useNavigate: () => vi.fn() }));
vi.mock("@/api/issues", () => ({ issuesApi: { chatBootstrap: f.bootstrap } }));
vi.mock("@/lib/issueDetailCache", async importOriginal => ({ ...await importOriginal<object>(), prefetchIssueDetailForNavigation: f.prefetch }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let client: QueryClient, root: Root, container: HTMLDivElement;
let navigation: ReturnType<typeof useAgentChatNavigation>;
function Probe() { navigation = useAgentChatNavigation(); return null; }
const chats = Array.from({ length: 8 }, (_, i) => ({ id: `chat-${i}`, identifier: `PAP-${i}`, companyId: "company", conversationAgentId: `agent-${i}`, conversationSlot: 1 })) as Issue[];
function seed() {
  client.setQueryData(queryKeys.auth.session, { user: { id: f.userId } });
  client.setQueryData(queryKeys.agents.list(f.companyId), []);
  client.setQueryData(queryKeys.agentChats.list(f.companyId, f.userId), chats);
}
async function render() { await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>)); }
async function settle() { await act(async () => { await vi.advanceTimersByTimeAsync(400); }); }
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); localStorage.clear(); resetIssueChatBootstrapsForTest();
  localStorage.setItem("paperclip.recentAgentChats:company:viewer", "[]");
  f.navigationKey = "one";
  client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  seed();
  f.bootstrap.mockImplementation(async (_company: string, refs: string[]) => ({ items: refs.map(ref => ({
    ref, issue: chats.find(chat => chat.id === ref), recentComments: { comments: [], hasMore: false, oldestCommentId: null, latestCommentId: null },
    commentInputFacts: [], recentActivity: [], recentRuns: [], interactions: [], attachments: [], liveRuns: [], activeRun: null,
  })) }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); vi.useRealTimers(); });
it("warms five visited Chats from the already loaded sidebar list and deduplicates navigation", async () => {
  for (let i = 0; i < 8; i++) recordAgentChatVisit(f.companyId, f.userId, `agent-${i}`, `chat-${i}`);
  await render(); await settle();
  expect(f.bootstrap).toHaveBeenCalledExactlyOnceWith(f.companyId, ["chat-7", "chat-6", "chat-5", "chat-4", "chat-3"]);
  f.navigationKey = "two";
  await render(); await settle();
  expect(f.bootstrap).toHaveBeenCalledTimes(1);
});
it("warms Chat code when listed Chats have no recorded visits, without fetching their data", async () => {
  const painted = vi.fn(); window.addEventListener(TASK_COLLECTION_PAINTED_EVENT, painted);
  await render(); await settle();
  expect(painted).toHaveBeenCalled(); expect(f.bootstrap).not.toHaveBeenCalled();
  window.removeEventListener(TASK_COLLECTION_PAINTED_EVENT, painted);
});
it("warms only a saved preferred slot on navigation intent", async () => {
  await render();
  act(() => navigation.warmChat({ id: "agent-2" } as Agent));
  expect(f.prefetch).toHaveBeenCalledWith(client, "chat-2", { issue: chats[2], history: true });
  f.prefetch.mockClear();
  act(() => navigation.warmChat({ id: "draft" } as Agent));
  expect(f.prefetch).not.toHaveBeenCalled();
});
