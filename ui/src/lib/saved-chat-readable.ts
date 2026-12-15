/**
 * HOM-1534: progressive first reveal for a saved Agent Chat.
 *
 * A conversation whose own saved comments already hold readable text shows them
 * as soon as its core history is ready. The supplementary reads (pending
 * questions, decision receipts, task handoffs and the per-comment run
 * summaries) keep their original queries and merge in when they return. A
 * response that has not returned, or failed, is never read as "nothing there":
 * errors stay visible with Retry in the thread.
 *
 * Without a confirmed readable comment for this exact company and Chat, the
 * caller keeps the original wait.
 */
export interface SavedChatComment {
  issueId?: string | null;
  companyId?: string | null;
  body?: string | null;
  clientStatus?: unknown;
  queueState?: unknown;
}

export function hasReadableSavedMessages(
  comments: readonly SavedChatComment[] | null | undefined,
  scope: { issueId: string | null | undefined; companyId?: string | null; conversationMode?: boolean },
): boolean {
  if (!scope.conversationMode || !scope.issueId || !comments?.length) return false;
  return comments.some((comment) =>
    comment.issueId === scope.issueId &&
    (!scope.companyId || comment.companyId === scope.companyId) &&
    // Optimistic and queued rows are not saved history.
    !comment.clientStatus && !comment.queueState &&
    typeof comment.body === "string" && comment.body.trim().length > 0,
  );
}
