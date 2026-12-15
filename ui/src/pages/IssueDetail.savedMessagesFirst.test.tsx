// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, Issue } from "@paperclipai/shared";
import { BreadcrumbBar } from "../components/BreadcrumbBar";
import { BreadcrumbProvider } from "../context/BreadcrumbContext";
import { PanelProvider } from "../context/PanelContext";
import { ThemeProvider } from "../context/ThemeContext";
import { ToastProvider } from "../context/ToastContext";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DialogProvider } from "../context/DialogContext";
import { PropertiesPanel } from "../components/PropertiesPanel";
import { LocalVoiceCallProvider } from "../components/voice/LocalVoiceCallProvider";
import { TaskDetailSurface } from "./IssueDetail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPANY_ID = "company-1";
const AGENT: Agent = {
  id: "agent-cos",
  companyId: COMPANY_ID,
  name: "Chief of Staff",
  urlKey: "chief-of-staff",
  role: "ceo",
  title: "Chief of Staff",
  icon: null,
  status: "idle",
  reportsTo: null,
  capabilities: null,
  adapterType: "claude_local",
  adapterConfig: {},
  runtimeConfig: {},
  budgetMonthlyCents: 0,
  spentMonthlyCents: 0,
  pauseReason: null,
  pausedAt: null,
  permissions: { canCreateAgents: false },
  lastHeartbeatAt: null,
  metadata: null,
  createdAt: new Date("2026-08-01T10:00:00Z"),
  updatedAt: new Date("2026-08-01T10:00:00Z"),
};

const BASE_ISSUE: Issue = {
  id: "11111111-1111-4111-8111-111111111111",
  companyId: COMPANY_ID,
  projectId: null,
  projectWorkspaceId: null,
  goalId: null,
  parentId: null,
  title: "Streamlined mobile task detail test",
  description: "Verify mobile Properties sheet and More task actions menu.",
  status: "in_progress",
  priority: "medium",
  reviewPolicy: null,
  assigneeAgentId: AGENT.id,
  assigneeUserId: null,
  responsibleUserId: null,
  checkoutRunId: null,
  executionRunId: null,
  executionAgentNameKey: null,
  executionLockedAt: null,
  createdByAgentId: null,
  createdByUserId: "user-1",
  issueNumber: 6794,
  identifier: "PAP-6794",
  originKind: "manual",
  originId: null,
  originRunId: null,
  requestDepth: 0,
  billingCode: null,
  assigneeAdapterOverrides: null,
  executionPolicy: null,
  executionState: null,
  executionWorkspaceId: null,
  executionWorkspacePreference: null,
  executionWorkspaceSettings: null,
  startedAt: null,
  completedAt: null,
  cancelledAt: null,
  hiddenAt: null,
  project: null,
  goal: null,
  currentExecutionWorkspace: null,
  workProducts: [],
  mentionedProjects: [],
  myLastTouchAt: null,
  lastExternalCommentAt: null,
  lastActivityAt: null,
  isUnreadForMe: false,
  workMode: "standard",
  createdAt: new Date("2026-08-01T10:00:00Z"),
  updatedAt: new Date("2026-08-01T10:00:00Z"),
};

const CHAT_ISSUE: Issue = {
  ...BASE_ISSUE,
  id: "22222222-2222-4222-8222-222222222222",
  identifier: "PAP-9001",
  title: "Chat with Chief of Staff",
  conversationAgentId: AGENT.id,
};

const testState = vi.hoisted(() => ({
  issue: null as Issue | null,
  coordinator: false,
  recentComments: [] as unknown[],
  /** Endpoint kinds whose responses wait for `release()`; `fail` kinds answer 500. */
  held: new Set<string>(),
  fail: new Set<string>(),
  waiters: new Map<string, (() => void)[]>(),
  hits: [] as string[],
  runSummaries: [] as unknown[],
}));

vi.mock("../context/SidebarContext", () => ({
  useSidebar: () => ({
    isMobile: false,
    sidebarOpen: false,
    setSidebarOpen: vi.fn(),
    toggleSidebar: vi.fn(),
  }),
}));

vi.mock("../context/CompanyContext", () => ({
  useCompany: () => ({
    selectedCompanyId: COMPANY_ID,
    selectedCompany: { id: COMPANY_ID, name: "Paperclip", issuePrefix: "PAP" },
    companies: [{ id: COMPANY_ID, name: "Paperclip", issuePrefix: "PAP" }],
    setSelectedCompanyId: vi.fn(),
  }),
  useOptionalCompany: () => ({
    selectedCompanyId: COMPANY_ID,
    selectedCompany: { id: COMPANY_ID, name: "Paperclip", issuePrefix: "PAP" },
    companies: [{ id: COMPANY_ID, name: "Paperclip", issuePrefix: "PAP" }],
  }),
}));

vi.mock("../context/LiveUpdatesProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../context/LiveUpdatesProvider")>();
  return {
    ...actual,
    useTaskRunLiveUpdates: () => ({
      subscribe: () => () => undefined,
    }),
    useTranscriptLiveStream: () => ({
      events: [],
      connected: false,
    }),
  };
});

vi.mock("../context/DesignSandboxContext", () => ({
  useDesignSandbox: () => false,
}));

vi.mock("../hooks/useStreamlinedUiEnabled", () => ({
  useStreamlinedUiEnabled: () => ({ enabled: true, loaded: true }),
}));

vi.mock("../hooks/useClassicTaskInterfaceEnabled", () => ({
  useClassicTaskInterfaceEnabled: () => ({ enabled: false, loaded: true }),
}));

vi.mock("@/hooks/useCoordinatorWorkspaceEnabled", () => ({
  useCoordinatorWorkspaceEnabled: () => ({ enabled: testState.coordinator, loaded: true, userId: "user-1" }),
}));

const NO_SLOTS = vi.hoisted(() => ({ slots: [] as unknown[], launchers: [] as unknown[] }));

vi.mock("@/plugins/slots", () => ({
  usePluginSlots: () => NO_SLOTS,
  PluginSlotOutlet: () => null,
  PluginSlotMount: () => null,
}));

vi.mock("@/plugins/launchers", () => ({
  usePluginLaunchers: () => NO_SLOTS,
  PluginLauncherOutlet: () => null,
}));

vi.mock("../components/task-side-panel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/task-side-panel")>();
  return {
    ...actual,
    TaskSidePanel: (props: Parameters<typeof actual.TaskSidePanel>[0]) => testState.coordinator
      ? <actual.TaskSidePanel {...props} />
      : <div data-testid="task-side-panel-sentinel"><span>Side panel for {props.issue.identifier}</span></div>,
  };
});

vi.mock("@/lib/router", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    Link: ({ to, children, ...props }: { to: string; children: ReactNode } & React.ComponentProps<"a">) => (
      <a href={to} {...props}>{children}</a>
    ),
  };
});

function installMockFetch() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const pathname = new URL(rawUrl, "http://localhost").pathname;
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    if (pathname === "/api/auth/get-session") {
      return json({ session: { userId: "user-1" }, user: { id: "user-1", name: "Riley Board" } });
    }
    if (pathname === "/api/instance/settings/experimental") {
      return json({ enableStreamlinedUi: true, enableAgentChat: true });
    }
    if (pathname === "/api/workspace-preferences/me") {
      return json({ userId: "user-1", coordinatorWorkspaceEnabled: false, updatedAt: null });
    }
    if (pathname === "/api/cli-auth/me") {
      return json({ source: "local_implicit", isInstanceAdmin: true, companyIds: [COMPANY_ID], memberships: [] });
    }
    if (pathname === `/api/companies/${COMPANY_ID}/agents`) {
      return json([AGENT]);
    }
    if (pathname === `/api/companies/${COMPANY_ID}/access/user-directory`) {
      return json({ users: [{ principalId: "user-1", status: "active", user: { name: "Riley Board" } }] });
    }
    const kind = pathname.endsWith("/pending-questions") ? "questions"
      : pathname.endsWith("/decision-receipts") ? "receipts"
        : pathname.endsWith("/chat-handoffs") ? "handoffs"
          : /\/issues\/[^/]+\/runs$/.test(pathname) && new URL(rawUrl, "http://localhost").searchParams.has("runIds") ? "runs"
            : null;
    if (kind) {
      testState.hits.push(kind);
      if (testState.held.has(kind)) await new Promise<void>((resolve) => testState.waiters.set(kind, [...(testState.waiters.get(kind) ?? []), resolve]));
      if (testState.fail.has(kind)) return new Response(JSON.stringify({ error: "down" }), { status: 500, headers: { "Content-Type": "application/json" } });
      if (kind === "questions") return json([]);
      if (kind === "runs") return json(testState.runSummaries);
      return json({ items: [], nextCursor: null });
    }
    if (/^\/api\/issues\/[^/]+$/.test(pathname)) {
      return json(testState.issue ?? BASE_ISSUE);
    }
    if (pathname === `/api/issues/${BASE_ISSUE.id}/inbox-archive`) {
      return json({ id: BASE_ISSUE.id, archivedAt: "2026-08-01T11:00:00Z" });
    }
    if (/^\/api\/issues\/[^/]+\/recent-comments$/.test(pathname)) {
      return json({ comments: testState.recentComments, hasMore: false, latestCommentId: null });
    }
    if (/^\/api\/issues\/[^/]+\/queued-comments$/.test(pathname)) {
      return json({ queues: [], items: [], revision: "rev-1" });
    }
    if (/^\/api\/issues\/[^/]+\/tree-control\/state$/.test(pathname)) {
      return json({ activePauseHold: null });
    }
    if (/^\/api\/issues\/[^/]+\/documents\/plan$/.test(pathname)) {
      return new Response(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (/^\/api\/issues\/[^/]+\/progress$/.test(pathname)) {
      return json({ issueId: decodeURIComponent(pathname.split("/")[3]!), exists: false, revisionId: null, title: null, updatedAt: null, invalidLines: 0, tracks: [] });
    }
    if (/^\/api\/issues\/[^/]+\/(active-run|runner-goal)$/.test(pathname)) {
      return json(null);
    }
    if (/^\/api\/companies\/[^/]+\/email\/tasks\/[^/]+$/.test(pathname)) {
      return json(null);
    }
    return json([]);
  }) as typeof fetch;

  return () => {
    globalThis.fetch = originalFetch;
  };
}


const RUN_ID = "33333333-3333-4333-8333-333333333333";
const savedComment = (id: string, body: string, minute: number, extra: Record<string, unknown> = {}) => ({
  id, companyId: COMPANY_ID, issueId: CHAT_ISSUE.id, authorType: "agent", authorAgentId: AGENT.id, authorUserId: null,
  body, presentation: null, metadata: null, createdAt: `2026-12-15T10:0${minute}:00.000Z`, updatedAt: `2026-12-15T10:0${minute}:00.000Z`, ...extra,
});
const runSummary = () => ({
  runId: RUN_ID, status: "succeeded", agentId: AGENT.id, adapterType: "claude_local", startedAt: "2026-12-15T10:00:01.000Z",
  finishedAt: "2026-12-15T10:00:30.000Z", createdAt: "2026-12-15T10:00:00.000Z", invocationSource: "issue", usageJson: null, resultJson: null,
});
const release = async (kind: string) => {
  const waiting = testState.waiters.get(kind) ?? [];
  testState.waiters.delete(kind);
  testState.held.delete(kind);
  await act(async () => { waiting.forEach((resolve) => resolve()); await Promise.resolve(); });
};

describe("HOM-1534 saved Chat messages open before the four supplementary reads", () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;
  let restoreFetch: () => void;

  beforeEach(() => {
    testState.issue = CHAT_ISSUE;
    testState.coordinator = true;
    testState.held.clear();
    testState.fail.clear();
    testState.waiters.clear();
    testState.hits.length = 0;
    testState.runSummaries = [runSummary()];
    testState.recentComments = [
      savedComment("c1", "First saved reply", 1, { createdByRunId: RUN_ID }),
      savedComment("c2", "Second saved reply", 3),
    ];
    localStorage.clear();
    restoreFetch = installMockFetch();
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class ResizeObserver { observe() {} unobserve() {} disconnect() {} };
    }
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, writable: true, value: vi.fn() });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true, value: vi.fn() });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(async () => {
    // Free any held request so no promise outlives the test.
    for (const waiting of testState.waiters.values()) waiting.forEach((resolve) => resolve());
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    restoreFetch();
  });

  async function flush(rounds = 8) {
    for (let i = 0; i < rounds; i++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
  }

  async function renderChat() {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <LocalVoiceCallProvider companyId={COMPANY_ID} userId="user-1">
            <ThemeProvider><ToastProvider><DialogProvider><PanelProvider><BreadcrumbProvider>
              <MemoryRouter initialEntries={["/PAP/chats/chief-of-staff"]}>
                <TooltipProvider>
                  <TaskDetailSurface conversation={{ agent: AGENT, issue: CHAT_ISSUE, ensureIssue: async () => CHAT_ISSUE }} />
                </TooltipProvider>
              </MemoryRouter>
            </BreadcrumbProvider></PanelProvider></DialogProvider></ToastProvider></ThemeProvider>
          </LocalVoiceCallProvider>
        </QueryClientProvider>,
      );
    });
    await flush();
  }

  const content = () => container.querySelector('[data-testid="task-chat-history-content"]');
  const readable = () => Boolean(content()) && !content()!.closest("[inert]") && container.querySelector('[data-testid="task-chat-history-loading"]') === null;
  const occurrences = (text: string) => (container.textContent ?? "").split(text).length - 1;

  it("control: with nothing held the saved messages are readable", async () => {
    await renderChat();
    expect(readable()).toBe(true);
    expect(occurrences("First saved reply")).toBe(1);
  });

  it.each(["runs", "questions", "receipts", "handoffs"])("shows the saved messages while the %s read is delayed and merges once on arrival", async (kind) => {
    testState.held.add(kind);
    await renderChat();
    expect(testState.hits).toContain(kind);
    expect(readable()).toBe(true);
    expect(occurrences("First saved reply")).toBe(1);
    expect(occurrences("Second saved reply")).toBe(1);
    await release(kind);
    await flush();
    expect(readable()).toBe(true);
    expect(occurrences("First saved reply")).toBe(1);
    expect(occurrences("Second saved reply")).toBe(1);
  });

  it("keeps the delayed comment-run summary read on its original query and keeps the messages when it fails", async () => {
    testState.fail.add("runs");
    await renderChat();
    expect(testState.hits).toContain("runs");
    expect(occurrences("First saved reply")).toBe(1);
    expect(occurrences("Second saved reply")).toBe(1);
  });

  it("keeps waiting when the Chat has no readable saved message", async () => {
    testState.recentComments = [];
    testState.held.add("questions");
    await renderChat();
    expect(readable()).toBe(false);
    await release("questions");
    await flush();
    expect(readable()).toBe(true);
  });
});
