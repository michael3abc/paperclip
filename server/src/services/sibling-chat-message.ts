import { and, eq, inArray } from "drizzle-orm";
import { heartbeatRuns, issueComments, issues, type Db } from "@paperclipai/db";
import { isUuidLike } from "@paperclipai/shared";
import { conflict, forbidden } from "../errors.js";
import { canActorReadIssuePrivacy } from "./authorization.js";

export type SiblingChatDelivery = {
  sourceId: string;
  sourceSlot: number;
  sourceGeneration: number;
  wake: boolean;
};

/** Only the explicit comment route may request a transfer. No client-authored
 * origin, reply text or slot number grants authority to post or wake. */
export type ChatDestination = {
  agentId: string;
  userId: string;
  generation: number;
  onInsert: (delivery: SiblingChatDelivery) => void;
};

// The privacy tree and destination are already locked by addComment.
export async function authorizeSiblingChat(
  tx: Db, sourceId: unknown, run: typeof heartbeatRuns.$inferSelect,
  target: typeof issues.$inferSelect, responsibleUserId: string | null | undefined,
): Promise<SiblingChatDelivery> {
  if (!run || run.status !== "running" || run.companyId !== target.companyId ||
      run.agentId !== target.conversationAgentId || !run.responsibleUserId ||
      run.responsibleUserId !== target.conversationUserId || responsibleUserId !== run.responsibleUserId ||
      typeof sourceId !== "string" || !isUuidLike(sourceId)) {
    throw forbidden("Chat transfers require the same active agent and conversation owner");
  }
  const [source] = await tx.select().from(issues).where(and(
    eq(issues.companyId, target.companyId), eq(issues.id, sourceId),
  )).for("share");
  if (!source || source.conversationAgentId !== run.agentId ||
      source.conversationUserId !== run.responsibleUserId || source.conversationSlot === target.conversationSlot ||
      source.assigneeAgentId !== run.agentId || target.assigneeAgentId !== run.agentId ||
      source.hiddenAt || target.hiddenAt || source.conversationState !== "active" || !target.conversationState ||
      !(await canActorReadIssuePrivacy(tx, { type: "none" }, source))) {
    throw forbidden("Only open Chats for the same person and agent can exchange messages");
  }
  const context = run.contextSnapshot ?? {};
  if (source.executionRunId !== run.id || source.conversationSessionGeneration !== context.conversationSessionGeneration) {
    throw conflict("The sending Chat is no longer on this turn");
  }
  if (context.siblingChatSourceId === target.id &&
      context.siblingChatSourceGeneration !== target.conversationSessionGeneration) {
    throw conflict("The original sender has started a new Chat session");
  }
  // An answer is visible but cannot start a ping-pong. Also inspect saved input
  // for a coalesced wake that did not retain the original delivery context.
  const ids = [context.wakeCommentId, context.commentId,
    ...(Array.isArray(context.wakeCommentIds) ? context.wakeCommentIds : [])]
    .filter((id): id is string => typeof id === "string" && isUuidLike(id));
  const [inbound] = ids.length ? await tx.select({ id: issueComments.id }).from(issueComments)
    .where(and(eq(issueComments.companyId, source.companyId), eq(issueComments.issueId, sourceId),
      eq(issueComments.authorAgentId, run.agentId), inArray(issueComments.id, ids))).limit(1) : [];
  return {
    sourceId, sourceSlot: source.conversationSlot, sourceGeneration: source.conversationSessionGeneration,
    wake: !inbound && !context.siblingChatSourceId,
  };
}
