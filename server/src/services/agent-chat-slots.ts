import { and, eq, inArray, or, sql } from "drizzle-orm";
import { companies, heartbeatRuns, issues, type Db } from "@paperclipai/db";
import { deriveDefaultIssueScope } from "@paperclipai/shared";
import { conflict, notFound } from "../errors.js";
import { conversationsWithLiveChildTasks } from "./agent-chat-live-tasks.js";
import type { AuthorizationActor } from "./authorization.js";
import { persistActivity, publishActivity } from "./activity-log.js";

/** Shared by list presentation and the authoritative close transaction. */
export async function conversationCloseReasons(db: Db, companyId: string, actor: AuthorizationActor,
  chats: ReadonlyArray<{ id: string; conversationAgentId?: string | null; conversationSlot?: number }>) {
  const candidates = chats.filter(chat => (chat.conversationSlot ?? 1) > 1);
  const result = new Map<string, string>();
  if (!candidates.length) return result;
  const ids = candidates.map(chat => chat.id);
  const [runs, unfinished] = await Promise.all([
    db.select({ issueId: heartbeatRuns.issueId, contextIssueId: sql<string | null>`${heartbeatRuns.contextSnapshot}->>'issueId'` }).from(heartbeatRuns).where(and(
      eq(heartbeatRuns.companyId, companyId), inArray(heartbeatRuns.status, ["queued", "running", "scheduled_retry"]),
      or(inArray(heartbeatRuns.issueId, ids), sql`${heartbeatRuns.contextSnapshot}->>'issueId' in (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`),
    )),
    conversationsWithLiveChildTasks(db, companyId, actor, candidates, true),
  ]);
  for (const id of unfinished) result.set(id, "此 Chat 交辦的 task 尚未結束，請先完成或取消 task。");
  for (const run of runs) {
    const id = run.issueId ?? run.contextIssueId;
    if (typeof id === "string" && ids.includes(id)) result.set(id, "此 Chat 有排隊或執行中的 run，請先按 Stop。");
  }
  return result;
}

export async function closeAgentConversation(db: Db, companyId: string, agentId: string, userId: string, slot: number, actor: AuthorizationActor) {
  if (slot === 1) throw conflict("Chat 1 是預設 Chat，不能關閉。");
  const { issue, publication } = await db.transaction(async tx => {
    // Match create's company/privacy/identity order; keep identity intact until every check passed.
    await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for("no key update");
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`issue-privacy-tree:${companyId}`}, 0))`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`conversation:${companyId}:${agentId}:${userId}`}, 0))`);
    const [current] = await tx.select().from(issues).where(and(eq(issues.companyId, companyId),
      eq(issues.conversationAgentId, agentId), eq(issues.conversationUserId, userId), eq(issues.conversationSlot, slot))).for("no key update");
    if (!current) throw notFound("Chat not found");
    const reasons = await conversationCloseReasons(tx as unknown as Db, companyId, actor, [current]);
    if (reasons.has(current.id)) throw conflict(reasons.get(current.id)!);
    const [issue] = await tx.update(issues).set({ conversationAgentId: null, conversationUserId: null, conversationState: null,
      scope: deriveDefaultIssueScope({ ...current, scope: null, conversationAgentId: null }),
      status: "done", completedAt: new Date(), updatedAt: new Date() }).where(eq(issues.id, current.id)).returning();
    const saved = await persistActivity(tx as unknown as Db, { companyId, actorType: "user", actorId: userId,
      action: "issue.conversation_closed", entityType: "issue", entityId: current.id, details: { agentId, conversationSlot: slot } });
    return { issue, publication: saved.publication };
  });
  publishActivity(publication);
  return issue;
}
