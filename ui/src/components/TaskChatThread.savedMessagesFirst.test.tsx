// @vitest-environment jsdom
// HOM-1534: a saved Chat that already has confirmed readable messages opens on them.
// The three coordination reads (pending questions, decision receipts, task handoffs)
// keep their queries and merge in when they return; they never hide the saved messages.

import type { ReactElement } from "react";
import { act, forwardRef, useImperativeHandle, type ForwardedRef } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "@/api/client";
import { ApiError } from "@/api/api-error";
import { ThemeProvider } from "@/context/ThemeContext";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TaskChatThread } from "./TaskChatThread";

vi.mock("@/hooks/useCoordinatorWorkspaceEnabled", () => ({
  useCoordinatorWorkspaceEnabled: () => ({ enabled: true, userId: "user-1", loaded: true }),
}));
vi.mock("@/components/transcript/useLiveRunTranscripts", () => ({
  useLiveRunTranscripts: () => ({
    transcriptByRun: new Map(), isInitialHydrating: false, hydratedRunIds: undefined, truncatedRunIds: new Set<string>(),
  }),
}));
vi.mock("@/components/transcript/useNativeRunTranscripts", () => ({
  useNativeRunTranscripts: () => ({
    transcriptByRun: new Map(), errorsByRun: new Map(), hydratedRunIds: undefined, terminalHydratedRunIds: new Set<string>(),
  }),
}));
vi.mock("@/context/SidebarContext", () => ({ useSidebar: () => ({ isMobile: false }) }));
const planState = vi.hoisted(() => ({ isLoading: false }));
vi.mock("@/hooks/useIssuePlanDocument", () => ({
  useIssuePlanDocument: () => ({ data: null, isLoading: planState.isLoading, isError: false, refetch: () => {} }),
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
