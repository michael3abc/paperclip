import { agents, agentWakeupRequests, companies, heartbeatRuns, issueRecoveryActions, issues, projects, type Db } from "@paperclipai/db";
import { and, desc, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { findCancelledRetryAncestor } from "../automatic-retry-authority.js";
import { readChatControlRecoveryStop } from "../chat-control-recovery-stop.js";
import { readRunCancellation } from "../run-cancellation.js";
import { readDispositionRepairDurableWaitingState } from "./disposition-repair.js";
import { isAutomaticRecoverySuppressedByPauseHold } from "./pause-hold-guard.js";

export const STRANDED_SUCCEEDED_IN_PROGRESS_SOURCE =
  "issue.stranded_succeeded_in_progress_recovery";

type StrandedIssue = Pick<typeof issues.$inferSelect,
  "id" | "companyId" | "status" | "assigneeAgentId" | "assigneeUserId" | "hiddenAt"
  | "conversationAgentId" | "executionPolicy" | "executionState" | "monitorNextCheckAt" | "projectId">;

/** Use the same scope for candidate evaluation and under the issue lock. */
export async function canRecoverStrandedSucceeded(
  db: Db,
  issue: StrandedIssue,
  sourceRunId: string,
): Promise<boolean> {
  const { companyId, id: issueId, assigneeAgentId: agentId } = issue;
  if (issue.status !== "in_progress" || issue.hiddenAt || !agentId ||
      issue.assigneeUserId || issue.conversationAgentId || issue.monitorNextCheckAt) return false;

  const [latest] = await db.select().from(heartbeatRuns).where(and(
    eq(heartbeatRuns.companyId, companyId),
    or(eq(heartbeatRuns.issueId, issueId), eq(heartbeatRuns.nativeIssueId, issueId),
      sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${issueId}`),
  )).orderBy(desc(heartbeatRuns.createdAt), desc(heartbeatRuns.id)).limit(1);
  if (!latest || latest.id !== sourceRunId || latest.agentId !== agentId ||
      latest.status !== "succeeded" || latest.livenessState === "blocked" ||
      latest.resultJson?.pauseStop != null || readRunCancellation(latest.resultJson)?.initiator.type === "user" ||
      latest.contextSnapshot?.dispositionRepairSourceRunId ||
      latest.contextSnapshot?.legacyDispositionEpisode) return false;

  const [waiting, recovery, pendingWake, available, paused, stopped, cancelledAncestor] = await Promise.all([
    readDispositionRepairDurableWaitingState(db, { issue }),
    db.select({ id: issueRecoveryActions.id }).from(issueRecoveryActions).where(and(
      eq(issueRecoveryActions.companyId, companyId),
      eq(issueRecoveryActions.sourceIssueId, issueId),
      or(
        inArray(issueRecoveryActions.status, ["active", "escalated"]),
        and(eq(issueRecoveryActions.kind, "deliberate_wait_without_target"),
          sql`${issueRecoveryActions.attemptCount} >= ${issueRecoveryActions.maxAttempts}`,
          sql`${issueRecoveryActions.evidence}->>'latestRunId' in
            (${sourceRunId}, ${readNonEmptyString(latest.contextSnapshot?.strandedSucceededSourceRunId) ?? sourceRunId})`),
      ),
    )).limit(1),
    db.select({ id: agentWakeupRequests.id }).from(agentWakeupRequests).where(and(
      eq(agentWakeupRequests.companyId, companyId),
      sql`${agentWakeupRequests.payload}->>'issueId' = ${issueId}`,
      inArray(agentWakeupRequests.status, ["queued", "deferred_issue_execution", "claimed"]),
    )).limit(1),
    db.select({ id: agents.id }).from(agents)
      .innerJoin(companies, eq(companies.id, agents.companyId))
      .leftJoin(projects, and(eq(projects.companyId, companyId), issue.projectId ? eq(projects.id, issue.projectId) : sql`false`))
      .where(and(eq(agents.id, agentId), eq(agents.companyId, companyId), eq(companies.status, "active"),
        notInArray(agents.status, ["paused", "terminated", "pending_approval"]),
        sql`jsonb_array_length(${agents.lifecycleHolds}) = 0 and ${projects.pausedAt} is null`))
      .limit(1),
    isAutomaticRecoverySuppressedByPauseHold(db, companyId, issueId),
    readChatControlRecoveryStop(db, { companyId, issueId, agentId, sourceRunId }, true),
    findCancelledRetryAncestor(db, latest, { deliberateOnly: true }),
  ]);
  return available.length > 0 && !paused && stopped.kind === "clear" && !cancelledAncestor &&
    !waiting.hasDurableWaitingPath && recovery.length === 0 && pendingWake.length === 0;
}

export const DEFAULT_STRANDED_SUCCEEDED_IDLE_MS = 30 * 60 * 1000;
export const DEFAULT_STRANDED_SUCCEEDED_MAX_PER_SWEEP = 10;
export const DEFAULT_STRANDED_SUCCEEDED_MAX_ATTEMPTS = 2;

const MIN_ENV_IDLE_MS = 60_000;
const MAX_BACKOFF_MULTIPLIER = 4;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readPositiveInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 1) {
    return Math.floor(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed) && parsed >= 1) return parsed;
  }
  return null;
}

function readNonNegativeInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function readStrandedSucceededIdleMs(override?: number): number {
  const fromOverride = readNonNegativeInt(override);
  if (fromOverride !== null) return fromOverride;
  const fromEnv = readPositiveInt(process.env.PAPERCLIP_STRANDED_SUCCEEDED_IDLE_MS);
  if (fromEnv !== null) return Math.max(MIN_ENV_IDLE_MS, fromEnv);
  return DEFAULT_STRANDED_SUCCEEDED_IDLE_MS;
}

export function readStrandedSucceededMaxPerSweep(override?: number): number {
  const fromOverride = readPositiveInt(override);
  if (fromOverride !== null) return fromOverride;
  const fromEnv = readPositiveInt(process.env.PAPERCLIP_STRANDED_SUCCEEDED_MAX_PER_SWEEP);
  if (fromEnv !== null) return fromEnv;
  return DEFAULT_STRANDED_SUCCEEDED_MAX_PER_SWEEP;
}

export function readStrandedSucceededMaxAttempts(override?: number): number {
  const fromOverride = readPositiveInt(override);
  if (fromOverride !== null) return fromOverride;
  const fromEnv = readPositiveInt(process.env.PAPERCLIP_STRANDED_SUCCEEDED_MAX_ATTEMPTS);
  if (fromEnv !== null) return fromEnv;
  return DEFAULT_STRANDED_SUCCEEDED_MAX_ATTEMPTS;
}

export type StrandedSucceededInProgressDecision =
  | { kind: "skip"; reason: "liveness_blocked" }
  | { kind: "defer"; deferUntilMs: number }
  | { kind: "escalate"; attempt: number; maxAttempts: number; episodeSourceRunId: string }
  | {
      kind: "enqueue";
      nextAttempt: number;
      maxAttempts: number;
      episodeSourceRunId: string;
    };

export function decideStrandedSucceededInProgressRecovery(input: {
  issueUpdatedAt: Date;
  runId: string;
  runFinishedAt: Date | null;
  runCreatedAt: Date;
  runLivenessState: string | null;
  runContextSnapshot: unknown;
  durableAttemptCount?: number;
  now: Date;
  idleMs?: number;
  maxAttempts?: number;
}): StrandedSucceededInProgressDecision {
  if (input.runLivenessState === "blocked") {
    return { kind: "skip", reason: "liveness_blocked" };
  }

  const context = asRecord(input.runContextSnapshot);
  const contextAttempt =
    readNonNegativeInt(context.strandedSucceededAttempt) ??
    (readNonEmptyString(context.source) === "issue.productive_terminal_continuation_recovery"
      ? 1
      : 0);
  const durableAttempt = readNonNegativeInt(input.durableAttemptCount) ?? 0;
  const currentAttempt = Math.max(contextAttempt, durableAttempt);
  const effectiveMaxAttempts =
    readPositiveInt(context.strandedSucceededMaxAttempts) ??
    readStrandedSucceededMaxAttempts(input.maxAttempts);
  const episodeSourceRunId =
    readNonEmptyString(context.strandedSucceededSourceRunId) ?? input.runId;

  const idleMs = readStrandedSucceededIdleMs(input.idleMs);
  const lastActivityMs = Math.max(
    input.issueUpdatedAt.getTime(),
    (input.runFinishedAt ?? input.runCreatedAt).getTime(),
  );
  const requiredIdleMs = idleMs * Math.min(MAX_BACKOFF_MULTIPLIER, 2 ** currentAttempt);
  if (input.now.getTime() - lastActivityMs < requiredIdleMs) {
    return { kind: "defer", deferUntilMs: lastActivityMs + requiredIdleMs };
  }

  if (currentAttempt >= effectiveMaxAttempts) {
    return {
      kind: "escalate",
      attempt: currentAttempt,
      maxAttempts: effectiveMaxAttempts,
      episodeSourceRunId,
    };
  }

  return {
    kind: "enqueue",
    nextAttempt: currentAttempt + 1,
    maxAttempts: effectiveMaxAttempts,
    episodeSourceRunId,
  };
}
