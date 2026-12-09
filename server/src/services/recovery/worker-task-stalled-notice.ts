import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { agents, agentWakeupRequests, chatTaskHandoffs, companies, heartbeatRuns, issueComments, issueExternalWaits, issues, projects, type Db } from "@paperclipai/db";
import { isUuidLike } from "@paperclipai/shared";
import { DEFERRED_WAKE_CONTEXT_KEY } from "../../lib/queued-comment-context.js";
import { logger } from "../../middleware/logger.js";
import { findCancelledRetryAncestor, isDeliberateRunCancellation } from "../automatic-retry-authority.js";
import { issueReadSqlCondition } from "../authorization.js";
import { readChatControlRecoveryStop } from "../chat-control-recovery-stop.js";
import { notifyDeferredExecutionWork } from "../deferred-execution-notifications.js";
import { findAddresseeConversation } from "../interaction-addressee-conversation.js";
import { issueTreeControlService } from "../issue-tree-control.js";
import { notifyChatInboundWakeNotices } from "../chat-inbound-wake-notice-notifications.js";
import { notifyStrandedAgentStatus } from "../live-run-recovery-notifications.js";
import { isMainAgent, mainAgentProjectId } from "../main-agent-workers.js";
import { recordedUserStop } from "../run-cancellation.js";
import { issueLinkRow, keyValueRow, runLinkRow, systemNoticePresentation } from "./notice-format.js";

export const WORKER_TASK_STALLED_WAKE_REASON = "worker_task_stalled";
const WORKER_STALL_PAYLOAD_KEY = "workerStall";

// main_blocker_owns_recovery already wakes the main through its own recovery action.
const INTENTIONAL_REFUSALS = new Set(["issue_paused", "issue_cancelled", "issue_reassigned", "input_before_owner_stop",
  "main_blocker_owns_recovery"]);

type StallInput = {
  companyId: string;
  issueId: string | null | undefined;
  run: { id: string; agentId: string | null };
  errorCode: string;
  sourceRunId?: string | null;
  transientStreak?: boolean;
};

type StallNoticeResult = "posted" | "already_posted" | "no_recipient" | "suppressed" | "write_failed";

/** The task lock serializes contenders for an episode. Commit the notice and
 * the deferred wake together so a process restart can never separate them. */
export async function maybePostWorkerTaskStalledNotice(db: Db, input: StallInput): Promise<StallNoticeResult> {
  const { companyId, issueId, errorCode } = input;
  if (!issueId || !isUuidLike(issueId) || INTENTIONAL_REFUSALS.has(errorCode)) return "suppressed";
  try {
    return await db.transaction(async transaction => {
      const tx = transaction as unknown as Db;
      const [issue] = await tx.select().from(issues).where(and(
        eq(issues.companyId, companyId), eq(issues.id, issueId),
      )).for("update");
      if (!issue?.assigneeAgentId || issue.assigneeAgentId !== input.run.agentId || issue.conversationAgentId
        || !["todo", "in_progress"].includes(issue.status) || issue.hiddenAt) return "suppressed";

      const [worker, company, project] = await Promise.all([
        tx.select().from(agents).where(and(eq(agents.companyId, companyId), eq(agents.id, issue.assigneeAgentId))).then(rows => rows[0]),
        tx.select({ status: companies.status }).from(companies).where(eq(companies.id, companyId)).then(rows => rows[0]),
        issue.projectId ? tx.select({ pausedAt: projects.pausedAt, leadAgentId: projects.leadAgentId }).from(projects)
          .where(and(eq(projects.companyId, companyId), eq(projects.id, issue.projectId))).then(rows => rows[0]) : null,
      ]);
      if (!worker || ["paused", "terminated"].includes(worker.status)
        || company?.status !== "active" || project?.pausedAt
        || await issueTreeControlService(tx).getActivePauseHoldGate(companyId, issueId)) return "suppressed";

      const taskRuns = and(eq(heartbeatRuns.companyId, companyId),
        or(eq(heartbeatRuns.issueId, issueId), eq(heartbeatRuns.nativeIssueId, issueId),
          sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${issueId}`));
      if (!input.transientStreak && (await tx.select({ id: heartbeatRuns.id }).from(heartbeatRuns)
        .where(and(taskRuns, inArray(heartbeatRuns.status, ["queued", "running"]))).limit(1)).length > 0) return "suppressed";

      const workerRuns = and(taskRuns, eq(heartbeatRuns.agentId, worker.id));
      const [latest] = await tx.select().from(heartbeatRuns).where(and(workerRuns,
        inArray(heartbeatRuns.status, ["failed", "timed_out", "interrupted", "cancelled", "succeeded"]))).orderBy(desc(heartbeatRuns.createdAt), desc(heartbeatRuns.id)).limit(1);
      if (!latest || (latest.status === "succeeded" && (input.transientStreak || latest.id !== input.run.id))) return "suppressed";
      const sourceId = input.sourceRunId ?? input.run.id;
      const [source] = sourceId !== latest.id ? await tx.select().from(heartbeatRuns)
        .where(and(workerRuns, eq(heartbeatRuns.id, sourceId))).limit(1) : [latest];
      for (const run of new Set([latest, source])) {
        if (!run) continue;
        if (run.resultJson?.pauseStop != null || recordedUserStop(run) ||
          (run.status === "cancelled" && isDeliberateRunCancellation(run))) return "suppressed";
      }
      if (await findCancelledRetryAncestor(tx, latest, { deliberateOnly: true })
        || (await readChatControlRecoveryStop(tx, { companyId, issueId, agentId: worker.id, sourceRunId: latest.id })).kind === "stopped") return "suppressed";

      // A new provider start opens a new stall episode. Unstarted denial rows
      // share the preceding attempt. Streak notices reset after success.
      const [episodeAnchor] = await tx.select({ id: heartbeatRuns.id }).from(heartbeatRuns)
        .where(and(workerRuns, input.transientStreak ? eq(heartbeatRuns.status, "succeeded") :
          sql`(${heartbeatRuns.startedAt} is not null or (${heartbeatRuns.status} in ('failed', 'timed_out', 'succeeded')
            or (${heartbeatRuns.status} = 'cancelled' and ${heartbeatRuns.errorCode} not in ('retry_input_superseded', 'retry_source_cancelled'))))`))
        .orderBy(desc(heartbeatRuns.createdAt), desc(heartbeatRuns.id)).limit(1);
      const [first] = episodeAnchor || input.transientStreak ? [] : await tx.select({ id: heartbeatRuns.id }).from(heartbeatRuns)
        .where(workerRuns).orderBy(asc(heartbeatRuns.createdAt), asc(heartbeatRuns.id)).limit(1);
      const key = `${WORKER_TASK_STALLED_WAKE_REASON}:${issueId}:${errorCode}:${episodeAnchor?.id ?? first?.id ?? "initial"}`;
      const [prior] = await tx.select({ id: agentWakeupRequests.id }).from(agentWakeupRequests).where(and(
        eq(agentWakeupRequests.companyId, companyId), eq(agentWakeupRequests.idempotencyKey, key),
      )).limit(1);
      // A saved notice owns its episode even if its Chat later becomes unavailable.
      if (prior) return "already_posted";

      if (isMainAgent(worker)) return "no_recipient";
      const [handoff] = await tx.select({ agentId: chatTaskHandoffs.agentId }).from(chatTaskHandoffs)
        .innerJoin(issues, and(eq(issues.companyId, chatTaskHandoffs.companyId), eq(issues.id, chatTaskHandoffs.conversationId),
          eq(issues.conversationAgentId, chatTaskHandoffs.agentId), eq(issues.assigneeAgentId, chatTaskHandoffs.agentId),
          eq(issues.conversationSessionGeneration, chatTaskHandoffs.sessionGeneration)))
        .where(and(eq(chatTaskHandoffs.companyId, companyId), eq(chatTaskHandoffs.taskId, issueId), isNull(issues.hiddenAt)))
        .limit(1);
      const mainId = handoff?.agentId ?? issue.createdByAgentId;
      if (!mainId || mainId === worker.id) return "no_recipient";
      const [main] = await tx.select().from(agents).where(and(eq(agents.companyId, companyId), eq(agents.id, mainId)));
      if (!main || !isMainAgent(main)
        || (!handoff && (!issue.projectId || project?.leadAgentId !== main.id || mainAgentProjectId(main) !== issue.projectId))) {
        return "no_recipient";
      }
      const conversation = await findAddresseeConversation(tx, issue, main.id);
      if (!conversation?.conversationUserId) return "no_recipient";
      const readable = await issueReadSqlCondition(tx, { type: "board", userId: conversation.conversationUserId, ignoreInstanceAdmin: true });
      if (!(await tx.select({ id: issues.id }).from(issues).where(and(
        eq(issues.id, issueId), eq(issues.companyId, companyId), readable,
      )).limit(1)).length) return "no_recipient";

      const commentId = randomUUID();
      const ref = issue.identifier ?? issue.id;
      await tx.insert(issueComments).values({
        id: commentId, companyId, issueId: conversation.id, authorType: "system",
        conversationSessionGeneration: conversation.conversationSessionGeneration,
        body: [
          input.transientStreak ? `Worker 任務 [${ref}](/issues/${ref}) 已連續 5 次遇到暫時性錯誤。`
            : `Worker 任務 [${ref}](/issues/${ref}) 的自動接續被拒，現在沒有排隊或執行中的 run。`,
          `原因 \`${errorCode}\`，最近一次 run \`${latest.id}\`。`,
          `請先檢查任務現況，再用 helper 的 \`continue ${ref}\` 接續，或改派給其他 worker。`,
        ].join("\n"),
        presentation: systemNoticePresentation({ tone: "warning", title: "Worker 任務停住" }),
        metadata: { version: 1, sourceRunId: latest.id, sections: [{ title: "接續", rows: [
          issueLinkRow("任務", issue), keyValueRow("原因", errorCode), runLinkRow("最近一次 run", latest),
        ] }] },
      });
      const [wake] = await tx.insert(agentWakeupRequests).values({
        companyId, agentId: main.id, source: "automation", triggerDetail: "system",
        reason: WORKER_TASK_STALLED_WAKE_REASON, requestedByActorType: "system", requestedByActorId: WORKER_TASK_STALLED_WAKE_REASON,
        status: "deferred_issue_execution", idempotencyKey: key,
        payload: { issueId: conversation.id, commentId, stalledIssueId: issue.id,
          [WORKER_STALL_PAYLOAD_KEY]: { sourceRunId: latest.id, workerAgentId: worker.id, transientStreak: Boolean(input.transientStreak) },
          conversationGeneration: conversation.conversationSessionGeneration,
          [DEFERRED_WAKE_CONTEXT_KEY]: { issueId: conversation.id, taskId: conversation.id,
            source: "issue.worker_task_stalled", wakeReason: WORKER_TASK_STALLED_WAKE_REASON,
            wakeCommentId: commentId, wakeCommentIds: [commentId], responsibleUserId: conversation.conversationUserId } },
      }).returning({ id: agentWakeupRequests.id });
      await notifyDeferredExecutionWork(tx, { companyId, requestId: wake.id });
      return "posted";
    });
  } catch (err) {
    logger.warn({ err, issueId, runId: input.run.id, errorCode }, "worker stall notice could not be saved");
    return "write_failed";
  }
}

/** The input that superseded a worker repair saves its own wake just after the
 * notice (HOM-1170). Delivery waits this long so that newer work is visible. */
export const WORKER_STALL_NOTICE_SETTLE_MS = 15_000;
export const WORKER_STALL_RESOLVED = "worker_stall_resolved";

type StallNoticeWake = Pick<typeof agentWakeupRequests.$inferSelect,
  "id" | "companyId" | "agentId" | "reason" | "requestedByActorType" | "requestedByActorId" | "requestedAt" | "payload">;
export type WorkerStallNoticeState =
  | { kind: "deliver" }
  | { kind: "settling"; until: number }
  | { kind: "resolved"; cause: "task_changed" | "external_wait" | "newer_work" | "newer_success" | "newer_notice" };

export function isWorkerTaskStallNoticeWake(wake: Pick<StallNoticeWake, "reason" | "requestedByActorType" | "requestedByActorId">) {
  return wake.reason === WORKER_TASK_STALLED_WAKE_REASON && wake.requestedByActorType === "system"
    && wake.requestedByActorId === WORKER_TASK_STALLED_WAKE_REASON;
}

const uuidOrNull = (value: unknown) => typeof value === "string" && isUuidLike(value) ? value : null;

/**
 * Rechecks a saved stall notice at delivery. The notice only reports work that
 * nobody continues: newer task work, a success, a newer notice, a waiting
 * external wait or a changed task settles it. A transient-streak notice keeps
 * its automatic retries, so only a success or a task change settles it.
 */
export async function readWorkerTaskStallNoticeState(db: Db, wake: StallNoticeWake, now = new Date()): Promise<WorkerStallNoticeState> {
  const until = wake.requestedAt.getTime() + WORKER_STALL_NOTICE_SETTLE_MS;
  if (now.getTime() < until) return { kind: "settling", until };
  const payload = wake.payload ?? {};
  const stalledIssueId = uuidOrNull(payload.stalledIssueId);
  if (!stalledIssueId) return { kind: "deliver" };
  const saved = payload[WORKER_STALL_PAYLOAD_KEY] && typeof payload[WORKER_STALL_PAYLOAD_KEY] === "object"
    ? payload[WORKER_STALL_PAYLOAD_KEY] as Record<string, unknown> : {};
  // Notices saved before HOM-1170 keep their source run only in the comment.
  const commentId = uuidOrNull(payload.commentId);
  const sourceRunId = uuidOrNull(saved.sourceRunId) ?? (commentId ? await db.select({
    sourceRunId: sql<string | null>`${issueComments.metadata}->>'sourceRunId'`,
  }).from(issueComments).where(and(eq(issueComments.companyId, wake.companyId), eq(issueComments.id, commentId)))
    .then(rows => uuidOrNull(rows[0]?.sourceRunId)) : null);
  const [source] = sourceRunId ? await db.select({ id: heartbeatRuns.id, agentId: heartbeatRuns.agentId, createdAt: heartbeatRuns.createdAt })
    .from(heartbeatRuns).where(and(eq(heartbeatRuns.companyId, wake.companyId), eq(heartbeatRuns.id, sourceRunId))).limit(1) : [];
  const workerAgentId = uuidOrNull(saved.workerAgentId) ?? source?.agentId ?? null;

  const [issue] = await db.select({ status: issues.status, assigneeAgentId: issues.assigneeAgentId,
    conversationAgentId: issues.conversationAgentId, hiddenAt: issues.hiddenAt }).from(issues)
    .where(and(eq(issues.companyId, wake.companyId), eq(issues.id, stalledIssueId))).limit(1);
  if (!issue || issue.hiddenAt || issue.conversationAgentId || !["todo", "in_progress"].includes(issue.status)
    || !issue.assigneeAgentId || (workerAgentId && issue.assigneeAgentId !== workerAgentId)) {
    return { kind: "resolved", cause: "task_changed" };
  }
  if ((await db.select({ id: issueExternalWaits.id }).from(issueExternalWaits).where(and(
    eq(issueExternalWaits.companyId, wake.companyId), eq(issueExternalWaits.issueId, stalledIssueId),
    eq(issueExternalWaits.status, "waiting"),
  )).limit(1)).length > 0) return { kind: "resolved", cause: "external_wait" };

  const transientStreak = saved.transientStreak === true;
  const taskRuns = and(eq(heartbeatRuns.companyId, wake.companyId),
    or(eq(heartbeatRuns.issueId, stalledIssueId), eq(heartbeatRuns.nativeIssueId, stalledIssueId),
      sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${stalledIssueId}`));
  if (!transientStreak && (await db.select({ id: heartbeatRuns.id }).from(heartbeatRuns)
    .where(and(taskRuns, inArray(heartbeatRuns.status, ["queued", "running"]))).limit(1)).length > 0) {
    return { kind: "resolved", cause: "newer_work" };
  }
  if (source && (await db.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(and(taskRuns,
    eq(heartbeatRuns.agentId, source.agentId), eq(heartbeatRuns.status, "succeeded"),
    ne(heartbeatRuns.id, source.id), gt(heartbeatRuns.createdAt, source.createdAt),
  )).limit(1)).length > 0) return { kind: "resolved", cause: "newer_success" };
  // A later notice for the same task reports its current episode.
  if (!transientStreak && (await db.select({ id: agentWakeupRequests.id }).from(agentWakeupRequests).where(and(
    eq(agentWakeupRequests.companyId, wake.companyId), eq(agentWakeupRequests.agentId, wake.agentId),
    ne(agentWakeupRequests.id, wake.id), eq(agentWakeupRequests.requestedByActorType, "system"),
    eq(agentWakeupRequests.requestedByActorId, WORKER_TASK_STALLED_WAKE_REASON),
    sql`${agentWakeupRequests.payload}->>'stalledIssueId' = ${stalledIssueId}`,
    gt(agentWakeupRequests.requestedAt, wake.requestedAt),
  )).limit(1)).length > 0) return { kind: "resolved", cause: "newer_notice" };
  return { kind: "deliver" };
}

/** Settles a resolved notice wake. Its comment stays as history. */
export async function settleResolvedWorkerStallNotice(db: Db, wake: Pick<StallNoticeWake, "id" | "companyId" | "agentId">,
  cause: string, now = new Date()) {
  const rows = await db.update(agentWakeupRequests).set({
    status: "skipped", error: WORKER_STALL_RESOLVED, finishedAt: now, updatedAt: now,
    payload: sql`coalesce(${agentWakeupRequests.payload}, '{}'::jsonb) || ${JSON.stringify({
      workerStallResolution: { cause, checkedAt: now.toISOString() } })}::jsonb`,
  }).where(and(eq(agentWakeupRequests.companyId, wake.companyId), eq(agentWakeupRequests.id, wake.id),
    eq(agentWakeupRequests.status, "deferred_issue_execution"))).returning({ id: agentWakeupRequests.id });
  if (rows.length === 0) return false;
  await notifyStrandedAgentStatus(db, { companyId: wake.companyId, agentId: wake.agentId });
  await notifyChatInboundWakeNotices(db, { companyId: wake.companyId });
  logger.info({ requestId: wake.id, cause }, "worker stall notice settled before delivery");
  return true;
}
