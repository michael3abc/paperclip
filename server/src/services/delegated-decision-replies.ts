import type { AskUserQuestionsPayload, RequestItemVerdictsPayload } from "@paperclipai/shared";

/** HTTP carriers for the original decision. Templates do not confer authority. */
export function delegatedDecisionReplyTemplates(input: {
  kind: "interaction" | "approval";
  requestId: string;
  revision: string;
  issueId?: string;
  interactionKind?: string;
  payload: unknown;
}) {
  const body = { delegationRevision: input.revision };
  const template = (path: string, reasonField: string, extra: Record<string, unknown> = {}) => ({
    method: "POST" as const, path, reasonField,
    body: { ...body, [reasonField]: "<non-empty evidence-linked reason, at most 4000 characters>", ...extra },
  });
  if (input.kind === "approval") {
    return ["approve", "reject"].map(action => template(`/api/approvals/${input.requestId}/${action}`, "decisionNote"));
  }
  const path = `/api/issues/${input.issueId}/interactions/${input.requestId}`;
  if (input.interactionKind === "ask_user_questions") {
    const payload = input.payload as AskUserQuestionsPayload;
    // Persisted questions own the accepted IDs, including canonical text sentinels.
    const answers = payload.questions.map(question => {
      const option = question.options.find(option => !option.freeText) ?? question.options[0]!;
      return { questionId: question.id, optionIds: [option.id],
        ...(option.freeText ? { otherText: "<answer text>" } : {}) };
    });
    return [template(`${path}/respond`, "summaryMarkdown", { answers })];
  }
  if (input.interactionKind === "request_item_verdicts") {
    const payload = input.payload as RequestItemVerdictsPayload;
    return [template(`${path}/verdicts`, "reason", {
      verdicts: payload.items.map(item => ({ id: item.id, verdict: payload.verdicts?.[0] ?? "approve", reason: "<item decision reason>" })),
    })];
  }
  return ["accept", "reject"].map(action => template(`${path}/${action}`, "reason"));
}
