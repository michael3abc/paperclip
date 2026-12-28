// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Issue, IssueDocument, TaskBrowserStatus } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  taskPanelAgentTasksTab,
  taskPanelArtifactsTab,
  taskPanelDocumentTab,
  taskPanelPropertiesTab,
  taskPanelTodoTab,
  taskPanelTaskBrowserTab,
  taskPanelPluginTab,
  readTaskSidePanelState,
  writeTaskSidePanelState,
} from "@/lib/task-side-panel-state";
import type { TaskPluginPanel } from "@/hooks/useTaskPluginPanels";
import { closeHostTerminal, getHostTerminals, retainHostTerminalsOf } from "@/lib/host-terminal-store";
import { TaskSidePanel } from "./TaskSidePanel";
import { taskBrowserApi } from "@/api/task-browser";
import { resetTaskBrowserArrivalsForTest } from "@/lib/task-browser-arrivals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

(globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;

vi.mock("@/plugins/slots", () => ({
  PluginSlotMount: ({ context }: { context: { entityId: string } }) => <div data-plugin-viewer>Plugin viewer {context.entityId}</div>,
}));
const pluginPanel = { entityId: "33333333-3333-4333-8333-333333333333", runId: "run-1", autoOpen: true, slot: { pluginKey: "example.live-view", id: "screen", displayName: "Live view" } } as TaskPluginPanel;
const browserFixture = vi.hoisted(() => ({ data: [] as import("@paperclipai/shared").TaskBrowser[], viewer: vi.fn(async () => ({ url: "https://live.browser-use.com/test-viewer" })), control: vi.fn(async () => ({})) }));
vi.mock("@/hooks/useTaskBrowsers", () => ({ useTaskBrowsers: () => ({ data: browserFixture.data, isError: false }) }));
vi.mock("@/api/browser-use", () => ({ browserUseApi: { viewer: browserFixture.viewer, control: browserFixture.control, presence: vi.fn(async () => ({ accepted: true })) } }));
const fixture = vi.hoisted(() => ({
  documents: [] as IssueDocument[] | undefined,
  plan: null as IssueDocument | null | undefined,
}));

const routeFixture = vi.hoisted(() => ({
  location: {
    pathname: "/issues/PAP-1",
    search: "",
    hash: "",
    state: null as unknown,
  },
  navigate: vi.fn(),
}));

vi.mock("@/hooks/useIssueDocuments", () => ({
  useIssueDocuments: () => ({ data: fixture.documents }),
}));

vi.mock("@/hooks/useIssuePlanDocument", () => ({
  useIssuePlanDocument: () => ({ data: fixture.plan }),
}));

vi.mock("@/lib/router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useLocation: () => routeFixture.location,
  useNavigate: () => routeFixture.navigate,
}));

vi.mock("@/components/IssueProperties", () => ({
  IssueProperties: () => <div>Properties content</div>,
}));

const artifactsTabRender = vi.hoisted(() => vi.fn());
const generalDocumentsRender = vi.hoisted(() => vi.fn());
vi.mock("@/components/issue-properties/IssuePropertiesArtifactsTab", () => ({
  IssuePropertiesArtifactsTab: (props: unknown) => {
    artifactsTabRender(props);
    return <div>Artifacts content</div>;
  },
  TaskGeneralDocuments: (props: unknown) => {
    generalDocumentsRender(props);
    return <div data-testid="conversation-document-editor">Conversation documents</div>;
  },
}));

vi.mock("@/components/issue-properties/IssuePropertiesPlansTab", () => ({
  IssuePropertiesPlansTab: () => <div>Plan content</div>,
}));

vi.mock("@/components/task-detail/TaskDetailRelationsPanel", () => ({
  TaskDetailSubtasksPanel: ({ items }: { items: Issue[] }) => (
    <div>{`Subtasks content: ${items.length}`}</div>
  ),
}));

const agentChat = vi.hoisted(() => ({ enabled: true }));
const coordinator = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/useCoordinatorWorkspaceEnabled", () => ({
  useCoordinatorWorkspaceEnabled: () => ({ enabled: coordinator.enabled, loaded: true }),
}));
vi.mock("@/hooks/useAgentChatEnabled", () => ({
  useAgentChatEnabled: () => ({ enabled: agentChat.enabled, loaded: true }),
}));

vi.mock("@/components/chat/AgentWorkPanels", () => ({
  AgentTasksPanel: ({ agentId, excludeIssueId }: { agentId: string; excludeIssueId?: string }) => (
    <div>{`Agent tasks ${agentId} excluding ${excludeIssueId}`}</div>
  ),
  AgentArtifactsPanel: ({ agentId }: { agentId: string }) => <div>{`Agent artifacts ${agentId}`}</div>,
}));

vi.mock("./ConversationTasksTodoPanel", () => ({
  ConversationTasksTodoPanel: ({ issue }: { issue: { id: string } }) => <div>Merged tasks {issue.id}</div>,
}));

vi.mock("@/components/WorkspaceFileBrowser", () => ({
  WorkspaceFileBrowser: () => <div>Files browser</div>,
}));

vi.mock("./TaskAttachmentPanel", () => ({ TaskAttachmentPanel: ({ attachmentId }: { attachmentId: string }) => <div>Text file {attachmentId}</div> }));
vi.mock("../task-progress/TaskProgressPanel", () => ({ TaskProgressPanel: ({ issueRef }: { issueRef: string }) => <div>Progress content {issueRef}</div> }));

// Linux task browser tab (HOM-1101): status and the noVNC loader are fixtures.
const taskBrowserFixture = vi.hoisted(() => ({
  status: { configured: true, session: null } as {
    configured: boolean; session: null | Record<string, unknown>; personalProfile?: TaskBrowserStatus["personalProfile"];
  },
  sockets: [] as { disconnect: ReturnType<typeof vi.fn> }[],
}));
vi.mock("@/api/task-browser", () => ({
  taskBrowserApi: {
    status: vi.fn(async () => structuredClone(taskBrowserFixture.status)),
    open: vi.fn(),
    ticket: vi.fn(async () => ({ ticket: "one-use", wsPath: "/api/issues/task-1/browser-session/vnc?ticket=one-use", expiresAt: "later" })),
    take: vi.fn(async () => ({ ok: true, lease: "lease-1" })), release: vi.fn(async () => {}),
  },
}));
vi.mock("@/lib/task-browser-rfb", () => ({ loadBrowserRfb: async () => class extends EventTarget {
  viewOnly = false; scaleViewport = false; resizeSession = true; disconnect = vi.fn();
  constructor() { super(); taskBrowserFixture.sockets.push(this); }
} }));
vi.mock("@/lib/page-visibility", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/page-visibility")>()),
  usePageVisibility: () => ({ visible: true, focused: true }),
}));
function browserSession(overrides: Record<string, unknown> = {}) {
  return { id: "session-1", state: "ready", control: { mode: "agent", isMe: false, since: "now" }, takeoverRequest: null, createdAt: "now", pageTitle: "登入頁", ...overrides };
}

const terminalFixture = vi.hoisted(() => ({
  allowed: false,
  list: vi.fn(async () => [{ id: "local", label: "Local" }, { id: "remote", label: "Remote" }]),
  create: vi.fn(async () => ({ id: "session", token: "token", expiresAt: "later", wsPath: "/ws" })),
  connections: [] as { attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }[],
}));
vi.mock("@/hooks/useHostTerminalAccess", () => ({ useHostTerminalAccess: () => ({ allowed: terminalFixture.allowed, userId: "owner" }) }));
vi.mock("@/api/host-terminals", () => ({ hostTerminalsApi: terminalFixture }));
vi.mock("@/lib/host-terminal-connection", () => ({ HostTerminalConnection: class {
  attach = vi.fn(); detach = vi.fn(); dispose = vi.fn(); input = vi.fn(); focus = vi.fn();
  constructor(_session: unknown, onStatus: (status: { phase: string; message: string }) => void) {
    terminalFixture.connections.push(this);
    queueMicrotask(() => onStatus({ phase: "ready", message: "已連線" }));
  }
} }));

vi.mock("./TaskDocumentPanel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./TaskDocumentPanel")>()),
  TaskDocumentPanel: ({ documentKey, issueId, revisionId, documentIssueId, currentIssueId, initialDocument }: { documentKey: string; issueId: string; revisionId?: string; documentIssueId?: string; currentIssueId?: string; initialDocument?: IssueDocument }) => <div data-document-owner={issueId} data-gallery-owner={documentIssueId} data-current-task={currentIssueId} data-revision-id={revisionId} data-initial-document={initialDocument?.id}>{`Document ${documentKey}`}</div>,
}));

vi.mock("./TaskWorkspaceFilePanel", () => ({
  TaskWorkspaceFilePanel: () => <div>Workspace file</div>,
}));

function issue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "task-1",
    companyId: "company-1",
    title: "Portable tabs",
    workMode: "agent",
    ...overrides,
  } as Issue;
}

function issueDocument(key: string, title: string): IssueDocument {
  return {
    id: `document-${key}`,
    issueId: "task-1",
    key,
    title,
    body: `# ${title}`,
    latestRevisionNumber: 1,
    createdAt: "2026-08-23T12:00:00.000Z",
    updatedAt: "2026-08-23T12:00:00.000Z",
  } as unknown as IssueDocument;
}

describe("TaskSidePanel", () => {
  let root: Root;
  let container: HTMLDivElement;
  let queryClient: QueryClient;

  beforeEach(() => {
    artifactsTabRender.mockClear();
    generalDocumentsRender.mockClear();
    coordinator.enabled = false;
    window.localStorage.clear();
    browserFixture.data = [];
    browserFixture.control.mockClear();
    taskBrowserFixture.status = { configured: true, session: null };
    taskBrowserFixture.sockets = [];
    vi.mocked(taskBrowserApi.status).mockReset().mockImplementation(async () => structuredClone(taskBrowserFixture.status) as TaskBrowserStatus);
    vi.mocked(taskBrowserApi.open).mockReset();
    vi.mocked(taskBrowserApi.ticket).mockClear();
    vi.mocked(taskBrowserApi.take).mockClear();
    vi.mocked(taskBrowserApi.release).mockClear();
    resetTaskBrowserArrivalsForTest();
    fixture.documents = [];
    fixture.plan = null;
    routeFixture.location.search = "";
    routeFixture.location.hash = "";
    window.history.replaceState(null, "", routeFixture.location.pathname);
    routeFixture.navigate.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    Element.prototype.scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 1;
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    container.remove();
    vi.restoreAllMocks();
  });

  async function render(node: ReactNode) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>{node}</TooltipProvider>
        </QueryClientProvider>,
      );
    });
  }

  function panel(props: Partial<Parameters<typeof TaskSidePanel>[0]> = {}) {
    return (
      <TaskSidePanel
        issue={issue()}
        accountScope="user-1"
        onUpdate={() => {}}
        fileTabsEnabled={false}
        inline
        {...props}
      />
    );
  }

  it.each([false, true])("owns document authoring in the resolved chat shell (coordinator: %s)", async coordinatorEnabled => {
    coordinator.enabled = coordinatorEnabled;
    const documentEditor = { imageUploadHandler: vi.fn(async () => "/api/attachments/image/content"), externalReferences: {} };
    await render(panel({ documentEditor }));
    const open = container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]');
    if (open) await act(async () => open.click());
    const artifacts = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).find(item => item.textContent?.includes("Artifacts"));
    expect(artifacts).toBeTruthy();
    await act(async () => artifacts!.click());
    expect(artifactsTabRender).toHaveBeenCalledWith(expect.objectContaining({ documentEditor }));
  });

  it("offers idle plugin views in the launcher without opening them automatically", async () => {
    await render(panel({ pluginPanels: [{ ...pluginPanel, runId: undefined, autoOpen: false }] }));
    expect(container.textContent).not.toContain("Plugin viewer");
    expect(container.querySelector('[data-side-panel-tab-target^="plugin:"]')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'))
      .find(item => item.textContent?.includes("Live view"));
    expect(item).not.toBeUndefined();
    await act(async () => item!.click());
    expect(container.textContent).toContain(`Plugin viewer ${pluginPanel.entityId}`);
  });

  it.each([false, true])("restores a saved manual view after discovery (different assignee=%s)", async differentAssignee => {
    const tab = taskPanelPluginTab(pluginPanel);
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: { tabs: [tab], activeTabId: tab.id },
      launcherOpen: false, userInteracted: true, autoPlanHandled: false, updatedAt: 1,
    });
    await render(panel({ pluginPanels: differentAssignee
      ? [{ ...pluginPanel, entityId: "assigned-agent", runId: undefined, autoOpen: false }] : [], pluginPanelsLoading: true }));
    expect(container.querySelector('[data-side-panel-tab-target^="plugin:"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Plugin viewer");
    await render(panel({ pluginPanels: [{ ...pluginPanel, runId: undefined, autoOpen: false }] }));
    expect(container.textContent).toContain(`Plugin viewer ${pluginPanel.entityId}`);
    await render(panel({ pluginPanels: [] }));
    expect(container.querySelector('[data-side-panel-tab-target^="plugin:"]')).toBeNull();
  });

  it("focuses an already open manual panel when activity starts and keeps it mounted after the run", async () => {
    const manual = { ...pluginPanel, autoOpen: false };
    await render(panel({ pluginPanels: [manual] }));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'))
      .find(item => item.textContent?.includes("Live view"));
    await act(async () => item!.click());
    await act(async () => container.querySelector<HTMLButtonElement>('#side-panel-tab-properties')?.click());
    await render(panel({ pluginPanels: [pluginPanel] }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Live view");
    const viewer = container.querySelector("[data-plugin-viewer]");
    expect(viewer).not.toBeNull();
    await render(panel({ pluginPanels: [{ ...manual, runId: undefined }] }));
    expect(container.querySelector("[data-plugin-viewer]")).toBe(viewer);
  });

  it("adds the active plugin panel, preserves manual dismissal, and removes inactive plugin panels", async () => {
    await render(panel({ pluginPanels: [pluginPanel] }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Live view");
    expect(container.textContent).toContain(`Plugin viewer ${pluginPanel.entityId}`);
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close Live view"]')?.click());
    await render(panel({ pluginPanels: [pluginPanel] }));
    expect(container.querySelector('[data-side-panel-tab-target^="plugin:"]')).toBeNull();
    await render(panel({ pluginPanels: [] }));
    await render(panel({ pluginPanels: [pluginPanel] }));
    expect(container.querySelector('[data-side-panel-tab-target^="plugin:"]')).toBeNull();
    // An already handled panel remains available in the launcher without reopening.
    expect(container.textContent).not.toContain("Plugin viewer");
    await render(panel({ pluginPanels: [] }));
    expect(container.querySelector('[data-side-panel-tab-target^="plugin:"]')).toBeNull();
    expect(container.textContent).not.toContain("Plugin viewer");
  });

  it("restores an automatically removed panel without taking focus after availability recovers", async () => {
    await render(panel({ pluginPanels: [pluginPanel] }));
    await act(async () => container.querySelector<HTMLButtonElement>('#side-panel-tab-properties')?.click());
    await render(panel({ pluginPanels: [] }));
    expect(container.querySelector('[data-side-panel-tab-target^="plugin:"]')).toBeNull();
    await render(panel({ pluginPanels: [pluginPanel] }));
    expect(container.querySelector('[data-side-panel-tab-target^="plugin:"]')).not.toBeNull();
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");
    expect(container.textContent).not.toContain("Plugin viewer");
  });

  it("preserves dismissal and saved selection when the mobile drawer remounts", async () => {
    const openedPluginPanelKeys = new Set<string>();
    const dismissedPluginPanelKeys = new Set<string>();
    await render(panel({ pluginPanels: [pluginPanel], openedPluginPanelKeys, dismissedPluginPanelKeys, mobile: true }));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="Switch tabs"]')?.click());
    const close = document.querySelector<HTMLButtonElement>('button[aria-label="Close Live view"]');
    expect(close).not.toBeNull();
    await act(async () => close!.click());
    const selected = container.querySelector('[id^="side-panel-tab-"]')?.id;
    expect(container.querySelector('button[aria-label^="Switch tabs"]')?.getAttribute("aria-label")).toBe("Switch tabs, 1 open");
    expect(container.textContent).not.toContain("Plugin viewer");
    await render(null);
    await render(panel({ pluginPanels: [pluginPanel], openedPluginPanelKeys, dismissedPluginPanelKeys, mobile: true }));
    expect(container.querySelector('[id^="side-panel-tab-"]')?.id).toBe(selected);
    expect(container.querySelector('button[aria-label^="Switch tabs"]')?.getAttribute("aria-label")).toBe("Switch tabs, 1 open");
    expect(container.textContent).not.toContain("Plugin viewer");
  });

  it("replaces a previous agent's plugin panel when the task's running agent changes", async () => {
    await render(panel({ pluginPanels: [pluginPanel] }));
    const next = { ...pluginPanel, entityId: "44444444-4444-4444-8444-444444444444", runId: "run-2" };
    await render(panel({ pluginPanels: [next] }));
    expect(container.querySelectorAll('[data-side-panel-tab-target^="plugin:"]')).toHaveLength(1);
    expect(container.textContent).toContain(`Plugin viewer ${next.entityId}`);
    expect(container.textContent).not.toContain(`Plugin viewer ${pluginPanel.entityId}`);
  });

  it("keeps the upload slot mounted and inert when switching away from Artifacts", async () => {
    await render(panel({ streamlinedTabs: true, artifactsOpenRequestId: 1 }));
    const slot = container.querySelector<HTMLElement>("[data-artifact-upload-slot]");
    expect(slot).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-artifacts")?.click());
    expect(slot?.getAttribute("aria-hidden")).toBe("false");
    expect(slot?.hasAttribute("inert")).toBe(false);
    expect(slot?.className).not.toContain("invisible");

    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
    expect(container.querySelector("[data-artifact-upload-slot]")).toBe(slot);
    expect(slot?.getAttribute("aria-hidden")).toBe("true");
    expect(slot?.hasAttribute("inert")).toBe(true);
    expect(slot?.className).toContain("invisible");

    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-artifacts")?.click());
    expect(container.querySelector("[data-artifact-upload-slot]")).toBe(slot);
    expect(slot?.hasAttribute("inert")).toBe(false);
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close Artifacts"]')?.click());
    expect(container.querySelector("[data-artifact-upload-slot]")).toBeNull();
  });

  it("opens only the requested Coordinator document despite background plans, subtasks and artifacts", async () => {
    coordinator.enabled = true;
    fixture.plan = issueDocument("plan", "Unrequested plan");
    fixture.documents = [fixture.plan, issueDocument("report", "Reviewed report")];
    routeFixture.location.hash = "#document-report&revision=reviewed-version&interaction=decision-1";
    const onArtifactsOpened = vi.fn();
    await render(panel({
      documentDeepLink: { requestId: 1, documentKey: "report" },
      artifactsOpenRequestId: 1, onArtifactsOpened,
      showSubtasksTab: true, childIssues: [issue({ id: "child-1" })],
    }));
    expect([...container.querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute("data-side-panel-tab-target")))
      .toEqual(["document:report:reviewed-version"]);
    expect(onArtifactsOpened).toHaveBeenCalledWith(1);
  });

  it("opens another task's exact plan without requiring an origin plan or reusing origin document data", async () => {
    coordinator.enabled = true;
    fixture.plan = null;
    fixture.documents = [issueDocument("plan", "Origin task document must not leak")];
    routeFixture.location.hash = "#document-plan&revision=b-v1&interaction=review-on-a&documentIssue=task-b";
    await render(panel({ documentDeepLink: { requestId: 1, documentKey: "plan" }, showDocumentSourceTask: true }));
    expect(container.querySelector('a[href="/issues/task-b"]')?.textContent).toContain("Open source task");
    const document = container.querySelector("[data-document-owner]");
    expect(document?.getAttribute("data-document-owner")).toBe("task-b");
    expect(document?.getAttribute("data-gallery-owner")).toBe("task-b");
    expect(document?.getAttribute("data-current-task")).toBe("task-1");
    expect(document?.getAttribute("data-revision-id")).toBe("b-v1");
    expect(document?.hasAttribute("data-initial-document")).toBe(false);
    expect(container.textContent).not.toContain("Origin task document must not leak");
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target")).toBe("document:task-b:plan:b-v1");
    routeFixture.location.hash = "#document-local";
    await render(panel());
    expect(container.querySelector("[data-gallery-owner]")?.getAttribute("data-gallery-owner")).toBe("task-b");
  });

  it("links to the conversation's backing task when the open document belongs to the chat", async () => {
    fixture.plan = issueDocument("plan", "Conversation plan");
    fixture.documents = [fixture.plan];
    routeFixture.location.hash = "#document-plan";
    await render(panel({ documentDeepLink: { requestId: 1, documentKey: "plan" }, showDocumentSourceTask: true }));
    expect(container.querySelector('a[href="/issues/task-1"]')?.textContent).toContain("Open source task");
  });

  it("preserves explicitly saved Coordinator tabs when a decision link adds its document", async () => {
    coordinator.enabled = true;
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: { tabs: [taskPanelPropertiesTab(), taskPanelArtifactsTab()], activeTabId: "properties" },
      launcherOpen: false, userInteracted: true, autoPlanHandled: false, updatedAt: Date.now(),
    });
    fixture.documents = [issueDocument("report", "Report")];
    await render(panel({ documentDeepLink: { requestId: 1, documentKey: "report" } }));
    expect([...container.querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute("data-side-panel-tab-target")))
      .toEqual(["properties", "artifacts", "document:report"]);
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Report");
  });

  it("opens, deduplicates, switches and closes text attachment tabs", async () => {
    const onAttachmentOpened = vi.fn();
    await render(panel({ openAttachment: { id: "file-1", title: "AGENTS.md", requestId: 1 }, onAttachmentOpened }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("AGENTS.md");
    expect(container.textContent).toContain("Text file file-1");
    expect(onAttachmentOpened).toHaveBeenCalledOnce();
    await render(panel({ openAttachment: { id: "file-2", title: "summary.txt", requestId: 2 } }));
    await render(panel({ openAttachment: { id: "file-1", title: "AGENTS.md", requestId: 3 } }));
    expect(container.querySelectorAll('[data-side-panel-tab-target="attachment:file-1"]')).toHaveLength(1);
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("AGENTS.md");
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close AGENTS.md"]')?.click());
    expect(container.querySelector('[data-side-panel-tab-target="attachment:file-1"]')).toBeNull();
  });

  it("lets an attachment request take focus from a workspace-file route", async () => {
    routeFixture.location.search = "?file=README.md&workspace=project";
    window.history.replaceState(null, "", `${routeFixture.location.pathname}${routeFixture.location.search}`);
    await render(panel({ fileTabsEnabled: true, openAttachment: { id: "file-1", title: "notes.txt", requestId: 1 } }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("notes.txt");
    expect(routeFixture.navigate).toHaveBeenCalledWith(expect.objectContaining({ search: "" }), expect.anything());
  });

  describe("Linux task browser tab (HOM-1101)", () => {
    const tabIds = () => Array.from(container.querySelectorAll('[role="tab"]')).map((tab) => tab.getAttribute("data-side-panel-tab-target"));
    const selected = () => container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target");
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    async function openLauncher() {
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
      return Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'));
    }

    it("does nothing for a viewer who is not an eligible human admin", async () => {
      taskBrowserFixture.status = { configured: true, session: browserSession() };
      await render(panel()); await settle();
      expect(taskBrowserApi.status).not.toHaveBeenCalled();
      expect(tabIds()).not.toContain("task-browser");
      expect((await openLauncher()).some((item) => item.textContent?.includes("瀏覽器"))).toBe(false);
    });

    it("offers no browser tab while eligible but no session is active", async () => {
      await render(panel({ taskBrowserEnabled: true })); await settle();
      expect(taskBrowserApi.status).toHaveBeenCalled();
      expect(tabIds()).not.toContain("task-browser");
      expect((await openLauncher()).some((item) => item.textContent?.includes("瀏覽器"))).toBe(false);
    });

    it.each([null, "agent-1"])("opens only the selected alternate desktop for task/chat %s", async conversationAgentId => {
      const alternate = { name: "shopee-e-tiny11", label: "Shopee-E Tiny11" };
      const primary = { name: "shopee-windows", label: "Shopee-E Windows 桌面" };
      taskBrowserFixture.status = { configured: true, session: null, personalProfile: {
        ...primary, backend: "tiny11", alternate, holder: null,
      } };
      vi.mocked(taskBrowserApi.open).mockImplementation(async () => {
        const status = { configured: true, personalProfile: { ...alternate, backend: "tiny11", holder: null, alternate: primary },
          session: browserSession({ profile: alternate.name, consent: true, backend: "tiny11", label: alternate.label, backendStatus: null }) } as TaskBrowserStatus;
        taskBrowserFixture.status = status;
        return status;
      });
      await render(panel({ issue: issue({ conversationAgentId }), taskBrowserEnabled: true }));
      await settle();
      const items = await openLauncher();
      expect(items.some(item => item.textContent?.includes(primary.label))).toBe(true);
      expect(taskBrowserApi.open).not.toHaveBeenCalled();
      await act(async () => items.find(item => item.textContent?.includes(alternate.label))!.click());
      await settle();
      expect(taskBrowserApi.open).toHaveBeenCalledExactlyOnceWith("task-1", alternate.name);
      expect(selected()).toBe("task-browser");
      expect(container.querySelector("#side-panel-tab-task-browser")?.textContent).toContain(alternate.label);
      expect(tabIds().filter(id => id === "task-browser")).toHaveLength(1);
    });

    it.each([
      { name: "owner-fixture", backend: "linux", label: "Linux Chrome" },
      { name: "tiny11", backend: "tiny11", label: "Tiny11 Chrome" },
    ] as const)("offers $label with no run, opens once and reconnects without another POST", async profile => {
      const personalProfile = { ...profile, holder: null };
      taskBrowserFixture.status = { configured: true, personalProfile, session: null };
      vi.mocked(taskBrowserApi.open).mockImplementation(async () => {
        const status = { configured: true, personalProfile, session: {
          ...browserSession(), profile: profile.name, consent: true, backend: profile.backend,
          label: profile.backend === "tiny11" ? profile.label : null, backendStatus: null,
        } } as TaskBrowserStatus;
        taskBrowserFixture.status = status;
        return status;
      });
      await render(panel({ issue: issue({ conversationAgentId: "agent-1" }), taskBrowserEnabled: true }));
      await settle();
      const choice = (await openLauncher()).find(item => item.textContent?.includes(profile.label));
      expect(choice?.textContent).toContain("可開啟");
      expect(taskBrowserApi.open).not.toHaveBeenCalled();
      await act(async () => choice!.click());
      await settle();
      expect(taskBrowserApi.open).toHaveBeenCalledExactlyOnceWith("task-1");
      expect(selected()).toBe("task-browser");
      expect(container.querySelector("#side-panel-tab-task-browser")?.textContent).toContain(profile.label);
      expect(tabIds().filter(id => id === "task-browser")).toHaveLength(1);
      expect(taskBrowserApi.take).not.toHaveBeenCalled();
      await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="Close ${profile.label}"]`)?.click());
      expect(tabIds()).not.toContain("task-browser");
      const items = await openLauncher();
      expect(items.some(item => item.textContent?.startsWith("瀏覽器"))).toBe(false);
      const reconnect = items.find(item => item.textContent?.includes(profile.label));
      expect(reconnect?.textContent).toContain("執行中・接回");
      await act(async () => reconnect!.click());
      await settle();
      expect(selected()).toBe("task-browser");
      expect(taskBrowserApi.open).toHaveBeenCalledTimes(1);
    });

    it("restores a saved Linux Chrome tab as Tiny11 Chrome without starting the browser", async () => {
      taskBrowserFixture.status = { configured: true,
        personalProfile: { name: "tiny11", backend: "tiny11", label: "Tiny11 Chrome", holder: null }, session: null };
      writeTaskSidePanelState("user-1", "company-1", "task-1", {
        state: { tabs: [taskPanelTaskBrowserTab(true)], activeTabId: "task-browser" },
        launcherOpen: false, userInteracted: true, autoPlanHandled: true, updatedAt: Date.now(),
      });
      await render(panel({ taskBrowserEnabled: true })); await settle();
      expect(selected()).toBe("task-browser");
      expect(container.querySelector("#side-panel-tab-task-browser")?.textContent).toContain("Tiny11 Chrome");
      expect(container.textContent).toContain("開啟 Tiny11 Chrome");
      expect(taskBrowserApi.open).not.toHaveBeenCalled();
    });

    it("views the other holder with its own ticket and offers a link to its Browser tab", async () => {
      const holder = { issueId: "holder-task", identifier: "HOM-2", title: "Other task", state: "ready",
        backend: "tiny11", label: "Tiny11 Chrome", backendStatus: null } as const;
      const personalProfile = { name: "tiny11", backend: holder.backend, label: holder.label, holder };
      taskBrowserFixture.status = { configured: true, personalProfile, session: null };
      vi.mocked(taskBrowserApi.status).mockImplementation(async id => (id === holder.issueId
        ? { configured: true, personalProfile: { ...personalProfile, holder: null },
          session: { ...browserSession(), profile: personalProfile.name, consent: true, backend: holder.backend,
            label: holder.label, backendStatus: holder.backendStatus } }
        : structuredClone(taskBrowserFixture.status)) as TaskBrowserStatus);
      await render(panel({ taskBrowserEnabled: true })); await settle();
      const choice = (await openLauncher()).find(item => item.textContent?.includes("Tiny11 Chrome"));
      expect(choice?.textContent).toContain("正在 HOM-2 使用中");
      await act(async () => choice!.click()); await settle();
      expect(container.querySelector('a[href="/issues/HOM-2#task-browser"]')?.textContent).toContain("HOM-2");
      expect(taskBrowserApi.ticket).toHaveBeenCalledExactlyOnceWith(holder.issueId, expect.stringMatching(/^[0-9a-f]{32}$/));
      expect(taskBrowserApi.open).not.toHaveBeenCalled();
      expect(taskBrowserApi.take).not.toHaveBeenCalled();
    });

    it.each([false, true])("opens the tab once for a new active session without taking selection (conversation: %s)", async (conversation) => {
      taskBrowserFixture.status = { configured: true, session: browserSession({ state: "starting" }) };
      const overrides = conversation ? { issue: issue({ conversationAgentId: "agent-1" }) } : {};
      await render(panel({ taskBrowserEnabled: true, ...overrides })); await settle();
      expect(tabIds()).toContain("task-browser");
      expect(selected()).not.toBe("task-browser");
      expect(container.querySelector("#side-panel-tab-task-browser")?.textContent).toContain("瀏覽器");
      expect(container.querySelector("#side-panel-tab-task-browser")?.textContent).not.toContain("請你接手");
      // The Owner closes it: the same session never reopens it, even after a remount.
      await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-task-browser")?.click());
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="Close 瀏覽器"]')?.click());
      expect(tabIds()).not.toContain("task-browser");
      await render(<div />);
      await render(panel({ taskBrowserEnabled: true, ...overrides })); await settle();
      expect(tabIds()).not.toContain("task-browser");
      // A different session is a new arrival.
      taskBrowserFixture.status = { configured: true, session: browserSession({ id: "session-2" }) };
      await render(<div />);
      await render(panel({ taskBrowserEnabled: true, ...overrides })); await settle();
      expect(tabIds()).toContain("task-browser");
    });

    it("selects the tab, marks it and shows the reason once per takeover request", async () => {
      taskBrowserFixture.status = { configured: true, session: browserSession({ takeoverRequest: { reason: "請登入", at: "t1" } }) };
      await render(panel({ taskBrowserEnabled: true })); await settle();
      expect(selected()).toBe("task-browser");
      expect(container.querySelector("#side-panel-tab-task-browser")?.textContent).toContain("瀏覽器 · 請你接手");
      expect(container.textContent).toContain("Agent 請你接手：請登入");
      expect(taskBrowserFixture.sockets).toHaveLength(1);
      // Switch away: the viewer disconnects, and the same request does not pull selection back.
      await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
      expect(selected()).toBe("properties");
      expect(taskBrowserFixture.sockets[0]!.disconnect).toHaveBeenCalled();
      await render(panel({ taskBrowserEnabled: true })); await settle();
      expect(selected()).toBe("properties");
      expect(container.querySelector("#side-panel-tab-task-browser")?.textContent).toContain("請你接手");
      // Returning mints a fresh ticket and connection.
      await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-task-browser")?.click()); await settle();
      expect(taskBrowserApi.ticket).toHaveBeenCalledTimes(2); expect(taskBrowserFixture.sockets).toHaveLength(2);
      // A later request in the same session switches again.
      await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
      taskBrowserFixture.status = { configured: true, session: browserSession({ takeoverRequest: { reason: "請驗證", at: "t2" } }) };
      await render(<div />);
      await render(panel({ taskBrowserEnabled: true })); await settle();
      expect(selected()).toBe("task-browser");
      expect(container.textContent).toContain("Agent 請你接手：請驗證");
    });

    it("lets the Owner open the tab from + and reports a closed browser without reopening it", async () => {
      taskBrowserFixture.status = { configured: true, session: browserSession() };
      await render(panel({ taskBrowserEnabled: true })); await settle();
      await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-task-browser")?.click());
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="Close 瀏覽器"]')?.click());
      const item = (await openLauncher()).find((entry) => entry.textContent?.includes("瀏覽器"));
      expect(item).toBeTruthy();
      await act(async () => item!.click()); await settle();
      expect(selected()).toBe("task-browser");
      taskBrowserFixture.status = { configured: true, session: null };
      await act(async () => { await queryClient.invalidateQueries({ queryKey: ["task-browser", "task-1"] }); }); await settle();
      expect(container.textContent).toContain("瀏覽器已關閉");
      expect(tabIds()).toContain("task-browser");
    });
  });

  it("keeps a live browser mounted across tab switches and only hides it on close", async () => {
    const id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    browserFixture.data = [{ id, sessionId: id, issueId: "task-1", status: "running", runStatus: "running", progress: null, error: null, costCents: 0, idleDeadline: null, expiresAt: null, createdAt: new Date().toISOString() }];
    await render(panel({ openBrowserId: id }));
    const iframe = container.querySelector("iframe");
    expect(iframe?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(iframe?.getAttribute("src")).toContain("test-viewer");
    await render(panel());
    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
    expect(container.querySelector("iframe")).toBe(iframe);
    expect(iframe?.closest("[hidden]")).toBeTruthy();
    expect(localStorage.getItem("paperclip:task-side-panel:v1:user-1:company-1")).not.toContain("test-viewer");
    await act(async () => container.querySelector<HTMLButtonElement>(`[id="side-panel-tab-browser:${id}"]`)?.click());
    const close = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(b => b.getAttribute("aria-label")?.startsWith("Close Browser"));
    expect(close).toBeTruthy();
    await act(async () => close?.click());
    expect(container.querySelector("iframe")).toBeNull();
    expect(browserFixture.control).not.toHaveBeenCalled();
  });

  it("commits a follow-up browser before acknowledging the open request", async () => {
    const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const next = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const acknowledged = vi.fn(() => {
      expect(container.querySelector('[role="tab"][aria-selected="true"]')?.id).toBe(`side-panel-tab-browser:${next}`);
      expect(localStorage.getItem("paperclip:task-side-panel:v1:user-1:company-1")).toContain(next);
    });
    await render(panel({ openBrowserId: first }));
    await render(panel({ openBrowserId: next, onBrowserOpened: acknowledged }));
    expect(acknowledged).toHaveBeenCalledTimes(1);
    await render(panel());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.id).toBe(`side-panel-tab-browser:${next}`);
  });

  it("opens an agent chat on the agent's tasks, not the conversation's artifacts", async () => {
    await render(panel({ issue: issue({ conversationAgentId: "agent-1" }) }));
    const selected = container.querySelector('[role="tab"][aria-selected="true"]');
    expect(selected?.getAttribute("data-side-panel-tab-target")).toBe("agent-tasks");
    expect(selected?.textContent).toContain("Tasks");
    expect(container.textContent).toContain("Merged tasks task-1");
    expect(container.textContent).not.toContain("Artifacts content");

  });

  it("keeps an Artifacts-only layout the user chose", async () => {
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: { tabs: [taskPanelArtifactsTab()], activeTabId: "artifacts" },
      launcherOpen: false,
      userInteracted: true,
      autoPlanHandled: false,
      updatedAt: 1,
    });
    await render(panel({ issue: issue({ conversationAgentId: "agent-1" }) }));
    expect(Array.from(container.querySelectorAll('[role="tab"]')).map((tab) => tab.getAttribute("data-side-panel-tab-target")))
      .toEqual(["artifacts"]);
  });

  it("falls back to Artifacts when Agent Chat is off and only the Tasks tab was saved", async () => {
    agentChat.enabled = false;
    try {
      writeTaskSidePanelState("user-1", "company-1", "task-1", {
        state: { tabs: [taskPanelAgentTasksTab()], activeTabId: "agent-tasks" },
        launcherOpen: false,
        userInteracted: true,
        autoPlanHandled: false,
        updatedAt: 1,
      });
      await render(panel({ issue: issue({ conversationAgentId: "agent-1" }) }));
      expect(container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target")).toBe("artifacts");
      expect(container.textContent).toContain("Artifacts content");
    } finally {
      agentChat.enabled = true;
    }
  });

  it("moves a chat's stored Artifacts-only default onto the agent's tasks", async () => {
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: { tabs: [taskPanelArtifactsTab()], activeTabId: "artifacts" },
      launcherOpen: false,
      userInteracted: false,
      autoPlanHandled: false,
      updatedAt: 1,
    });
    await render(panel({ issue: issue({ conversationAgentId: "agent-1" }) }));
    expect(Array.from(container.querySelectorAll('[role="tab"]')).map((tab) => tab.getAttribute("data-side-panel-tab-target")))
      .toEqual(["agent-tasks"]);
  });

  it("offers the agent's artifacts from the + launcher in an agent chat", async () => {
    await render(panel({ issue: issue({ conversationAgentId: "agent-1" }), streamlinedTabs: true }));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    const artifactsItem = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((item) => item.textContent?.includes("Artifacts"));
    await act(async () => artifactsItem?.click());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target")).toBe("artifacts");
    expect(container.textContent).toContain("Agent artifacts agent-1");
    expect(container.textContent).not.toContain("Artifacts content");
  });

  it("offers Tasks with TODO included in a conversation and keeps the TODO document out of the launcher", async () => {
    fixture.documents = [
      { id: "doc-todo", key: "todo", title: "TODO", latestRevisionNumber: 4, updatedAt: new Date("2026-11-19T08:00:00Z") },
      { id: "doc-notes", key: "notes", title: "Notes", latestRevisionNumber: 1, updatedAt: new Date("2026-11-19T07:00:00Z") },
    ] as never;
    await render(panel({ issue: issue({ conversationAgentId: "agent-1" }), streamlinedTabs: true }));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    const options = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'));
    const labels = options.map((item) => item.textContent ?? "");
    expect(labels.some(label => label.startsWith("TODO"))).toBe(false);
    expect(labels.some(label => label.includes("Notes"))).toBe(true);
    await act(async () => options.find((item) => item.textContent?.startsWith("Tasks"))?.click());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target")).toBe("agent-tasks");
    expect(container.textContent).toContain("Merged tasks task-1");
  });

  it.each([false, true])("migrates a persisted conversation TODO tab into one Tasks tab (coordinator=%s)", async (enabled) => {
    coordinator.enabled = enabled;
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: { tabs: [taskPanelTodoTab(), taskPanelAgentTasksTab()], activeTabId: "todo" },
      launcherOpen: false, userInteracted: true, autoPlanHandled: true, updatedAt: 1,
    });
    await render(panel({ issue: issue({ conversationAgentId: "agent-1" }), streamlinedTabs: true }));
    expect(container.querySelectorAll('[data-side-panel-tab-target="agent-tasks"][role="tab"]')).toHaveLength(1);
    expect(container.querySelector('[data-side-panel-tab-target="todo"][role="tab"]')).toBeNull();
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target")).toBe("agent-tasks");
    expect(container.textContent).toContain("Merged tasks task-1");
  });

  it("retires a standalone task's persisted TODO tab into its read-only TODO document", async () => {
    fixture.documents = [{ id: "doc-todo", key: "todo", title: "TODO", latestRevisionNumber: 2, updatedAt: new Date("2026-11-19T08:00:00Z") }] as never;
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: { tabs: [taskPanelTodoTab()], activeTabId: "todo" },
      launcherOpen: false, userInteracted: true, autoPlanHandled: true, updatedAt: 1,
    });
    await render(panel({ streamlinedTabs: true }));
    expect(container.querySelector('[data-side-panel-tab-target="todo"][role="tab"]')).toBeNull();
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target")).toBe("document:todo");
    expect(container.textContent).toContain("Document todo");
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    const todoOptions = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).filter(item => item.textContent?.startsWith("TODO"));
    expect(todoOptions).toHaveLength(1);
  });

  it("opens Progress from the launcher and keeps the reserved document out of ordinary documents", async () => {
    fixture.documents = [{ id: "progress-doc", key: "progress", title: "Progress source document", latestRevisionNumber: 1, updatedAt: new Date() }] as never;
    await render(panel({ streamlinedTabs: true }));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    const options = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options.filter(item => item.textContent?.startsWith("Progress"))).toHaveLength(1);
    expect(document.body.textContent).not.toContain("Progress source document");
    await act(async () => options.find(item => item.textContent?.startsWith("Progress"))?.click());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target")).toBe("progress");
    expect(container.textContent).toContain("Progress content task-1");
  });

  it("opens merged Tasks and retains Progress deep links", async () => {
    writeTaskSidePanelState("local-board", "company-1", "task-1", {
      state: { tabs: [taskPanelAgentTasksTab()], activeTabId: "agent-tasks" }, launcherOpen: false,
      userInteracted: true, autoPlanHandled: true, updatedAt: 1,
    });
    await render(panel({ issue: issue({ conversationAgentId: "agent-1" }), streamlinedTabs: true }));
    // Opening Tasks from the launcher also covers instances without a restored Tasks tab.
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    await act(async () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).find(item => item.textContent?.startsWith("Tasks"))?.click());
    expect(container.textContent).toContain("Merged tasks task-1");
    await render(panel({ documentDeepLink: { requestId: 9, documentKey: "progress" }, streamlinedTabs: true }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target")).toBe("progress");
  });

  describe("host terminals", () => {
    const chat = (id: string) => issue({ id, conversationAgentId: "agent-1" });
    const options = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'));
    const option = (text: string) => options().find((item) => item.textContent?.includes(text));
    async function openLauncher() {
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
    async function choose(text: string) {
      await act(async () => option(text)!.click());
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
    beforeEach(() => {
      terminalFixture.allowed = true;
      terminalFixture.connections.length = 0;
      terminalFixture.list.mockClear();
      terminalFixture.create.mockReset();
      terminalFixture.create.mockResolvedValue({ id: "session", token: "token", expiresAt: "later", wsPath: "/ws" });
    });
    afterEach(() => {
      terminalFixture.allowed = false;
      for (const terminal of getHostTerminals()) closeHostTerminal(terminal.id);
    });

    it("opens a shell on the chosen host and closing the tab ends it", async () => {
      await render(panel({ issue: chat("task-1"), streamlinedTabs: true }));
      await openLauncher();
      expect(option("Terminal: Remote")).toBeTruthy();
      await choose("Terminal: Local");
      expect(terminalFixture.create).toHaveBeenCalledWith("company-1", "local");
      expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Local");
      const connection = terminalFixture.connections[0]!;
      expect(connection.attach).toHaveBeenCalledTimes(1);
      // The saved layout holds a reference, never the token.
      expect(Object.values({ ...window.localStorage }).join()).not.toContain("wsPath");
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="Close Terminal: Local"], button[aria-label^="Close Local"]')!.click());
      expect(connection.dispose).toHaveBeenCalledTimes(1);
      expect(getHostTerminals()).toHaveLength(0);
    });

    it("keeps the shell across conversations and offers it there", async () => {
      await render(panel({ issue: chat("task-1"), streamlinedTabs: true }));
      await openLauncher();
      await choose("Terminal: Local");
      const connection = terminalFixture.connections[0]!;
      await render(panel({ issue: chat("task-2"), streamlinedTabs: true }));
      expect(connection.detach).toHaveBeenCalled();
      expect(connection.dispose).not.toHaveBeenCalled();
      await openLauncher();
      await choose("Running shell from another conversation");
      expect(connection.attach).toHaveBeenCalledTimes(2);
      expect(terminalFixture.create).toHaveBeenCalledTimes(1);
    });

    it("does not open a shell by itself after a reload", async () => {
      await render(panel({ issue: chat("task-1"), streamlinedTabs: true }));
      await openLauncher();
      await choose("Terminal: Local");
      act(() => { for (const terminal of getHostTerminals()) closeHostTerminal(terminal.id); });
      expect(container.textContent).toContain("這個終端已結束");
      expect(terminalFixture.create).toHaveBeenCalledTimes(1);
      const reopen = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "開啟新 shell")!;
      await act(async () => reopen.click());
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(terminalFixture.create).toHaveBeenCalledTimes(2);
      expect(terminalFixture.connections[1]!.attach).toHaveBeenCalled();
    });

    it("shows why a shell could not be opened", async () => {
      terminalFixture.create.mockRejectedValue(new Error("At most four host terminals may be open per user"));
      await render(panel({ issue: chat("task-1"), streamlinedTabs: true }));
      await openLauncher();
      await choose("Terminal: Local");
      expect(container.textContent).toContain("At most four host terminals");
    });

    it("ends a shell when another account signs in, including one still opening", async () => {
      let finish!: (value: { id: string; token: string; expiresAt: string; wsPath: string }) => void;
      terminalFixture.create.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      await render(panel({ issue: chat("task-1"), streamlinedTabs: true }));
      await openLauncher();
      await choose("Terminal: Local");
      act(() => retainHostTerminalsOf("someone-else"));
      await act(async () => finish({ id: "session", token: "token", expiresAt: "later", wsPath: "/ws" }));
      expect(getHostTerminals()).toHaveLength(0);
      expect(terminalFixture.connections).toHaveLength(0);
    });

    it("offers nothing to people who are not signed-in instance admins", async () => {
      terminalFixture.allowed = false;
      await render(panel({ issue: chat("task-1"), streamlinedTabs: true }));
      await openLauncher();
      expect(option("Terminal")).toBeUndefined();
      expect(terminalFixture.list).not.toHaveBeenCalled();
    });
  });

  it("offers the TODO on a task only once its agent has written one", async () => {
    await render(panel({ streamlinedTabs: true }));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).some((item) => item.textContent?.startsWith("TODO"))).toBe(false);
  });

  it.each([
    { coordinatorEnabled: false, mobile: false },
    { coordinatorEnabled: false, mobile: true },
    { coordinatorEnabled: true, mobile: false },
    { coordinatorEnabled: true, mobile: true },
  ])("keeps conversation document authoring beside agent artifacts ($coordinatorEnabled, $mobile)", async ({ coordinatorEnabled, mobile }) => {
    coordinator.enabled = coordinatorEnabled;
    const conversation = issue({ conversationAgentId: "agent-1" });
    const documentEditor = {
      imageUploadHandler: vi.fn(async () => "/api/attachments/conversation-image/content"),
      mentions: [{ id: "agent-1", name: "Agent", kind: "agent" as const }],
      externalReferences: {}, onVote: vi.fn(async () => {}), userProfileMap: new Map(),
    };
    await render(panel({ issue: conversation, documentEditor, mobile }));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    const artifacts = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).find(item => item.textContent?.includes("Artifacts"));
    expect(artifacts).toBeTruthy();
    await act(async () => artifacts!.click());
    expect(container.querySelectorAll('[data-testid="conversation-document-editor"]')).toHaveLength(1);
    expect(generalDocumentsRender).toHaveBeenCalledWith(expect.objectContaining({ issue: conversation, documentEditor }));
    expect(container.textContent).toContain("Agent artifacts agent-1");
    expect(artifactsTabRender).not.toHaveBeenCalled();
  });

  it("keeps a chat on the conversation's own Artifacts while Agent Chat is off", async () => {
    agentChat.enabled = false;
    try {
      await render(panel({ issue: issue({ conversationAgentId: "agent-1" }) }));
      expect(container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-side-panel-tab-target")).toBe("artifacts");
      expect(container.textContent).toContain("Artifacts content");
      expect(container.textContent).not.toContain("Agent tasks");
    } finally {
      agentChat.enabled = true;
    }
  });

  it("opens Properties on first visit", async () => {
    await render(panel());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");
    expect(container.textContent).toContain("Properties content");
  });

  it("does not acknowledge a browser selection that could not be persisted", async () => {
    const acknowledged = vi.fn();
    const descriptor = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    const storage = window.localStorage;
    const write = vi.fn(() => { throw new Error("storage full"); });
    // jsdom Storage instances ignore an own-method spy. Replace the surface
    // explicitly so this failure injection also works with native Storage.
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: { getItem: storage.getItem.bind(storage), setItem: write },
    });
    try {
      await render(panel({ openBrowserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", onBrowserOpened: acknowledged }));
      expect(write).toHaveBeenCalled();
      expect(acknowledged).not.toHaveBeenCalled();
    } finally { Object.defineProperty(window, "localStorage", descriptor); }
  });

  it("offers the existing live browser from a closed tab and distinguishes session tabs", async () => {
    const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const next = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const shared = { issueId: "task-1", runStatus: "completed" as const, progress: null, error: null, costCents: 0, idleDeadline: null, expiresAt: null, createdAt: new Date().toISOString() };
    browserFixture.data = [
      { ...shared, id: first, sessionId: first, status: "closed" },
      { ...shared, id: next, sessionId: next, status: "idle" },
    ];
    await render(panel({ openBrowserId: first }));
    await render(panel());
    expect(container.textContent).toContain("Another browser is still open");
    expect(container.textContent).not.toContain("Send a task message");
    const recovery = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'Open active browser')!;
    await act(async () => recovery.click());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Browser 2");
    expect(container.querySelector('[role="tab"][aria-selected="false"]')?.textContent).toBe("Properties");
    expect(container.querySelector('iframe')).toBeTruthy();
    expect(browserFixture.control).not.toHaveBeenCalled();
  });

  it("adds Artifacts on arrival while preserving the selected tab", async () => {
    await render(panel());
    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
    await render(panel({ artifactsOpenRequestId: 1 }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");

    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
    fixture.documents = [issueDocument("report", "Updated report")];
    await render(panel({ artifactsOpenRequestId: 1 }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");

    await render(panel({ artifactsOpenRequestId: 2 }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");
    expect(container.querySelectorAll('[data-side-panel-tab-target="artifacts"]')).toHaveLength(1);
  });

  it("reopens a dismissed Artifacts tab only for a new arrival", async () => {
    await render(panel({ artifactsOpenRequestId: 1 }));
    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-artifacts")?.click());
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close Artifacts"]')?.click());
    await render(panel({ artifactsOpenRequestId: 1 }));
    expect(container.querySelector('[data-side-panel-tab-target="artifacts"]')).toBeNull();
    await render(panel({ artifactsOpenRequestId: 2 }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");
  });

  it("acknowledges an arrival so remounting the panel preserves a later manual selection", async () => {
    const onArtifactsOpened = vi.fn();
    await render(panel({ artifactsOpenRequestId: 1, onArtifactsOpened }));
    expect(onArtifactsOpened).toHaveBeenCalledExactlyOnceWith(1);
    await render(panel({ onArtifactsOpened }));
    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
    await render(null);
    await render(panel({ onArtifactsOpened }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");
    expect(onArtifactsOpened).toHaveBeenCalledTimes(1);
  });

  it("keeps the workspace-file route and selection when an artifact arrives", async () => {
    routeFixture.location.search = "?file=ui%2Fsrc%2FApp.tsx&workspace=project";
    window.history.replaceState(null, "", `${routeFixture.location.pathname}${routeFixture.location.search}`);
    await render(panel({ fileTabsEnabled: true }));
    await render(panel({ fileTabsEnabled: true, artifactsOpenRequestId: 1 }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("App.tsx");
    expect(container.querySelectorAll('[data-side-panel-tab-target="artifacts"]')).toHaveLength(1);
    expect(routeFixture.navigate).not.toHaveBeenCalled();
  });

  it("preserves an explicitly linked document when artifacts arrive", async () => {
    fixture.documents = [issueDocument("agents", "AGENTS.md")];
    const documentDeepLink = { requestId: 1, documentKey: "agents" };
    await render(panel({ documentDeepLink, artifactsOpenRequestId: 1 }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("AGENTS.md");
    expect(container.querySelectorAll('[data-side-panel-tab-target="artifacts"]')).toHaveLength(1);
  });

  it("handles each document link once without overriding later manual selection", async () => {
    fixture.documents = [issueDocument("agents", "AGENTS.md")];
    const documentDeepLink = { requestId: 1, documentKey: "agents" };
    await render(panel({ documentDeepLink }));
    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
    fixture.documents = [...fixture.documents, issueDocument("skill", "SKILL.md")];
    await render(panel({ documentDeepLink: { ...documentDeepLink }, artifactsOpenRequestId: 1 }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");
    expect(container.querySelectorAll('[data-side-panel-tab-target="artifacts"]')).toHaveLength(1);

    await render(panel({ documentDeepLink: { ...documentDeepLink, requestId: 2 } }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("AGENTS.md");
  });

  it("reopens a document after the reader returns to the chat URL and clicks the link again", async () => {
    const documentDeepLink = { requestId: 1, documentKey: "brief" };
    fixture.documents = [issueDocument("brief", "Implementation brief")];
    routeFixture.location.hash = "#document-brief";
    await render(panel({ documentDeepLink }));
    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
    routeFixture.location.hash = "";
    await render(panel({ documentDeepLink: null }));

    routeFixture.location.hash = "#document-brief";
    await render(panel({ documentDeepLink }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Implementation brief");
  });

  it("keeps a document selected when an artifact arrives", async () => {
    fixture.documents = [issueDocument("report", "Report")];
    const documentDeepLink = { documentKey: "report", requestId: 1 };
    await render(panel({ documentDeepLink }));
    await render(panel({ documentDeepLink, artifactsOpenRequestId: 1 }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Report");
    expect(container.querySelectorAll('[data-side-panel-tab-target="artifacts"]')).toHaveLength(1);
    expect(container.textContent).toContain("Document report");
  });

  it("uses the approved pre-rebase tab appearance for Streamlined UI", async () => {
    await render(panel({ streamlinedTabs: true }));
    const propertiesTab = container.querySelector<HTMLElement>('[data-side-panel-tab-target="properties"]');
    expect(propertiesTab?.className).toContain("text-sm");
    expect(propertiesTab?.querySelector("svg")).toBeNull();
    expect(container.querySelector('[data-side-panel-tab-wrapper="properties"]')?.parentElement?.className).toContain("mx-0.75");
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Close Properties"]')?.className)
      .toContain("opacity-100");
    const addButton = container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]');
    expect(addButton?.className).toContain("h-(--side-panel-tab-height)");
    expect(addButton?.className).toContain("w-(--side-panel-tab-height)");
    expect(addButton?.className).toContain("hover:bg-accent");
  });

  it("shows an uncounted Subtasks tab only when Streamlined UI has child tasks", async () => {
    const children = [
      issue({ id: "child-1", title: "First child" }),
      issue({ id: "child-2", title: "Second child" }),
    ];
    await render(panel({ childIssues: children, showSubtasksTab: true, streamlinedTabs: true }));

    const propertiesTab = container.querySelector<HTMLElement>('[data-side-panel-tab-target="properties"]');
    const subtasksTab = container.querySelector<HTMLButtonElement>('[data-side-panel-tab-target="subtasks"]');
    expect(propertiesTab?.getAttribute("aria-selected")).toBe("true");
    expect(subtasksTab?.textContent?.trim()).toBe("Subtasks");
    expect(subtasksTab?.getAttribute("aria-label")).toBe("Subtasks");

    await act(async () => subtasksTab?.click());
    expect(container.textContent).toContain("Subtasks content: 2");
  });

  it("adds related tasks without children and preserves the selected plan", async () => {
    fixture.plan = issueDocument("plan", "Plan");
    fixture.documents = [fixture.plan];
    await render(panel({
      showSubtasksTab: true,
      tasksTab: { count: 0, content: <div>No tasks yet</div> },
    }));
    expect(container.querySelector('[data-side-panel-tab-target="subtasks"]')).toBeNull();
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Plan");

    await render(panel({
      showSubtasksTab: true,
      tasksTab: { count: 1, content: <div>Cross-project follow-up</div> },
    }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Plan");
    const tasks = container.querySelector<HTMLButtonElement>('[data-side-panel-tab-target="subtasks"]');
    expect(tasks?.textContent?.trim()).toBe("Tasks");
    await act(async () => tasks?.click());
    expect(container.textContent).toContain("Cross-project follow-up");
    expect(container.textContent).not.toContain("Subtasks content");
  });

  it("exposes failed task loading even when no task count is available", async () => {
    await render(panel({ showSubtasksTab: true, tasksTab: { count: 0, hasError: true, content: <div role="alert">Could not load all tasks.</div> } }));
    const tasks = container.querySelector<HTMLButtonElement>('[data-side-panel-tab-target="subtasks"]');
    expect(tasks?.textContent?.trim()).toBe("Tasks");
    await act(async () => tasks?.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not load all tasks");
  });

  it("inserts Subtasks after Properties when child tasks load later", async () => {
    await render(panel({ childIssues: [], showSubtasksTab: true, streamlinedTabs: true }));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    const artifactsItem = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((item) => item.textContent?.includes("Artifacts"));
    await act(async () => artifactsItem?.click());

    await render(panel({
      childIssues: [issue({ id: "child-1" })],
      showSubtasksTab: true,
      streamlinedTabs: true,
    }));

    expect(Array.from(container.querySelectorAll('[role="tab"]')).map((tab) => tab.getAttribute("data-side-panel-tab-target")))
      .toEqual(["properties", "subtasks", "artifacts"]);
  });

  it("hides Subtasks for tasks without children and when Streamlined UI is off", async () => {
    await render(panel({ childIssues: [], showSubtasksTab: true }));
    expect(container.querySelector('[data-side-panel-tab-target="subtasks"]')).toBeNull();

    await render(panel({ childIssues: [issue({ id: "child-1" })], showSubtasksTab: false }));
    expect(container.querySelector('[data-side-panel-tab-target="subtasks"]')).toBeNull();
  });

  it("reopens a closed Subtasks tab from the launcher", async () => {
    await render(panel({
      childIssues: [issue({ id: "child-1" })],
      showSubtasksTab: true,
      streamlinedTabs: true,
    }));

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close Subtasks"]')?.click());
    expect(container.querySelector('[data-side-panel-tab-target="subtasks"]')).toBeNull();

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    const launcherItem = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((item) => item.textContent?.includes("Subtasks"));
    expect(launcherItem).not.toBeUndefined();
    await act(async () => launcherItem?.click());
    expect(container.querySelector('[data-side-panel-tab-target="subtasks"]')).not.toBeNull();
  });

  it("does not create a Plan tab for planning mode before a plan exists", async () => {
    await render(panel({ issue: issue({ workMode: "planning" }) }));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");
    expect(container.querySelector('[data-side-panel-tab-target="document:plan"]')).toBeNull();

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open a new tab"]')?.click());
    expect(Array.from(container.querySelectorAll('[role="option"]')).some((item) => item.textContent?.includes("Plan"))).toBe(false);
  });

  it("opens a newly materialized plan until the user has interacted", async () => {
    await render(panel());
    fixture.plan = issueDocument("plan", "Plan");
    fixture.documents = [fixture.plan];
    await render(panel());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Plan");
  });

  it("opens a plan deep link without looping while document metadata loads", async () => {
    fixture.documents = undefined;
    fixture.plan = undefined;

    await render(panel({
      issue: issue({ workMode: "planning" }),
      documentDeepLink: { requestId: 1, documentKey: "plan" },
    }));

    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Plan");
  });

  it("does not auto-open a plan after manual tab interaction", async () => {
    await render(panel());
    await act(async () => container.querySelector<HTMLButtonElement>('#side-panel-tab-properties')?.click());
    fixture.plan = issueDocument("plan", "Plan");
    fixture.documents = [fixture.plan];
    await render(panel());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");
    expect(container.querySelector('[data-side-panel-tab-target="document:plan"]')).toBeNull();
  });

  it("lets a persisted intentionally empty state win over defaults", async () => {
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: { tabs: [], activeTabId: null },
      launcherOpen: false,
      userInteracted: true,
      autoPlanHandled: true,
      updatedAt: 1,
    });
    await render(panel({ issue: issue({ workMode: "planning" }) }));
    expect(container.querySelector('[role="tab"]')).toBeNull();
    expect(container.getElementsByTagName("input")[0]?.getAttribute("aria-label")).toBe("Search tabs and resources…");
  });

  it("removes a Plan tab persisted before a plan document existed", async () => {
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: {
        tabs: [taskPanelPropertiesTab(), taskPanelDocumentTab("plan", "Plan")],
        activeTabId: "document:plan",
      },
      launcherOpen: false,
      userInteracted: false,
      autoPlanHandled: false,
      updatedAt: 1,
    });

    await render(panel({ issue: issue({ workMode: "planning" }) }));

    expect(container.querySelector('[data-side-panel-tab-target="document:plan"]')).toBeNull();
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Properties");
  });

  it("opens an ordinary document deep link in a deduplicated document tab", async () => {
    fixture.documents = [issueDocument("brief", "Implementation brief")];
    await render(panel({ documentDeepLink: { requestId: 1, documentKey: "brief" } }));
    expect(container.querySelectorAll('[data-side-panel-tab-target="document:brief"]')).toHaveLength(1);
    expect(container.textContent).toContain("Document brief");
    await render(panel({ documentDeepLink: { requestId: 2, documentKey: "brief" } }));
    expect(container.querySelectorAll('[data-side-panel-tab-target="document:brief"]')).toHaveLength(1);
  });

  it("reports artifact visibility when switching between a document and Properties", async () => {
    const onArtifactVisibilityChange = vi.fn();
    fixture.documents = [issueDocument("brief", "Implementation brief")];
    await render(panel({ onArtifactVisibilityChange }));
    expect(onArtifactVisibilityChange).not.toHaveBeenCalled();

    await render(panel({ onArtifactVisibilityChange, documentDeepLink: { requestId: 1, documentKey: "brief" } }));
    expect(onArtifactVisibilityChange).toHaveBeenLastCalledWith(true);

    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());
    expect(onArtifactVisibilityChange).toHaveBeenLastCalledWith(false);
  });

  it("keeps Files out of the launcher when the experiment is disabled", async () => {
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: { tabs: [], activeTabId: null },
      launcherOpen: false,
      userInteracted: true,
      autoPlanHandled: true,
      updatedAt: 1,
    });
    await render(panel());
    expect(Array.from(container.querySelectorAll('[role="option"]')).some((item) => item.textContent?.includes("Files"))).toBe(false);
  });

  it("restores a persisted Properties tab", async () => {
    writeTaskSidePanelState("user-1", "company-1", "task-1", {
      state: { tabs: [taskPanelPropertiesTab()], activeTabId: "properties" },
      launcherOpen: false,
      userInteracted: true,
      autoPlanHandled: true,
      updatedAt: 1,
    });
    await render(panel({ issue: issue({ workMode: "planning" }) }));
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(container.textContent).toContain("Properties content");
  });

  it.each([false, true])("restores each workspace before persisting a same-task scope switch (mobile=%s)", async (mobile) => {
    const classic = { tabs: [taskPanelPropertiesTab()], activeTabId: "properties" };
    const experiment = { tabs: [taskPanelArtifactsTab()], activeTabId: "artifacts" };
    for (const [scope, state] of [["user-1", classic], ["coordinator:user-1", experiment]] as const) {
      writeTaskSidePanelState(scope, "company-1", "task-1", {
        state, launcherOpen: false, userInteracted: true, autoPlanHandled: true, updatedAt: 1,
      });
    }
    await render(panel({ accountScope: "user-1", mobile }));
    expect(container.textContent).toContain("Properties content");
    // A preference refreshed from another window can change scope without
    // changing the task or remounting the public TaskSidePanel component.
    coordinator.enabled = true;
    await render(panel({ accountScope: "coordinator:user-1", mobile }));
    expect(container.textContent).toContain("Artifacts content");
    expect(container.textContent).not.toContain("Properties content");
    expect(readTaskSidePanelState("user-1", "company-1", "task-1", false)?.state).toEqual(classic);
    expect(readTaskSidePanelState("coordinator:user-1", "company-1", "task-1", false)?.state).toEqual(experiment);
    coordinator.enabled = false;
    await render(panel({ accountScope: "user-1", mobile }));
    expect(container.textContent).toContain("Properties content");
    expect(readTaskSidePanelState("coordinator:user-1", "company-1", "task-1", false)?.state).toEqual(experiment);
  });

  it("opens a URL-backed workspace file tab outside file-viewer provider ancestry", async () => {
    routeFixture.location.search = "?file=ui%2Fsrc%2FApp.tsx&line=7&workspace=project";
    window.history.replaceState(null, "", `${routeFixture.location.pathname}${routeFixture.location.search}`);
    await render(panel({ fileTabsEnabled: true }));

    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("App.tsx");
    expect(container.textContent).toContain("Workspace file");
  });

  it("clears file-viewer URL state when switching to a non-file tab", async () => {
    routeFixture.location.search = "?file=ui%2Fsrc%2FApp.tsx&line=7&workspace=project";
    window.history.replaceState(null, "", `${routeFixture.location.pathname}${routeFixture.location.search}`);
    await render(panel({ fileTabsEnabled: true }));

    await act(async () => container.querySelector<HTMLButtonElement>("#side-panel-tab-properties")?.click());

    expect(routeFixture.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: "/issues/PAP-1", search: "" }),
      expect.objectContaining({ replace: false }),
    );
  });
});
