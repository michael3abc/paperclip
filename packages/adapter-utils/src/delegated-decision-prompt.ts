/** Server-supplied decision metadata is independent of the Chat assignment. */
export function renderDelegatedDecisionPrompt(context: Record<string, unknown> | null | undefined): string {
  const value = context?.delegatedRequest;
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const request = value as Record<string, unknown>;
  if (!["interaction", "approval"].includes(String(request.kind))
    || typeof request.requestId !== "string" || typeof request.revision !== "string") return "";
  const path = `/api/agents/me/delegated-requests/${request.kind}/${encodeURIComponent(request.requestId)}`;
  return [
    "## Delegated decision pending",
    JSON.stringify(request),
    "Read the current card before deciding. The wake revision is a delivery snapshot; use the revision returned by GET.",
    "With native tools: list_delegated_requests → get_delegated_request → resolve_delegated_request or escalate_delegated_request.",
    `Without native tools: GET /api/agents/me/delegated-requests, then GET ${path}. The result includes sources and replyTemplates. Use the current helper's api command with these HTTP paths.`,
    'For ask_user_questions: POST /api/issues/:sourceIssueId/interactions/:requestId/respond with {delegationRevision, summaryMarkdown, answers:[{questionId, optionIds:["paperclip_text_answer"], otherText}]} for text, or optionIds containing the offered option IDs. summaryMarkdown is the required reason (1–4000 characters); reason is not an alias.',
    "For accept/reject: POST /api/issues/:sourceIssueId/interactions/:requestId/accept or /reject with {delegationRevision, reason}. For item verdicts use /verdicts with {delegationRevision, reason, verdicts:[{id, verdict}]}. Follow the card's replyTemplates and offered choices.",
    "For approvals: POST /api/approvals/:requestId/approve or /reject with {delegationRevision, decisionNote}. decisionNote is the required reason. Budget approvals retain their required budgetResolution.",
    `To escalate: POST ${path}/escalate with {revision, reason, humanReason?}.`,
    "Keep the original card and worker assignment. Delegation grants no general permission or authority over human-reserved actions.",
  ].join("\n\n");
}
