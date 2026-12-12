import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { agentWakeupRequests, heartbeatRunEvents, heartbeatRuns, issueAttachments, issueComments, issues, issueThreadInteractions, type Db } from "@paperclipai/db";
import type { EditResendIssueComment, IssueComment } from "@paperclipai/shared";
import { conflict, forbidden, HttpError, notFound } from "../errors.js";
import { runCommentIds } from "../lib/queued-comment-context.js";
import type { heartbeatService } from "./heartbeat.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { issueService } from "./issues.js";
import { logger } from "../middleware/logger.js";
import { recordedUserStop, userStopBoundaryAt } from "./run-cancellation.js";
import { firstTurnClaimedCommentIds } from "./native-runtime/first-turn-queued-input.js";
import { TASK_HISTORY_READ_EVENT } from "./queued-comment-delivery.js";
import { sessionBridgeChatBinding } from "./session-bridge-chat.js";

type IssueRow = typeof issues.$inferSelect;
type StopResult = NonNullable<Awaited<ReturnType<ReturnType<typeof heartbeatService>["cancelRun"]>>>;

export async function editResendIssueComment(
  db: Db,
  input: EditResendIssueComment & { issueId: string; companyId: string; commentId: string; userId: string },
  dependencies: {
    cancelRun: ReturnType<typeof heartbeatService>["cancelRun"];
    isQueued: (db: Db, issue: IssueRow, commentId: string) => Promise<boolean>;
  },
): Promise<IssueComment> {
  const { issueId, companyId, commentId, userId, clientRequestId, body } = input;
  const scope = and(eq(issueComments.issueId, issueId), eq(issueComments.companyId, companyId));
  const issueScope = and(eq(issues.id, issueId), eq(issues.companyId, companyId));
  const svc = issueService(db);
  const publications: ActivityPublication[] = [];
  let stopped: StopResult | null = null;
  let attemptedRunId: string | null = null;

  async function readEdit(tx: Db, lock: boolean) {
    const issueQuery = tx.select().from(issues).where(issueScope);
    const [issue] = await (lock ? issueQuery.for("update") : issueQuery);
    if (!issue) throw notFound("Issue not found");
    if (issue.conversationAgentId && issue.conversationUserId !== userId) {
      throw forbidden("Only the conversation owner can edit and resend messages");
    }

    const [receipt] = await tx.select().from(issueComments).where(and(scope,
      eq(issueComments.authorUserId, userId), eq(issueComments.clientRequestId, clientRequestId)));
    if (receipt) {
      if (receipt.metadata?.editOf !== commentId) throw conflict("Message request ID already belongs to another message");
      // Use the ordinary writer's redaction-aware idempotency check.
      const comment = await svc.addComment(issueId, body, { userId }, { clientRequestId }, tx);
      return { issue, comment, original: null };
    }

    const [original] = await tx.select().from(issueComments).where(and(scope, eq(issueComments.id, commentId)));
    if (!original) throw notFound("Comment not found");
    if (original.origin === "session_bridge_input" || (issue.conversationAgentId &&
      await sessionBridgeChatBinding(tx, companyId, issue.conversationAgentId))) {
      throw conflict("Edit this message in its linked native session");
    }
    if (original.authorUserId !== userId || original.authorAgentId || original.createdByRunId ||
        original.derivedAuthorAgentId || original.derivedCreatedByRunId ||
        (original.authorType !== null && original.authorType !== "user") || original.origin !== "comment" ||
        original.deletedAt || original.metadata?.replacedByCommentId) {
      throw conflict("Only your latest sent message can be edited");
    }

    // Include deleted human messages in the ordering fence. Removing a later
    // message does not retroactively make the preceding turn the latest one.
    const [latestHuman] = await tx.select({ id: issueComments.id }).from(issueComments).where(and(scope,
      or(eq(issueComments.authorType, "user"), isNull(issueComments.authorType)),
      sql`${issueComments.authorUserId} is not null`, isNull(issueComments.authorAgentId),
      isNull(issueComments.createdByRunId), isNull(issueComments.derivedAuthorAgentId),
      isNull(issueComments.derivedCreatedByRunId),
    )).orderBy(desc(issueComments.createdAt), desc(issueComments.id)).limit(1);
    if (latestHuman?.id !== original.id) throw conflict("A newer human message has already been posted");
    if (body.trim() === original.body.trim()) throw conflict("Change the message before resending it");
    const [answeredCard] = await tx.select({ id: issueThreadInteractions.id }).from(issueThreadInteractions).where(and(
      eq(issueThreadInteractions.companyId, companyId), eq(issueThreadInteractions.issueId, issueId),
      sql`${issueThreadInteractions.result}->>'commentId' = ${commentId}`,
    )).limit(1);
    if (answeredCard) throw conflict("A message used to answer an interaction cannot be edited");


    const [outboxWake] = issue.conversationAgentId && original.clientRequestId
      ? await tx.select({ id: agentWakeupRequests.id }).from(agentWakeupRequests).where(and(
        eq(agentWakeupRequests.companyId, companyId),
        eq(agentWakeupRequests.idempotencyKey, `conversation-comment:${original.id}`),
      )).limit(1) : [];
    if ((issue.conversationAgentId && original.clientRequestId && !outboxWake) ||
      await dependencies.isQueued(tx, issue, original.id)) {
      throw conflict("The message is still queued. Use queued message editing.", { code: "comment_still_queued" });
    }
    return { issue, original, comment: null };
  }

  try {
    const result = await db.transaction(async transaction => {
      const tx = transaction as unknown as Db;
      // Stop takes the ordinary issue/run locks in its own transaction. Hold
      // only the edit lock across Stop and recheck the target under the issue
      // lock before writing. Other edits cannot stop or replace the same input.
      const [lock] = await tx.execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${`comment-edit-resend:${issueId}`}, 0)) as acquired`);
      if (!lock?.acquired) throw conflict("Another edit is being sent. Try again.");

      const before = await readEdit(tx, false);
      if (before.comment) return before.comment;
      const agentId = before.issue.conversationAgentId ?? before.issue.assigneeAgentId;
      const issueRunId = before.issue.executionRunId ?? before.issue.checkoutRunId;
      const running = agentId ? await tx.select().from(heartbeatRuns).where(and(
        eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.agentId, agentId),
        eq(heartbeatRuns.status, "running"),
        or(eq(heartbeatRuns.issueId, issueId), eq(heartbeatRuns.nativeIssueId, issueId),
          issueRunId ? eq(heartbeatRuns.id, issueRunId) : undefined,
          sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${issueId}`),
      )) : [];
      const scopedRuns = running.filter(run => [run.issueId, run.nativeIssueId, run.contextSnapshot?.issueId]
        .every(id => id == null || id === issueId));
      let target = scopedRuns.find(run => runCommentIds(run.contextSnapshot ?? {}).has(commentId) ||
        firstTurnClaimedCommentIds(run).has(commentId));
      if (!target) {
        for (const run of scopedRuns) {
          const [delivery] = await tx.select({ id: heartbeatRunEvents.id }).from(heartbeatRunEvents).where(and(
            eq(heartbeatRunEvents.companyId, companyId), eq(heartbeatRunEvents.runId, run.id),
            or(
              and(eq(heartbeatRunEvents.eventType, TASK_HISTORY_READ_EVENT),
                sql`${heartbeatRunEvents.payload}->'comments' ? ${commentId}`),
              and(eq(heartbeatRunEvents.eventType, "item.completed"), isNotNull(heartbeatRunEvents.sourceEventId),
                sql`${heartbeatRunEvents.payload}->'prpEvent'->'payload'->>'kind' = 'steering_acknowledgement'`,
                sql`${heartbeatRunEvents.payload}->'prpEvent'->>'itemId' = ${commentId}`),
            ),
          )).limit(1);
          if (delivery) {
            target = run;
            break;
          }
        }
      }
      if (target) {
        attemptedRunId = target.id;
        const run = await dependencies.cancelRun(target.id, "Stopped to resend an edited message", {
          expectedStatus: "running",
          resultJson: { cancelledByActorType: "user", cancelledByUserId: userId },
        });
        if (run && recordedUserStop(run)?.initiator.id === userId) stopped = run;
        else if (run?.status === "running") throw conflict("The original reply could not be stopped");
        else attemptedRunId = null;
      }

      const { original, comment: existing } = await readEdit(tx, true);
      if (existing) return existing;
      if (!original) throw new Error("Missing original message after edit validation");
      const stopBoundary = stopped ? userStopBoundaryAt(stopped) : null;
      const createdAt = new Date(Math.max(Date.now(), original.createdAt.getTime() + 1, (stopBoundary?.getTime() ?? 0) + 1));
      const comment = await svc.addComment(issueId, body, { userId }, {
        authorType: "user", clientRequestId, createdAt,
        editResend: { originalCommentId: original.id, originalCreatedAt: original.createdAt, stoppedStartedRun: !!stopped?.startedAt },
      }, tx);

      const attachments = await tx.select({ id: issueAttachments.id }).from(issueAttachments).where(and(
        eq(issueAttachments.companyId, companyId), eq(issueAttachments.issueId, issueId),
        eq(issueAttachments.issueCommentId, original.id),
      )).for("update");
      const retained = attachments.filter(({ id }) => {
        const link = new RegExp(`/api/attachments/${id}/content(?=[^\\w/-]|$)`, "i");
        return !link.test(original.body) || link.test(comment.body);
      }).map(({ id }) => id);
      if (retained.length) {
        await tx.update(issueAttachments).set({ issueCommentId: comment.id, updatedAt: createdAt })
          .where(and(eq(issueAttachments.companyId, companyId), eq(issueAttachments.issueId, issueId),
            eq(issueAttachments.issueCommentId, original.id), inArray(issueAttachments.id, retained)));
      }
      await tx.update(issueComments).set({
        metadata: { version: 1, sections: [], ...original.metadata, replacedByCommentId: comment.id },
        updatedAt: createdAt,
      }).where(and(scope, eq(issueComments.id, original.id)));
      await logActivity(tx, {
        companyId, actorType: "user", actorId: userId, action: "issue.comment_edit_resent",
        entityType: "issue", entityId: issueId,
        details: { originalCommentId: original.id, commentId: comment.id, stoppedRunId: stopped?.id ?? null },
      }, publications);
      return comment;
    });

    for (const publication of publications) publishActivity(publication);
    return result;
  } catch (error) {
    if (!attemptedRunId && error instanceof HttpError) throw error;
    const details = { code: "comment_edit_resend_failed", stoppedRunId: stopped ? attemptedRunId : null,
      stopState: stopped ? "stopped" : attemptedRunId ? "unknown" : "not_requested" };
    logger.error({ errorType: error instanceof Error ? error.name : typeof error, issueId, commentId, ...details }, "Could not save edited comment");
    const reason = error instanceof HttpError ? error.message : "The edited message could not be saved.";
    const stopNotice = stopped ? " The original reply was stopped." : attemptedRunId ? " Check whether the original reply stopped." : "";
    throw new HttpError(error instanceof HttpError ? error.status : 500, reason + stopNotice, details);
  }
}
