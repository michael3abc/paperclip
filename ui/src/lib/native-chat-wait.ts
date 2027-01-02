// The transcript owns the snapshot. Share only the waiting flag with the Tasks
// panel, never the previous turn's text or any native session data.
export const precedingTurnLabel = "Queued · Waiting for the preceding turn";
export const nativeChatWaitKey = (companyId: string, issueId: string, runId: string | undefined) =>
  ["native-chat-wait", companyId, issueId, runId] as const;
