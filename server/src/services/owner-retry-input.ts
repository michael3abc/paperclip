import { commentNotSuperseded } from "../lib/issue-comment-input.js";
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { agentWakeupRequests, heartbeatRuns, issueComments, type Db } from "@paperclipai/db";
import { z } from "zod";
import { parseObject } from "../adapters/utils.js";
import { runCommentIds } from "../lib/queued-comment-context.js";
import { recordedUserStop, runStopPresentationJson, userStopBoundaryAt } from "./run-cancellation.js";
import { deliveredQueuedCommentIds } from "./queued-comment-delivery.js";

export const ownerRetryInputSchema = z.object({
  stopRunId: z.string().uuid(), commentIds: z.array(z.string().uuid()).min(1),
});
type Scope = { companyId: string; issueId: string; agentId: string };
const runScope = (scope: Scope) => and(eq(heartbeatRuns.companyId, scope.companyId),
  eq(heartbeatRuns.agentId, scope.agentId),
  or(eq(heartbeatRuns.issueId, scope.issueId), eq(heartbeatRuns.nativeIssueId, scope.issueId),
    sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${scope.issueId}`));

/** Read only the exact stopped source (or its rejected Retry ancestry).
 * The caller owns the issue lock. No thread-wide search can revive old input. */
export async function selectOwnerRetryInput(db: Db, scope: Scope & { sourceRunId: string; actorId: string; excludeRunId?: string }) {
  const visited = new Set<string>();
  let id: string | null = scope.sourceRunId;
  let stopped: typeof heartbeatRuns.$inferSelect | undefined;
  const candidates = new Set<string>();
  while (id && !visited.has(id)) {
    visited.add(id);
    const [run] = await db.select().from(heartbeatRuns).where(and(runScope(scope), eq(heartbeatRuns.id, id)));
    if (!run) return null;
    // All non-null task bindings must agree, including legacy context bindings.
    const context = parseObject(run.contextSnapshot);
    if ([run.issueId, run.nativeIssueId, context.issueId].some(value => value != null && value !== scope.issueId)) return null;
    if (!recordedUserStop(run) && !(run.status === "cancelled" && !run.startedAt &&
      parseObject(run.resultJson?.commentNonDelivery).reason === "input_before_owner_stop")) return null;
    for (const commentId of runCommentIds(context)) if (z.string().uuid().safeParse(commentId).success) candidates.add(commentId);
    if (recordedUserStop(run)) { stopped = run; break; }
    id = run.retryOfRunId ?? (typeof context.previousRunId === "string" ? context.previousRunId : null);
  }
  if (!stopped || !candidates.size) return null;
  const boundary = userStopBoundaryAt(stopped);
  if (!boundary) return null;
  const comments = await db.select({ id: issueComments.id, createdAt: issueComments.createdAt }).from(issueComments).where(and(
    eq(issueComments.companyId, scope.companyId), eq(issueComments.issueId, scope.issueId),
    inArray(issueComments.id, [...candidates]), eq(issueComments.authorType, "user"),
    eq(issueComments.authorUserId, scope.actorId), isNull(issueComments.createdByRunId), isNull(issueComments.deletedAt), commentNotSuperseded(),
    lt(issueComments.createdAt, boundary), sql`length(trim(${issueComments.body})) > 0`,
  ));
  if (!comments.length) return null;
  const oldest = new Date(Math.min(...comments.map(comment => comment.createdAt.getTime())));
  const otherStops: Date[] = [];
  let before: { id: string; finishedAt: Date } | null = null;
  for (;;) {
    const rows: Array<Pick<typeof heartbeatRuns.$inferSelect, "id" | "status" | "finishedAt" | "resultJson">> = await db.select({
      id: heartbeatRuns.id, status: heartbeatRuns.status, finishedAt: heartbeatRuns.finishedAt,
      resultJson: runStopPresentationJson(heartbeatRuns.resultJson),
    }).from(heartbeatRuns).where(and(runScope(scope), inArray(heartbeatRuns.status, ["cancelled", "failed"]),
      gte(heartbeatRuns.finishedAt, oldest), sql`${heartbeatRuns.resultJson}->'cancellation'->'initiator'->>'type' = 'user'`,
      before ? or(lt(heartbeatRuns.finishedAt, before.finishedAt),
        and(eq(heartbeatRuns.finishedAt, before.finishedAt), lt(heartbeatRuns.id, before.id))) : undefined,
    )).orderBy(desc(heartbeatRuns.finishedAt), desc(heartbeatRuns.id)).limit(32);
    for (const row of rows) {
      if (row.id === stopped.id || !recordedUserStop(row)) continue;
      const at = userStopBoundaryAt(row);
      if (at) otherStops.push(at);
    }
    if (rows.length < 32) break;
    const last = rows[rows.length - 1]!;
    before = { id: last.id, finishedAt: last.finishedAt! };
  }
  // A later Stop revokes this click; an earlier Stop excludes older messages.
  if (otherStops.some(at => at >= boundary)) return null;
  const delivered = await deliveredQueuedCommentIds(db, { ...scope, commentIds: comments.map(c => c.id), ignoreRevision: true, excludeRunId: scope.excludeRunId });
  const commentIds = comments.filter(c => !delivered.has(c.id) && !otherStops.some(at => at >= c.createdAt)).map(c => c.id);
  return commentIds.length ? { stopRunId: stopped.id, commentIds } : null;
}

/** A durable, newly-created human Retry intent is the sole exception. Queue
 * admission and dispatch re-read authors, deletion, Stop and delivery evidence. */
export async function readOwnerRetryInput(db: Db, scope: Scope & { requestId: string; runId?: string }) {
  if (!z.string().uuid().safeParse(scope.requestId).success) return null;
  const [wake] = await db.select().from(agentWakeupRequests).where(and(
    eq(agentWakeupRequests.id, scope.requestId), eq(agentWakeupRequests.companyId, scope.companyId),
    eq(agentWakeupRequests.agentId, scope.agentId), eq(agentWakeupRequests.reason, "task_retry"),
    eq(agentWakeupRequests.requestedByActorType, "user"),
    eq(agentWakeupRequests.status, scope.runId ? "coalesced" : "deferred_issue_execution"),
    scope.runId ? eq(agentWakeupRequests.runId, scope.runId) : isNull(agentWakeupRequests.runId),
    sql`${agentWakeupRequests.payload}->>'issueId' = ${scope.issueId}`,
  ));
  const intent = parseObject(wake?.payload?.taskRetry);
  const saved = ownerRetryInputSchema.safeParse(intent.ownerStoppedInput);
  if (!wake || !wake.idempotencyKey?.startsWith("task-retry:") || !saved.success || intent.schema !== "paperclip.task-retry.v1" || intent.generationId !== wake.id ||
      intent.actorId !== wake.requestedByActorId || !wake.requestedByActorId || intent.initiatedBy || intent.canonicalIntentId ||
      typeof intent.sourceRunId !== "string" || !z.string().uuid().safeParse(intent.sourceRunId).success) return null;
  const current = await selectOwnerRetryInput(db, { ...scope, sourceRunId: intent.sourceRunId, actorId: wake.requestedByActorId, excludeRunId: scope.runId });
  if (!current || current.stopRunId !== saved.data.stopRunId) return null;
  const commentIds = current.commentIds.filter(id => saved.data.commentIds.includes(id));
  return commentIds.length ? { ...current, commentIds } : null;
}
