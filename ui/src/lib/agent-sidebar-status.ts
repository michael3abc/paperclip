import type { AttentionItem, AttentionSourceKind, Issue } from "@paperclipai/shared";
import type { LiveRunForIssue } from "../api/heartbeats";

/**
 * Sidebar status for an agent row.
 *
 * - `needs_input`: a request is waiting on the human Owner personally (label: `pending`).
 * - `working`: an agent is executing its own run.
 * - `working` also covers an agent whose chat started native subagents (Claude
 *   Agent tool, background tasks) that are still running after its own run ended
 *   (see `deriveChatRunningSubagentAgentIds`).
 * - `waiting_for_task` (Coordinator chat rows only): the agent is not working
 *   itself, but a task its chat created is still live
 *   (see `deriveChatWaitingForTaskAgentIds`).
 *
 * `needs_input` outranks `working`: a person is the bottleneck, so that is the
 * signal worth interrupting the eye for. Both outrank `waiting_for_task`.
 */
export type AgentSidebarStatus = "working" | "needs_input" | "waiting_for_task";

/**
 * Execution phases that mean "work is actually happening now". Queued runs,
 * scheduled retries, recovery and answer/access waits are deliberately absent:
 * none of them is progress, and the last three are not the run's own work.
 */
const WORKING_PHASES: ReadonlySet<string> = new Set([
  "working",
  "waiting_for_provider",
  "reconnecting",
  "finishing",
]);

/**
 * Feed items that ask the Owner for input. The server feed narrows requests
 * to this person; reject stale, expired or agent-addressed snapshots as well. Reviews, failed
 * runs, recoveries, blockers and alerts need attention, not an answer.
 */
const INPUT_REQUEST_KINDS: ReadonlySet<AttentionSourceKind> = new Set([
  "issue_thread_interaction",
  "approval",
  "decision",
]);

type LiveRunLike = Pick<LiveRunForIssue, "agentId" | "status" | "projectId" | "execution">;
type AttentionItemLike = Pick<AttentionItem, "sourceKind" | "project"> &
  Partial<Pick<AttentionItem, "shelf" | "archivedAt" | "dismissal" | "snoozedUntil" | "subject" | "expiresAt" | "resolverAudience">>;

export function isWorkingLiveRun(run: Pick<LiveRunForIssue, "status" | "execution">): boolean {
  if (run.status !== "running") return false;
  // Older servers and test fixtures may omit the projection; a running run
  // without one is still running.
  const phase = run.execution?.phase;
  if (phase === undefined) return true;
  // The server projects every queued run as phase "queued", and a `heartbeat.run.status`
  // live event only patches `status` of the cached row (live-runs-cache). A run that has
  // just started therefore reads `running` + "queued" until the next refetch. The server
  // never projects "queued" for a genuinely running run, so that pair means "just started".
  return phase === "queued" || WORKING_PHASES.has(phase);
}

export function isOwnerInputRequest(item: AttentionItemLike, now: number): boolean {
  if (!INPUT_REQUEST_KINDS.has(item.sourceKind)) return false;
  if (item.subject?.status && !["pending", "open"].includes(item.subject.status)) return false;
  if (item.expiresAt && Date.parse(item.expiresAt) <= now) return false;
  if (item.resolverAudience?.addresseeAgentId) return false;
  if (item.archivedAt || item.shelf) return false;
  if (item.dismissal?.isActive) return false;
  if (item.snoozedUntil) {
    const until = new Date(item.snoozedUntil).getTime();
    if (Number.isFinite(until) && until > now) return false;
  }
  return true;
}

export function deriveAgentSidebarStatus({ liveRuns, attentionItems, selfRunAgentIds, now = Date.now() }: {
  liveRuns: readonly LiveRunLike[] | null | undefined;
  attentionItems: readonly AttentionItemLike[] | null | undefined;
  selfRunAgentIds?: readonly string[] | null;
  now?: number;
}): Map<string, AgentSidebarStatus> {
  const result = new Map<string, AgentSidebarStatus>();
  const selfIds = new Set(selfRunAgentIds ?? []);
  for (const run of liveRuns ?? []) if (selfIds.has(run.agentId) && isWorkingLiveRun(run)) result.set(run.agentId, "working");
  for (const item of attentionItems ?? []) {
    if (!isOwnerInputRequest(item, now)) continue;
    const metadata = item.subject?.metadata;
    const originId = metadata?.createdByAgentId ?? metadata?.requestedByAgentId ?? metadata?.originAgentId;
    if (typeof originId === "string" && selfIds.has(originId)) result.set(originId, "needs_input");
  }
  return result;
}

/**
 * Agents whose chat row shows `waiting_for_task`: the server says a task the
 * chat created (current session) or a direct subtask has a queued, running or
 * scheduled-retry run (`hasLiveChildTasks`), and the agent has no working run of
 * its own. A working agent keeps its existing `working` indicator instead.
 * Native subagents are a separate signal (`deriveChatRunningSubagentAgentIds`).
 */
export function deriveChatWaitingForTaskAgentIds({
  chats,
  liveRuns,
}: {
  chats: readonly Pick<Issue, "conversationAgentId" | "hasLiveChildTasks">[] | null | undefined;
  liveRuns: readonly Pick<LiveRunForIssue, "agentId" | "status" | "execution">[] | null | undefined;
}): Set<string> {
  const working = new Set((liveRuns ?? []).flatMap(run => isWorkingLiveRun(run) ? [run.agentId] : []));
  return new Set((chats ?? []).flatMap(chat =>
    chat.hasLiveChildTasks === true && chat.conversationAgentId && !working.has(chat.conversationAgentId)
      ? [chat.conversationAgentId] : []));
}

type RunningSubagentChat = Pick<Issue, "conversationAgentId" | "hasRunningSubagents" | "runningSubagentsUntil">;

/**
 * Expiry (epoch ms) of a chat's running-subagent flag. A flag without a bound
 * (an older server) has no expiry; an unreadable bound is already expired.
 */
function runningSubagentsExpiry(chat: RunningSubagentChat): number | null {
  if (chat.runningSubagentsUntil === undefined || chat.runningSubagentsUntil === null) return null;
  const until = new Date(chat.runningSubagentsUntil).getTime();
  return Number.isFinite(until) ? until : Number.NEGATIVE_INFINITY;
}

/**
 * Agents shown `working` because the server says native subagents their chat
 * started are still running (`hasRunningSubagents`) after the agent's own run
 * ended. Paperclip hears nothing from a Bridge session once the run is over, so
 * the server only vouches for them until `runningSubagentsUntil`; past that
 * bound the flag is ignored here too, without waiting for a refetch. An agent
 * whose own run is already working keeps that indicator, so it is left out.
 */
export function deriveChatRunningSubagentAgentIds({
  chats,
  liveRuns,
  now = Date.now(),
}: {
  chats: readonly RunningSubagentChat[] | null | undefined;
  liveRuns: readonly Pick<LiveRunForIssue, "agentId" | "status" | "execution">[] | null | undefined;
  now?: number;
}): Set<string> {
  const working = new Set((liveRuns ?? []).flatMap(run => isWorkingLiveRun(run) ? [run.agentId] : []));
  return new Set((chats ?? []).flatMap(chat => {
    if (chat.hasRunningSubagents !== true || !chat.conversationAgentId || working.has(chat.conversationAgentId)) return [];
    const expiry = runningSubagentsExpiry(chat);
    return expiry === null || expiry > now ? [chat.conversationAgentId] : [];
  }));
}

/** The earliest future bound among flagged chats, so a view can re-evaluate exactly then. */
export function nextRunningSubagentsExpiry(
  chats: readonly RunningSubagentChat[] | null | undefined,
  now: number = Date.now(),
): number | null {
  const bounds = (chats ?? []).flatMap(chat => {
    const expiry = chat.hasRunningSubagents === true ? runningSubagentsExpiry(chat) : null;
    return expiry !== null && expiry > now ? [expiry] : [];
  });
  return bounds.length ? Math.min(...bounds) : null;
}

/**
 * Presentation classes shared by both sidebar row variants, so the two stay in
 * lockstep. Blue is reserved for `working`, orange for `needs_input` and the
 * violet `--sidebar-waiting-*` tokens for `waiting_for_task`; no other row
 * state (selection, focus, hover) uses these hues.
 */
export interface AgentSidebarStatusStyle {
  /** Inset frame around the whole row. */
  frame: string;
  /** Label text color. */
  text: string;
  /** Status dot fill. */
  dot: string;
  /** Halo behind a pulsing dot; absent when the dot must stay still. */
  pulse?: string;
}

const STATUS_STYLES: Record<AgentSidebarStatus, AgentSidebarStatusStyle> = {
  working: {
    frame: "ring-1 ring-inset ring-blue-600/60 dark:ring-blue-400/60",
    text: "text-blue-600 dark:text-blue-400",
    dot: "bg-blue-600 dark:bg-blue-400",
    pulse: "motion-safe:animate-pulse bg-blue-600 dark:bg-blue-400",
  },
  needs_input: {
    frame: "ring-1 ring-inset ring-orange-500/70 dark:ring-orange-400/70",
    text: "text-orange-600 dark:text-orange-400",
    dot: "bg-orange-500 dark:bg-orange-400",
  },
  // A still dot: the chat itself is idle while its tasks run.
  waiting_for_task: {
    frame: "ring-1 ring-inset ring-(--sidebar-waiting-frame) bg-(--sidebar-waiting-background)",
    text: "text-(--sidebar-waiting-accent)",
    dot: "bg-(--sidebar-waiting-accent)",
  },
};

export function agentSidebarStatusStyle(status: AgentSidebarStatus): AgentSidebarStatusStyle {
  return STATUS_STYLES[status];
}

const STATUS_LABELS: Record<AgentSidebarStatus, string> = {
  working: "working",
  needs_input: "pending",
  waiting_for_task: "waiting for task",
};

/** Visible label for a status. */
export function agentSidebarStatusLabel(status: AgentSidebarStatus): string {
  return STATUS_LABELS[status];
}

/** Screen-reader phrase appended to the row's accessible name. */
export function agentSidebarStatusAnnouncement(status: AgentSidebarStatus): string {
  return STATUS_LABELS[status];
}
