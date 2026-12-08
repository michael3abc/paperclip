import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { heartbeatRuns, issueComments, type Db } from "@paperclipai/db";
import { commentNonDeliverySchema, type CommentNonDelivery } from "@paperclipai/shared";
import { deliveredQueuedCommentIds } from "./queued-comment-delivery.js";

/** Resolve only this readable page, never trusting client comment metadata. */
export async function withCommentNonDelivery<T extends {
  id: string; companyId: string; issueId: string; updatedAt: Date;
}>(db: Db, companyId: string, issueId: string, comments: readonly T[]): Promise<Array<T & { nonDelivery?: CommentNonDelivery }>> {
  if (!comments.length) return [];
  const rows = await db.selectDistinctOn([issueComments.id], {
    commentId: issueComments.id, runId: heartbeatRuns.id, agentId: heartbeatRuns.agentId,
    reason: sql<string>`${heartbeatRuns.resultJson}->'commentNonDelivery'->>'reason'`,
  }).from(issueComments).innerJoin(heartbeatRuns, and(
    eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.status, "cancelled"),
    or(isNull(heartbeatRuns.issueId), eq(heartbeatRuns.issueId, issueId)),
    or(isNull(heartbeatRuns.nativeIssueId), eq(heartbeatRuns.nativeIssueId, issueId)),
    sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${issueId}`,
    sql`${heartbeatRuns.resultJson}->'commentNonDelivery'->'commentIds' ? ${issueComments.id}::text`,
    sql`${heartbeatRuns.finishedAt} >= ${issueComments.updatedAt}`,
  )).where(and(eq(issueComments.companyId, companyId), eq(issueComments.issueId, issueId),
    isNull(issueComments.deletedAt), inArray(issueComments.id, comments.map(c => c.id))))
    .orderBy(issueComments.id, desc(heartbeatRuns.finishedAt), desc(heartbeatRuns.id));
  const notices = new Map<string, CommentNonDelivery>();
  for (const agentId of new Set(rows.map(row => row.agentId))) {
    const candidates = rows.filter(row => row.agentId === agentId);
    const delivered = await deliveredQueuedCommentIds(db, { companyId, issueId, agentId,
      commentIds: candidates.map(row => row.commentId) });
    for (const row of candidates) {
      if (delivered.has(row.commentId)) continue;
      const parsed = commentNonDeliverySchema.safeParse({ runId: row.runId, reason: row.reason });
      if (parsed.success) notices.set(row.commentId, parsed.data);
    }
  }
  return comments.map(comment => ({ ...comment,
    ...(comment.companyId === companyId && comment.issueId === issueId && notices.has(comment.id)
      ? { nonDelivery: notices.get(comment.id)! } : {}),
  }));
}
