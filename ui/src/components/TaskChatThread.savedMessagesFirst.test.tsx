// @vitest-environment jsdom
// HOM-1534: a saved Chat that already has confirmed readable messages opens on them.
// The three coordination reads (pending questions, decision receipts, task handoffs)
// keep their queries and merge in when they return; they never hide the saved messages.

import type { ReactElement } from "react";
import { act, forwardRef, useImperativeHandle, type ForwardedRef } from "react";
import { flushSync } from "react-dom";
import { ToastProvider } from "@/context/ToastContext";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "@/api/client";
import { ApiError } from "@/api/api-error";
import { ThemeProvider } from "@/context/ThemeContext";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TaskChatThread } from "./TaskChatThread";
import { TaskChatScrollNavigation, useTaskChatScrollNavigation } from "@/components/task-chat/scroll-navigation";

vi.mock("@/hooks/useCoordinatorWorkspaceEnabled", () => ({
  useCoordinatorWorkspaceEnabled: () => ({ enabled: true, userId: "user-1", loaded: true }),
}));
const transcriptState = vi.hoisted(() => ({
  transcriptByRun: new Map<string, unknown[]>(), hydratedRunIds: undefined as Set<string> | undefined,
}));
vi.mock("@/components/transcript/useLiveRunTranscripts", () => ({
  useLiveRunTranscripts: () => ({
    transcriptByRun: new Map(transcriptState.transcriptByRun), isInitialHydrating: false,
    hydratedRunIds: transcriptState.hydratedRunIds, truncatedRunIds: new Set<string>(),
  }),
}));
const nativeState = vi.hoisted(() => ({
  transcriptByRun: new Map<string, unknown[]>(), hydratedRunIds: new Set<string>(), terminalHydratedRunIds: new Set<string>(),
}));
vi.mock("@/components/transcript/useNativeRunTranscripts", () => ({
  useNativeRunTranscripts: () => ({
    transcriptByRun: new Map(nativeState.transcriptByRun), errorsByRun: new Map(),
    hydratedRunIds: nativeState.hydratedRunIds, terminalHydratedRunIds: nativeState.terminalHydratedRunIds,
  }),
}));
vi.mock("@/context/SidebarContext", () => ({ useSidebar: () => ({ isMobile: false }) }));
vi.mock("@/hooks/useStreamlinedUiEnabled", () => ({ useStreamlinedUiEnabled: () => ({ enabled: true, loaded: true }) }));
const planState = vi.hoisted(() => ({ isLoading: false, data: null as Record<string, unknown> | null }));
vi.mock("@/hooks/useIssuePlanDocument", () => ({
  useIssuePlanDocument: () => ({ data: planState.data, isLoading: planState.isLoading, isError: false, refetch: () => {} }),
}));
vi.mock("@/hooks/useStreamlinedUiEnabled", () => ({ useStreamlinedUiEnabled: () => ({ enabled: true, loaded: true }) }));
vi.mock("@/lib/router", () => ({
  useLocation: () => ({ pathname: "/issues/issue", hash: "", search: "", key: "test", state: null }),
  Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => <a href={to} {...props}>{children}</a>,
}));
vi.mock("@/components/MarkdownEditor", () => ({
  touchKeyboardPrimary: () => false,
  MarkdownEditor: forwardRef(function MockMarkdownEditor({ value }: { value: string }, ref: ForwardedRef<unknown>) {
    useImperativeHandle(ref, () => ({ insertMarkdown: () => {}, focus: () => {} }));
    return <div data-testid="mock-editor">{value}</div>;
  }),
}));

type Kind = "questions" | "receipts" | "handoffs";
interface Call { kind: Kind; issueId: string; resolve: (value: unknown) => void; reject: (error: unknown) => void }

const calls = vi.hoisted(() => ({ list: [] as Call[] }));

function kindOf(path: string): Kind | null {
  if (/\/pending-questions(\?|$)/.test(path)) return "questions";
  if (/\/decision-receipts(\?|$)/.test(path)) return "receipts";
  if (/\/chat-handoffs(\?|$)/.test(path)) return "handoffs";
  return null;
}

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  calls.list.length = 0;
  planState.isLoading = false;
  planState.data = null;
  transcriptState.transcriptByRun.clear();
  transcriptState.hydratedRunIds = undefined;
  nativeState.transcriptByRun.clear();
  nativeState.hydratedRunIds = new Set();
  nativeState.terminalHydratedRunIds = new Set();
  vi.spyOn(api, "get").mockImplementation(((path: string) => {
    const kind = kindOf(path);
    if (!kind) return new Promise(() => {});
    const issueId = /\/issues\/([^/]+)\//.exec(path)![1]!;
    return new Promise<unknown>((resolve, reject) => { calls.list.push({ kind, issueId, resolve, reject }); });
  }) as typeof api.get);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

afterEach(() => {
  flushSync(() => root.unmount());
  queryClient.clear();
  container.remove();
  vi.restoreAllMocks();
});

function render(ui: ReactElement) {
  flushSync(() => root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider><TooltipProvider>{ui}</TooltipProvider></ThemeProvider>
    </QueryClientProvider>,
  ));
}

/** Waits for the thread's own layout-stable reveal (same wait as TaskChatThread.test.tsx). */
async function revealed() {
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); });
    expect(container.querySelector('[data-testid="task-chat-thread"] > [aria-busy="false"]')).not.toBeNull();
  });
}

async function settle(waitForReveal = true) {
  if (waitForReveal) await revealed();
  await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); });
  await act(async () => { await Promise.resolve(); });
}

const pendingCalls = (kind: Kind, issueId: string) => calls.list.filter((call) => call.kind === kind && call.issueId === issueId);
const respond = async (kind: Kind, issueId: string, value: unknown, index = 0) => {
  const call = pendingCalls(kind, issueId)[index]!;
  await act(async () => { call.resolve(value); await Promise.resolve(); });
};
const emptyPage = { items: [], nextCursor: null };
const resolveAll = async (issueId: string, except: Kind[] = []) => {
  if (!except.includes("questions")) await respond("questions", issueId, []);
  if (!except.includes("receipts")) await respond("receipts", issueId, emptyPage);
  if (!except.includes("handoffs")) await respond("handoffs", issueId, emptyPage);
};

function savedComment(issueId: string, index: number, overrides: Record<string, unknown> = {}) {
  const at = new Date(`2026-12-15T10:0${index * 2}:00.000Z`);
  return {
    id: `${issueId}-comment-${index}`, companyId: "company-1", issueId, authorType: "user" as const,
    authorAgentId: null, authorUserId: "user-1", body: `Saved message ${issueId} ${index}`,
    presentation: null, metadata: null, createdAt: at, updatedAt: at, ...overrides,
  };
}
const thread = (issueId: string, comments: ReturnType<typeof savedComment>[], extra: Record<string, unknown> = {}) => (
  <TaskChatThread issueId={issueId} companyId="company-1" conversationMode comments={comments} onAdd={async () => {}} {...extra} />
);
const savedThree = (issueId: string) => [1, 2, 3].map((index) => savedComment(issueId, index));
const receipt = (id: string, resolvedAt: string, label = `Receipt ${id}`) => ({
  id, sourceKind: "issue_thread_interaction", sourceId: `source-${id}`, issueId: "chat-a", issueIdentifier: "HOM-1",
  issueTitle: "Chat", agentId: null, agentName: null, projectId: null, projectName: null, title: "Decision", outcome: "accepted",
  label, resolvedAt, resolvedByUserId: "user-1", resolvedByAgentId: null, href: `/issues/chat-a#${id}`, target: null,
});
const handoff = (id: string, createdAt: string, title = `Handoff ${id}`) => ({
  id, issueId: `task-${id}`, identifier: `HOM-${id}`, title, status: "todo", displayStatus: "todo", createdAt,
  sourceRunId: null, suggestionInteractionId: null,
});
const anchors = () => [...container.querySelectorAll("[data-thread-anchor]")].map((node) => node.getAttribute("data-thread-anchor"));
const readable = () => {
  const content = container.querySelector('[data-testid="task-chat-history-content"]');
  return Boolean(content) && !content!.hasAttribute("inert") && !content!.closest("[inert]")
    && container.querySelector('[data-testid="task-chat-history-loading"]') === null;
};

describe("saved Chat messages open before the coordination reads return", () => {
  it("shows saved messages while all three reads are still unreturned", async () => {
    render(thread("chat-a", savedThree("chat-a")));
    await settle();
    expect(pendingCalls("questions", "chat-a")).toHaveLength(1);
    expect(pendingCalls("receipts", "chat-a")).toHaveLength(1);
    expect(pendingCalls("handoffs", "chat-a")).toHaveLength(1);
    expect(readable()).toBe(true);
    expect(container.textContent).toContain("Saved message chat-a 1");
    expect(container.textContent).toContain("Saved message chat-a 3");
    expect(container.querySelector('[data-testid="mock-editor"]')).not.toBeNull();
  });

  it.each<Kind>(["questions", "receipts", "handoffs"])("stays readable while only the %s read is delayed", async (kind) => {
    render(thread("chat-a", savedThree("chat-a")));
    await resolveAll("chat-a", [kind]);
    await settle();
    expect(pendingCalls(kind, "chat-a")).toHaveLength(1);
    expect(readable()).toBe(true);
    expect(container.textContent).toContain("Saved message chat-a 2");
  });

  it("merges a late decision receipt once, in steady-state order, without hiding the messages", async () => {
    render(thread("chat-a", savedThree("chat-a")));
    await settle();
    await respond("receipts", "chat-a", { items: [receipt("r1", "2026-12-15T10:03:00.000Z")], nextCursor: null });
    await respond("questions", "chat-a", []);
    await respond("handoffs", "chat-a", emptyPage);
    await settle();
    const after = anchors();
    expect(after.filter((id) => id === "decision-receipt:r1")).toHaveLength(1);
    const receiptIndex = after.indexOf("decision-receipt:r1");
    const first = after.findIndex((id) => id?.endsWith("chat-a-comment-1"));
    const second = after.findIndex((id) => id?.endsWith("chat-a-comment-2"));
    expect(receiptIndex).toBeGreaterThan(first);
    expect(receiptIndex).toBeLessThan(second);
    expect(container.textContent).toContain("Receipt r1");
    expect(readable()).toBe(true);
  });

  it("merges a late task handoff once, ordered by its creation time", async () => {
    render(thread("chat-a", savedThree("chat-a")));
    await settle();
    await respond("handoffs", "chat-a", { items: [handoff("h1", "2026-12-15T10:03:00.000Z")], nextCursor: null });
    await respond("questions", "chat-a", []);
    await respond("receipts", "chat-a", emptyPage);
    await settle();
    const after = anchors();
    expect(after.filter((id) => id === "h1")).toHaveLength(1);
    const first = after.findIndex((id) => id?.endsWith("chat-a-comment-1"));
    const second = after.findIndex((id) => id?.endsWith("chat-a-comment-2"));
    expect(after.indexOf("h1")).toBeGreaterThan(first);
    expect(after.indexOf("h1")).toBeLessThan(second);
    expect(container.textContent).toContain("Handoff h1");
  });

  it.each<[Kind, string]>([
    ["questions", "Task questions couldn’t load."],
    ["receipts", "Decision updates couldn’t load."],
    ["handoffs", "Created tasks couldn’t load."],
  ])("keeps messages readable when the %s read fails, shows Retry, and merges after Retry", async (kind, message) => {
    render(thread("chat-a", savedThree("chat-a")));
    await resolveAll("chat-a", [kind]);
    await act(async () => { pendingCalls(kind, "chat-a")[0]!.reject(new ApiError("down", 500, null)); await Promise.resolve(); });
    await settle();
    expect(readable()).toBe(true);
    expect(container.textContent).toContain("Saved message chat-a 1");
    expect(container.textContent).toContain(message);
    const retry = [...container.querySelectorAll("button")].find((button) => button.textContent === "Retry");
    expect(retry).toBeDefined();
    await act(async () => { retry!.click(); await Promise.resolve(); });
    expect(pendingCalls(kind, "chat-a")).toHaveLength(2);
    const page = kind === "questions" ? [] : emptyPage;
    await respond(kind, "chat-a", page, 1);
    await settle();
    expect(container.textContent).not.toContain(message);
    expect(container.textContent).toContain("Saved message chat-a 2");
  });

  it("does not let the previous Chat's late response enter the new Chat", async () => {
    render(thread("chat-a", savedThree("chat-a")));
    await settle();
    render(thread("chat-b", savedThree("chat-b")));
    await settle();
    expect(container.textContent).toContain("Saved message chat-b 1");
    expect(container.textContent).not.toContain("Saved message chat-a 1");
    await respond("receipts", "chat-a", { items: [receipt("late-a", "2026-12-15T10:03:00.000Z", "Receipt from chat A")], nextCursor: null });
    await respond("handoffs", "chat-a", { items: [handoff("late-a", "2026-12-15T10:03:00.000Z", "Handoff from chat A")], nextCursor: null });
    await settle();
    expect(container.textContent).not.toContain("Receipt from chat A");
    expect(container.textContent).not.toContain("Handoff from chat A");
    expect(anchors()).not.toContain("decision-receipt:late-a");
    await respond("receipts", "chat-b", { items: [receipt("b1", "2026-12-15T10:03:00.000Z", "Receipt from chat B")], nextCursor: null });
    await settle();
    expect(container.textContent).toContain("Receipt from chat B");
    expect(container.textContent).not.toContain("Receipt from chat A");
  });
});

describe("the wait stays where saved messages are not confirmed readable", () => {
  it("keeps waiting when the Chat has no saved messages", async () => {
    render(thread("chat-a", []));
    await settle(false);
    expect(readable()).toBe(false);
    await resolveAll("chat-a");
    await settle();
    expect(readable()).toBe(true);
  });

  it.each([
    ["optimistic", { clientStatus: "pending" }],
    ["queued", { queueState: "queued" }],
    ["empty", { body: "   " }],
    ["another task", { issueId: "other-task" }],
    ["another company", { companyId: "other-company" }],
  ])("does not treat a %s comment as readable saved history", async (_label, overrides) => {
    render(thread("chat-a", [savedComment("chat-a", 1, overrides)]));
    await settle(false);
    expect(readable()).toBe(false);
  });

  it("keeps the plan gate: with readable messages the list stays hidden/inert until the plan is known", async () => {
    // A confirmation card that an unknown (still loading) plan could make outdated must never be briefly clickable.
    planState.isLoading = true;
    try {
      render(thread("chat-a", savedThree("chat-a")));
      await settle(false);
      expect(readable()).toBe(false);
      expect(container.querySelector('[data-testid="task-chat-history-content"]')?.hasAttribute("inert")).toBe(true);
    } finally {
      planState.isLoading = false;
    }
    render(thread("chat-a", savedThree("chat-a")));
    await settle();
    expect(readable()).toBe(true);
  });

  it("keeps the initial-history gate (plan, interactions, activity, runtime) even with readable messages", async () => {
    render(thread("chat-a", savedThree("chat-a"), { initialHistoryPending: true }));
    await settle(false);
    expect(readable()).toBe(false);
    await resolveAll("chat-a");
    render(thread("chat-a", savedThree("chat-a"), { initialHistoryPending: false }));
    await settle();
    expect(readable()).toBe(true);
  });
});

// ---- HOM-1534 A3: deep link, live output / missing answer, plan gate, valid question -----------------------
const planDoc = (revision: number) => ({
  id: "document-plan", companyId: "company-1", issueId: "chat-a", key: "plan", title: "Plan", format: "markdown",
  body: "# Plan", latestRevisionId: `revision-${revision}`, latestRevisionNumber: revision,
  createdByAgentId: "agent-1", createdByUserId: null, updatedByAgentId: "agent-1", updatedByUserId: null,
  lockedAt: null, lockedByAgentId: null, lockedByUserId: null,
  createdAt: new Date("2026-12-15T10:00:00.000Z"), updatedAt: new Date("2026-12-15T10:20:00.000Z"),
});
const interactionBase = (id: string, kind: string, title: string, payload: Record<string, unknown>) => ({
  id, companyId: "company-1", issueId: "chat-a", kind, title, summary: null, status: "pending",
  continuationPolicy: "wake_assignee", resolverPolicy: "anyone", requestedResolverPolicy: "anyone",
  effectiveResolverPolicy: "anyone", resolverPolicyProvenance: "inherited", effectiveResolverPolicySource: "requested",
  legacyResolverPolicyAliases: { requested: "board_or_agents", effective: "board_or_agents" },
  createdByAgentId: "agent-1", createdByUserId: null, sourceRunId: null, resolvedByAgentId: null, resolvedByUserId: null,
  createdAt: new Date("2026-12-15T10:07:00.000Z"), updatedAt: new Date("2026-12-15T10:07:00.000Z"), resolvedAt: null,
  payload, result: null,
});
const oldPlanConfirmation = () => interactionBase("plan-review", "request_confirmation", "Review the Plan", {
  version: 1, prompt: "Approve this Plan?",
  target: { type: "issue_document", issueId: "chat-a", documentId: "document-plan", key: "plan", revisionId: "revision-3", revisionNumber: 3, label: "Plan revision 3" },
});
const validQuestion = () => interactionBase("q-valid", "ask_user_questions", "Which color?", {
  version: 1, questions: [{ id: "q-valid-question", prompt: "Which color?", selectionMode: "single", required: true,
    options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }],
});
const takeover = () => container.querySelector('[data-testid="task-chat-composer-takeover"]');
const clickable = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")]
  .filter((button) => button.textContent?.trim() === text && !button.closest("[inert]") && !button.disabled);

describe("HOM-1534 A3: retained gates and behavior while the supplementary reads are pending", () => {
  it("deep link: the target comment is positioned and ready while all three reads are still unreturned", async () => {
    function Readiness() { return <span data-testid="target-ready">{String(useTaskChatScrollNavigation().ready)}</span>; }
    const comments = savedThree("chat-a");
    const target = comments[0]!;
    render(
      <TaskChatScrollNavigation.Provider value={{ key: "deep", hash: `#comment-${target.id}`, restore: false }}>
        {thread("chat-a", comments, { threadHeader: <Readiness /> })}
      </TaskChatScrollNavigation.Provider>,
    );
    await settle();
    expect(pendingCalls("questions", "chat-a")).toHaveLength(1);
    expect(pendingCalls("receipts", "chat-a")).toHaveLength(1);
    expect(pendingCalls("handoffs", "chat-a")).toHaveLength(1);
    expect(readable()).toBe(true);
    expect(container.querySelector('[data-testid="target-ready"]')?.textContent).toBe("true");
    const row = container.querySelector(`[data-thread-anchor="${target.id}"]`);
    expect(row).not.toBeNull();
    expect(row?.closest("[inert]")).toBeNull();
    expect(row?.textContent).toContain(`Saved message chat-a 1`);
    // The late cards then merge without replacing the target row.
    await respond("receipts", "chat-a", { items: [receipt("r-deep", "2026-12-15T10:03:00.000Z")], nextCursor: null });
    await settle(false);
    expect(container.querySelector(`[data-thread-anchor="${target.id}"]`)).toBe(row);
    expect(anchors().filter((id) => id === "decision-receipt:r-deep")).toHaveLength(1);
  });

  it("shows queued assistant progress once in the conversation without a click or a new message", async () => {
    const model = "controller-host/codex/gpt-6-astra";
    const agent = { id: "agent-1", name: "Assistant", adapterType: "ccpocket_bridge",
      adapterConfig: { model, role: "main", hostId: "controller-host", provider: "codex" } };
    const text = "我會先重新核對 C0738 和佇列交接。\n再檢查四張卡的磁碟餘量。";
    const get = vi.mocked(api.get);
    const other = get.getMockImplementation()!;
    let note: string | null = text;
    get.mockImplementation((path: string) => path.startsWith("/issues/chat-a/chat-commands")
      ? Promise.resolve({ model, attached: true, goalKnown: true, nativePlan: true,
        progress: note && { text: note, at: "2026-12-25T18:07:00Z", textAt: "2026-12-25T18:07:00Z" } })
      : other(path));
    const onAdd = vi.fn();
    const props = { currentAssigneeValue: "agent:agent-1", agentMap: new Map([[agent.id, agent]]), onAdd };
    render(<ToastProvider>{thread("chat-a", savedThree("chat-a"), props)}</ToastProvider>);
    await settle();
    const progress = () => container.querySelector('[data-testid="native-chat-progress"]');
    expect(progress()?.textContent).toContain("Waiting for the preceding turn");
    expect(progress()?.textContent).toContain("Previous turn");
    expect(progress()?.querySelector(".paperclip-chat-markdown")?.textContent).toBe(text);
    expect(progress()?.closest('[data-testid="task-chat-composer-dock"]')).toBeNull();
    expect(container.querySelector('[aria-label="Pending delivery"]')).toBeNull();
    note = "核對完成";
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(progress()?.querySelector(".paperclip-chat-markdown")?.textContent).toBe(note);
    expect(container.textContent).not.toContain("C0738");
    note = null;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(progress()).toBeNull();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("labels the preceding turn while a paused Goal and a queued Chat share the screen", async () => {
    const model = "controller-host/codex/gpt-6-astra";
    const agent = { id: "agent-1", name: "Assistant", adapterType: "ccpocket_bridge",
      adapterConfig: { model, role: "main", hostId: "controller-host", provider: "codex" } };
    const get = vi.mocked(api.get);
    const other = get.getMockImplementation()!;
    let text = "**Preview** [Site](https://example.org/demo) [Archive](sandbox:/private/report.zip) [Partial](sandbox:/private/file";
    let queued = true;
    get.mockImplementation((path: string) => path.startsWith("/issues/chat-a/chat-commands")
      ? Promise.resolve({ model, provider: "codex", attached: true, goalKnown: true, nativePlan: true,
        goal: { objective: "Check the batch", status: "paused" },
        progress: queued ? { text, at: "2026-12-15T10:08:00Z", textAt: "2026-12-15T10:07:30Z" } : null })
      : other(path));
    const live = { id: "live-run", runtimeMode: "legacy", status: "running", invocationSource: "on_demand",
      startedAt: "2026-12-15T10:07:00.000Z", createdAt: "2026-12-15T10:07:00.000Z",
      agentId: agent.id, agentName: agent.name, adapterType: agent.adapterType, currentStatusMessage: "Using WebSearch" };
    transcriptState.hydratedRunIds = new Set([live.id]);
    const onAdd = vi.fn();
    render(<ToastProvider>{thread("chat-a", savedThree("chat-a"), {
      currentAssigneeValue: "agent:agent-1", agentMap: new Map([[agent.id, agent]]), onAdd,
      activeRun: live, liveRuns: [live], linkedRuns: [{ ...live, runId: live.id }], issueStatus: "in_progress",
    })}</ToastProvider>);
    await settle();
    const tail = container.querySelector('[data-testid="task-chat-live-transcript"]');
    expect(tail?.textContent).toContain("Waiting for the preceding turn");
    expect(tail?.textContent).not.toMatch(/Working|Using WebSearch/);
    expect(container.querySelector('[aria-label="Session goal"]')?.textContent).toContain("paused");
    const progress = container.querySelector('[data-testid="native-chat-progress"]');
    expect(progress?.textContent).toContain("Previous turn");
    expect(progress?.querySelector("time")?.dateTime).toBe("2026-12-15T10:07:30Z");
    expect(progress?.querySelector("strong")?.textContent).toBe("Preview");
    expect(progress?.querySelector("a")?.href).toBe("https://example.org/demo");
    expect(progress?.querySelectorAll("a")).toHaveLength(1);
    expect(progress?.textContent).toContain("Archive");
    expect(progress?.textContent).not.toMatch(/sandbox:|private|\]\(/);
    text = "  ";
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(container.querySelector('[data-testid="native-chat-progress"]')).toBeNull();
    expect(container.textContent?.match(/Waiting for the preceding turn/g)).toHaveLength(1);
    expect(tail?.textContent).not.toMatch(/Working|Using WebSearch/);
    queued = false;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(container.querySelector('[data-testid="native-chat-progress"]')).toBeNull();
    expect(tail?.textContent).toContain("Working");
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("shows Goal updates directly between runs, replaces the snapshot and clears it on switch", async () => {
    const model = "controller-host/codex/gpt-6-astra";
    const agent = { id: "agent-1", name: "Assistant", adapterType: "ccpocket_bridge",
      adapterConfig: { model, role: "main", hostId: "controller-host", provider: "codex" } };
    const get = vi.mocked(api.get);
    const other = get.getMockImplementation()!;
    let notes = ["**Checking batch one** [file](sandbox:/tmp/demo.zip)", "Tracking batch two"];
    get.mockImplementation((path: string) => path.startsWith("/issues/chat-a/chat-commands")
      ? Promise.resolve({ model, provider: "codex", attached: true, goalKnown: true, nativePlan: true,
        goal: { objective: "Check the batch", status: "active" }, progress: null,
        goalReports: notes.map(text => ({ text, at: "2026-12-27T08:02:00Z" })) })
      : other(path));
    const onAdd = vi.fn();
    const props = { currentAssigneeValue: "agent:agent-1", agentMap: new Map([[agent.id, agent]]), onAdd };
    const open = (id: string) => render(<ToastProvider>{thread(id, savedThree(id), props)}</ToastProvider>);
    open("chat-a");
    await settle();
    const progress = () => container.querySelector('[data-testid="native-chat-progress"]');
    expect(progress()?.querySelector("strong")?.textContent).toBe("Checking batch one");
    expect(progress()?.querySelectorAll("time")).toHaveLength(2);
    expect(progress()?.textContent).not.toContain("sandbox:");
    expect(progress()?.closest('[data-testid="task-chat-composer-dock"]')).toBeNull();
    expect(container.querySelector('[aria-label="Pending delivery"]')).toBeNull();
    notes = ["Tracking batch two", "Review complete"];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(container.textContent).not.toContain("Checking batch one");
    expect(container.textContent?.split("Tracking batch two")).toHaveLength(2);
    expect(progress()?.textContent).toContain("Review complete");
    open("chat-b");
    await settle();
    expect(progress()).toBeNull();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("live output: a running run whose transcript has not hydrated keeps the wait; hydrated live text shows once and survives late cards", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const linked = { id: "live-run", runId: "live-run", invocationSource: "issue" as const, triggerDetail: null, finishedAt: null, runtimeMode: "legacy" as const, status: "running", agentId: "agent-1", agentName: "Assistant",
      adapterType: "ccpocket_bridge", createdAt: "2026-12-15T10:07:00.000Z", startedAt: "2026-12-15T10:07:00.000Z" };
    const live = { id: "live-run", runtimeMode: "legacy" as const, status: "running" as const, invocationSource: "on_demand" as const,
      triggerDetail: null, startedAt: "2026-12-15T10:07:00.000Z", finishedAt: null, createdAt: "2026-12-15T10:07:00.000Z",
      agentId: "agent-1", agentName: "Assistant", adapterType: "ccpocket_bridge" };
    const interruption = { state: "working" as const, responsibility: "system" as const, canRetry: false, nextRetryAt: null,
      userAction: null, intentId: null, sourceRunIds: ["live-run"], observedRunId: "live-run" };
    const liveProps = { linkedRuns: [linked], activeRun: live, liveRuns: [live], issueStatus: "in_progress", interruption };
    try {
      transcriptState.hydratedRunIds = new Set();
      render(thread("chat-a", savedThree("chat-a"), liveProps));
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      // Missing live output is not treated as "no output": the list is still held back.
      expect(readable()).toBe(false);
    } finally { vi.useRealTimers(); }
    transcriptState.hydratedRunIds = new Set(["live-run"]);
    transcriptState.transcriptByRun.set("live-run", [{ kind: "assistant", ts: "2026-12-15T10:07:30.000Z", text: "Live streaming words", channel: "progress" }]);
    render(thread("chat-a", savedThree("chat-a"), liveProps));
    await settle();
    expect(readable()).toBe(true);
    expect(pendingCalls("receipts", "chat-a")).toHaveLength(1); // still unreturned
    expect(container.textContent?.split("Live streaming words").length).toBe(2); // exactly once
    await respond("receipts", "chat-a", { items: [receipt("r-live", "2026-12-15T10:03:00.000Z")], nextCursor: null });
    await respond("handoffs", "chat-a", { items: [handoff("h-live", "2026-12-15T10:05:10.000Z")], nextCursor: null });
    await settle(false);
    expect(container.textContent?.split("Live streaming words").length).toBe(2);
    expect(anchors().filter((id) => id === "decision-receipt:r-live")).toHaveLength(1);
    expect(anchors().filter((id) => id === "h-live")).toHaveLength(1);
  });

  it("missing answer: a settled native run with no saved answer keeps waiting for its output, then shows it once hydrated", async () => {
    const run = { id: "done-run", runId: "done-run", runtimeMode: "native" as const, status: "succeeded", invocationSource: "issue" as const,
      triggerDetail: null, agentId: "agent-1", agentName: "Runner", adapterType: "paperclip_runner",
      createdAt: "2026-12-15T10:07:00.000Z", startedAt: "2026-12-15T10:07:00.000Z", finishedAt: "2026-12-15T10:07:40.000Z" };
    const props = { linkedRuns: [run], issueStatus: "in_progress" };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      render(thread("chat-a", savedThree("chat-a"), props));
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(readable()).toBe(false);
    } finally { vi.useRealTimers(); }
    nativeState.transcriptByRun.set("done-run", [{ kind: "assistant", ts: "2026-12-15T10:07:30.000Z", text: "Recovered final answer", channel: "final" }]);
    nativeState.hydratedRunIds = new Set(["done-run"]);
    nativeState.terminalHydratedRunIds = new Set(["done-run"]);
    render(thread("chat-a", savedThree("chat-a"), props));
    await settle();
    expect(readable()).toBe(true);
    expect(pendingCalls("receipts", "chat-a")).toHaveLength(1); // the supplementary reads are still unreturned
    expect(container.textContent?.split("Recovered final answer").length).toBe(2);
  });

  it("new plan, old confirmation: the outdated confirmation is not clickable while the plan is loading, after it arrives, or when the reads return", async () => {
    const stale = oldPlanConfirmation();
    planState.isLoading = true;
    render(thread("chat-a", savedThree("chat-a"), { interactions: [stale], currentUserId: "user-1" }));
    await settle(false);
    // Plan unknown: the list is inert/hidden, so nothing in it can be clicked.
    expect(readable()).toBe(false);
    expect(clickable("Accept").length + clickable("Approve").length + clickable("Confirm").length).toBe(0);
    expect(takeover()).toBeNull(); // no composer takeover either: nothing in the DOM can confirm the outdated Plan
    expect(container.textContent).not.toContain("Approve this Plan?");
    planState.isLoading = false;
    planState.data = planDoc(4); // newer revision than the card's revision-3
    render(thread("chat-a", savedThree("chat-a"), { interactions: [stale], currentUserId: "user-1" }));
    await settle();
    expect(readable()).toBe(true);
    expect(takeover()).toBeNull();
    expect(container.querySelector("#interaction-plan-review")).toBeNull();
    expect(container.textContent).not.toContain("Approve this Plan?");
    await resolveAll("chat-a");
    await settle(false);
    expect(takeover()).toBeNull();
    expect(container.textContent).not.toContain("Approve this Plan?");
  });

  it("valid question: stays operable with the supplementary reads unreturned, and submits its answer", async () => {
    const onSubmitInteractionAnswers = vi.fn();
    const question = validQuestion();
    planState.data = planDoc(4);
    render(thread("chat-a", savedThree("chat-a"), { interactions: [question], currentUserId: "user-1", onSubmitInteractionAnswers }));
    await settle();
    expect(readable()).toBe(true);
    expect(pendingCalls("questions", "chat-a")).toHaveLength(1);
    expect(takeover()?.textContent).toContain("Which color?");
    await act(async () => clickable("Yes")[0]!.click());
    await act(async () => clickable("Submit answers")[0]!.click());
    expect(onSubmitInteractionAnswers).toHaveBeenCalledWith(question, [{ questionId: "q-valid-question", optionIds: ["yes"] }]);
  });
});
