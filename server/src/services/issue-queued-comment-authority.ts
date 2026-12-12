import { commentNotSuperseded } from "../lib/issue-comment-input.js";
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { agentWakeupRequests, heartbeatRuns, issueComments, type Db } from "@paperclipai/db";
import { isUuidLike } from "@paperclipai/shared";
import { parseObject } from "../adapters/utils.js";
import { queuedCommentIdsFromRunContext } from "./issue-queued-comment-queue.js";
import { noRetainedExecutionPredicate } from "./pre-dispatch-execution-evidence.js";
import { buildExecutionContinuation } from "./execution-continuation.js";
import { recordedUserStop, runStopPresentationJson, userStopBoundaryAt } from "./run-cancellation.js";
import { runCommentIds } from "../lib/queued-comment-context.js";
import { readOwnerRetryInput } from "./owner-retry-input.js";

const readNonEmptyString = (value: unknown) => typeof value === "string" && value.trim() ? value : null;

export { runCommentIds } from "../lib/queued-comment-context.js";

/** Queue wakes this carrier delivers: its own wake plus adopted source wakes. */
function carrierQueueIds(run: Pick<typeof heartbeatRuns.$inferSelect, "wakeupRequestId" | "contextSnapshot">) {
  const sources = parseObject(run.contextSnapshot).queuedCommentSourceWakeIds;
  return new Set([run.wakeupRequestId, ...(Array.isArray(sources) ? sources : [])]
    .filter((id): id is string => typeof id === "string" && isUuidLike(id)));
}

/** A terminal run releases resources, but cannot revive input cancelled by Stop.
 * Page only relevant Stop records; a delayed final save must not hide a newer
 * Stop request. Explicit continuations prove their own later authorization.
 * An "interrupt and send" stop is the user's request to deliver one saved
 * queue, so it never bounds the carrier of that same queue (HOM-411).
 * It still bounds every other carrier, and a later Owner Stop bounds this one. */
async function inputPostdatesUserStop(db: Db, run: typeof heartbeatRuns.$inferSelect,
  issueId: string, context: Record<string, unknown>, at?: Date) {
  const ids = [...runCommentIds(context)].filter(isUuidLike);
  if (!ids.length) return null;
  const ownQueues = carrierQueueIds(run);
  const [latest] = await db.select({ createdAt: issueComments.createdAt }).from(issueComments).where(and(
    eq(issueComments.companyId, run.companyId), eq(issueComments.issueId, issueId),
    inArray(issueComments.id, ids), isNull(issueComments.deletedAt), commentNotSuperseded(),
  )).orderBy(desc(issueComments.createdAt)).limit(1);
  if (!latest) return null;
  let before: { id: string; finishedAt: Date } | null = null;
  for (;;) {
    const stops: Array<Pick<typeof heartbeatRuns.$inferSelect, "id" | "status" | "finishedAt" | "resultJson">
      & { interruptQueueId: string | null }> = await db.select({ id: heartbeatRuns.id, status: heartbeatRuns.status,
      finishedAt: heartbeatRuns.finishedAt, resultJson: runStopPresentationJson(heartbeatRuns.resultJson),
      interruptQueueId: sql<string | null>`${heartbeatRuns.resultJson}->>'queuedCommentInterruptQueueId'`,
    }).from(heartbeatRuns).where(and(
      eq(heartbeatRuns.companyId, run.companyId), eq(heartbeatRuns.agentId, run.agentId),
      or(eq(heartbeatRuns.issueId, issueId), eq(heartbeatRuns.nativeIssueId, issueId),
        sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${issueId}`),
      inArray(heartbeatRuns.status, ["cancelled", "failed"]), gte(heartbeatRuns.finishedAt, latest.createdAt),
      sql`${heartbeatRuns.resultJson}->'cancellation'->'initiator'->>'type' = 'user'`,
      inArray(sql<string>`${heartbeatRuns.resultJson}->'cancellation'->>'source'`, ["operator", "queued_message"]),
      before ? or(lt(heartbeatRuns.finishedAt, before.finishedAt),
        and(eq(heartbeatRuns.finishedAt, before.finishedAt), lt(heartbeatRuns.id, before.id))) : undefined,
    )).orderBy(desc(heartbeatRuns.finishedAt), desc(heartbeatRuns.id)).limit(32);
    for (const stopped of stops) {
      const stop = recordedUserStop(stopped);
      if (stop?.source === "queued_message" && stopped.interruptQueueId && ownQueues.has(stopped.interruptQueueId)) continue;
      const boundary = userStopBoundaryAt(stopped);
      if (stop && boundary && (!at || boundary <= at) && boundary >= latest.createdAt) return false;
    }
    if (stops.length < 32) return true;
    const last = stops[stops.length - 1]!;
    before = { id: last.id, finishedAt: last.finishedAt! };
  }
}

export type QueuedInputAuthority =
  | { state: "invalid"; reason: string }
  | { state: "verified" | "unknown"; reason: string };

/** Missing receipts are unknown under liveness-first. Only persisted scope,
 * deletion or Owner Stop evidence can prove input invalid. This read-only
 * classifier is shared by queue admission, dispatch and historical replay.
 * Only historical replay supplies an `at` cutoff; every persisted Owner Stop
 * is authoritative at runtime, including when host clocks differ. */
export async function readQueuedRunInputInvalidity(db: Db, run: typeof heartbeatRuns.$inferSelect,
  issueId: string, at?: Date): Promise<Extract<QueuedInputAuthority, { state: "invalid" }> | null> {
  const context = parseObject(run.contextSnapshot);
  const invalid = (reason: string) => ({ state: "invalid" as const, reason });
  if ([run.issueId, run.nativeIssueId, readNonEmptyString(context.issueId)]
    .some(id => id !== null && id !== issueId)) return invalid("run_issue_mismatch");
  const sourceIds = Array.isArray(context.queuedCommentSourceWakeIds)
    ? context.queuedCommentSourceWakeIds.filter((id): id is string => typeof id === "string" && isUuidLike(id)) : [];
  const wakeIds = [...new Set([...(run.wakeupRequestId ? [run.wakeupRequestId] : []), ...sourceIds])];
  const wakes = wakeIds.length ? await db.select({ id: agentWakeupRequests.id, companyId: agentWakeupRequests.companyId,
    agentId: agentWakeupRequests.agentId, runId: agentWakeupRequests.runId,
    issueId: sql<string | null>`${agentWakeupRequests.payload}->>'issueId'`,
  }).from(agentWakeupRequests).where(or(inArray(agentWakeupRequests.id, wakeIds),
    and(eq(agentWakeupRequests.status, "coalesced"), or(eq(agentWakeupRequests.runId, run.id),
      inArray(sql<string>`${agentWakeupRequests.payload}->>'coalescedIntoWakeupRequestId'`, wakeIds))),
  )) : [];
  for (const wake of wakes) {
    if (wake.companyId !== run.companyId) return invalid("wake_company_mismatch");
    if (wake.agentId !== run.agentId) return invalid("wake_agent_mismatch");
    // Source receipts describe provenance, including earlier retry runs. Only
    // the primary wake claims to be this carrier's current run binding.
    if (wake.id === run.wakeupRequestId && wake.runId !== null && wake.runId !== run.id)
      return invalid("wake_run_mismatch");
    const wakeIssueId = readNonEmptyString(wake.issueId);
    if (wakeIssueId && wakeIssueId !== issueId) return invalid("wake_issue_mismatch");
  }
  const ids = [...runCommentIds(context)].filter(isUuidLike);
  const comments = ids.length ? await db.select({ companyId: issueComments.companyId,
    issueId: issueComments.issueId, deletedAt: issueComments.deletedAt, replacedByCommentId: sql<string | null>`${issueComments.metadata}->>'replacedByCommentId'` }).from(issueComments)
    .where(inArray(issueComments.id, ids)) : [];
  for (const comment of comments) {
    if (comment.companyId !== run.companyId) return invalid("comment_company_mismatch");
    if (comment.issueId !== issueId) return invalid("comment_issue_mismatch");
    if (comment.deletedAt) return invalid("comment_deleted");
    if (comment.replacedByCommentId) return invalid("comment_superseded");
  }
  if (context.ownerRetryStoppedInput) {
    const retryInput = typeof context.taskRetryRequestId === "string" ? await readOwnerRetryInput(db, {
      companyId: run.companyId, issueId, agentId: run.agentId, requestId: context.taskRetryRequestId, runId: run.id,
    }) : null;
    for (const id of ids) {
      if (retryInput?.commentIds.includes(id)) continue;
      if (await inputPostdatesUserStop(db, run, issueId, { wakeCommentIds: [id] }, at) === false)
        return invalid("input_before_owner_stop");
    }
    return null;
  }
  if (ids.length && await inputPostdatesUserStop(db, run, issueId, context, at) === false) {
    const explicit = parseObject(context.explicitUserContinuation);
    if (typeof explicit.previousRunId !== "string" || !isUuidLike(explicit.previousRunId))
      return invalid("input_before_owner_stop");
    try {
      await buildExecutionContinuation({ db, companyId: run.companyId, issueId, agentId: run.agentId,
        runId: run.id, context, summary: null, exposeLowTrustRaw: false });
    } catch (error) {
      if (error instanceof Error && ["continuation_user_authorization_missing", "continuation_source_context_missing",
        "continuation_task_ownership_changed"].includes(error.message)) return invalid("input_before_owner_stop");
      throw error;
    }
  }
  return null;
}

export async function readQueuedRunInputAuthority(db: Db, run: typeof heartbeatRuns.$inferSelect,
  issueId: string, at?: Date): Promise<QueuedInputAuthority> {
  const invalid = await readQueuedRunInputInvalidity(db, run, issueId, at);
  if (invalid) return invalid;
  if (!runCommentIds(parseObject(run.contextSnapshot)).size) return { state: "verified", reason: "no_comment_input" };
  const proof = await readQueuedCommentInputReceipts(db, run, issueId,
    { requireUnstarted: false, mode: "ordinary_input", lockReceipts: false });
  return proof && proof.commentIds.every(id => proof.receipts.has(id))
    ? { state: "verified", reason: "matching_saved_receipts" }
    : { state: "unknown", reason: "matching_saved_receipts_unavailable" };
}

/** Strict receipt proof for recovery of independently saved human input.
 * A missing proof is unknown at ordinary admission, not invalid. Recovery
 * callers hold issue/run locks before moving input to another carrier. */
export async function readQueuedCommentInputReceipts(tx: Db, run: Pick<typeof heartbeatRuns.$inferSelect,
  "id" | "companyId" | "agentId" | "wakeupRequestId" | "contextSnapshot">, issueId: string,
  { requireUnstarted = true, mode = "saved_user_input", lockReceipts = true }: {
    requireUnstarted?: boolean; mode?: "saved_user_input" | "ordinary_input"; lockReceipts?: boolean;
  } = {}) {
  if (!run.wakeupRequestId) return null;
  if (requireUnstarted) {
    const [unstarted] = await tx.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(and(
      eq(heartbeatRuns.companyId, run.companyId), eq(heartbeatRuns.id, run.id), noRetainedExecutionPredicate(),
    ));
    if (!unstarted) return null;
  }
  const context = parseObject(run.contextSnapshot), commentId = readNonEmptyString(context.wakeCommentId) ?? readNonEmptyString(context.commentId);
  const commentIds = queuedCommentIdsFromRunContext(context);
  if (!commentId || !commentIds.includes(commentId) || commentIds.some(id => !isUuidLike(id))) return null;
  const wakeQuery = tx.select().from(agentWakeupRequests).where(and(
    eq(agentWakeupRequests.companyId, run.companyId), eq(agentWakeupRequests.agentId, run.agentId),
    eq(agentWakeupRequests.id, run.wakeupRequestId), eq(agentWakeupRequests.runId, run.id),
    inArray(agentWakeupRequests.status, ["queued", "claimed"]),
  ));
  const [wake] = await (lockReceipts ? wakeQuery.for("update") : wakeQuery);
  const payload = parseObject(wake?.payload);
  // Interaction answers (question cards) record the answer comment as wakeCommentId.
  const originalCommentId = readNonEmptyString(payload.commentId) ?? readNonEmptyString(payload.wakeCommentId);
  if (!wake || payload.issueId !== issueId ||
      (originalCommentId !== null && !commentIds.includes(originalCommentId))) return null;
  const comments = await tx.select().from(issueComments).where(and(
    eq(issueComments.companyId, run.companyId), eq(issueComments.issueId, issueId),
    inArray(issueComments.id, commentIds), sql`${issueComments.deletedAt} is null`, commentNotSuperseded(),
    or(and(eq(issueComments.authorType, "user"), isNull(issueComments.createdByRunId)),
      mode === "ordinary_input" ? and(eq(issueComments.authorType, "agent"),
        or(isNull(issueComments.createdByRunId), sql`exists (select 1 from ${heartbeatRuns} source
          where source.id = ${issueComments.createdByRunId} and source.company_id = ${run.companyId}
            and source.agent_id = ${issueComments.authorAgentId})`)) : undefined),
  ));
  const author = (comment: typeof issueComments.$inferSelect) => comment.authorType === "user"
    ? { type: "user", id: comment.authorUserId } : { type: "agent", id: comment.authorAgentId };
  const usableComments = comments.filter(comment => comment.body.trim() && author(comment).id);
  const sourceIds = context.queuedCommentSourceWakeIds;
  if (sourceIds !== undefined && (!Array.isArray(sourceIds) || sourceIds.some(id => typeof id !== "string" || !isUuidLike(id)))) return null;
  const sourceWakeIds = Array.isArray(sourceIds) ? [...new Set(sourceIds as string[])] : [];
  const adoptedQuery = tx.select().from(agentWakeupRequests).where(and(
    eq(agentWakeupRequests.companyId, run.companyId), eq(agentWakeupRequests.agentId, run.agentId),
    eq(agentWakeupRequests.runId, run.id), eq(agentWakeupRequests.status, "coalesced"),
    inArray(agentWakeupRequests.id, sourceWakeIds),
    sql`${agentWakeupRequests.payload} ->> 'issueId' = ${issueId}`,
  ));
  const adopted = sourceWakeIds.length ? await (lockReceipts ? adoptedQuery.for("update") : adoptedQuery) : [];
  if (adopted.length !== sourceWakeIds.length) return null;
  const mergeTargets = [wake.id, ...adopted.map(receipt => receipt.id)];
  const coalescedQuery = tx.select().from(agentWakeupRequests).where(and(
    eq(agentWakeupRequests.companyId, run.companyId), eq(agentWakeupRequests.agentId, run.agentId),
    eq(agentWakeupRequests.status, "coalesced"),
    inArray(agentWakeupRequests.requestedByActorType, mode === "ordinary_input" ? ["user", "agent"] : ["user"]),
    sql`${agentWakeupRequests.payload} ->> 'issueId' = ${issueId}`,
    or(and(eq(agentWakeupRequests.runId, run.id), eq(agentWakeupRequests.reason, "issue_execution_same_name")),
      and(or(isNull(agentWakeupRequests.runId), eq(agentWakeupRequests.runId, run.id)),
        inArray(sql<string>`${agentWakeupRequests.payload}->>'coalescedIntoWakeupRequestId'`, mergeTargets))),
  ));
  const coalesced = await (lockReceipts ? coalescedQuery.for("update") : coalescedQuery);
  const authors = new Map(usableComments.map(comment => [comment.id, author(comment)]));
  const receipts = new Map([wake, ...adopted, ...coalesced].flatMap(receipt => {
    const recordedPayload = parseObject(receipt.payload), actorId = readNonEmptyString(receipt.requestedByActorId);
    const recordedCommentId = readNonEmptyString(recordedPayload.commentId) ?? readNonEmptyString(recordedPayload.wakeCommentId);
    const commentAuthor = recordedCommentId ? authors.get(recordedCommentId) : undefined;
    return recordedPayload.issueId === issueId && actorId && recordedCommentId &&
      commentAuthor?.type === receipt.requestedByActorType && commentAuthor.id === actorId
        ? [[recordedCommentId, receipt] as const] : [];
  }));
  return { wake, payload, context, commentIds, receipts };
}

/** Preserve only independently authorized human input when cancelling an invalid
 * unstarted carrier. Normal admission rechecks Stop, membership and other gates. */
export async function readValidCarrierInputsForRecovery(db: Db, run: typeof heartbeatRuns.$inferSelect,
  issueId: string) {
  const proof = await readQueuedCommentInputReceipts(db, run, issueId);
  if (!proof) return [];
  const saved = [];
  const context = parseObject(run.contextSnapshot);
  const retryInput = context.ownerRetryStoppedInput && typeof context.taskRetryRequestId === "string"
    ? await readOwnerRetryInput(db, { companyId: run.companyId, issueId, agentId: run.agentId,
      requestId: context.taskRetryRequestId, runId: run.id }) : null;
  for (const [commentId, receipt] of proof.receipts) {
    if (receipt.requestedByActorType !== "user" ||
        (!retryInput?.commentIds.includes(commentId) &&
          !await inputPostdatesUserStop(db, run, issueId, { wakeCommentIds: [commentId] }))) continue;
    saved.push({ commentId, receipt });
  }
  return saved;
}
