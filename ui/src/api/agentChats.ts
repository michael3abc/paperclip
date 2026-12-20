import type { Issue } from "@paperclipai/shared";
import { api } from "./client";
export type ChatSelection = { model: string; provider: "codex" | "claude"; effort: string; serviceTier: "standard" | "fast" };
export type ChatModel = { revision: string; selection: ChatSelection | null };

export const agentChatsApi = {
  saveModel: (companyId: string, agentId: string, slot: number,
    body: { issueId: string; revision: string | null; selection: ChatSelection | null }) =>
    api.patch<ChatModel>(`/companies/${companyId}/chats/${agentId}/${slot}/model`, body),
  startOnboarding: (companyId: string, agentRef: string) => api.post<Issue>(
    `/companies/${companyId}/chats/${encodeURIComponent(agentRef)}/onboarding`, {},
  ),
  greet: (companyId: string, agentRef: string) => api.post<{ started: boolean; runId: string | null }>(
    `/companies/${companyId}/chats/${encodeURIComponent(agentRef)}/onboarding/greeting`, {},
  ),
  close: (companyId: string, agentRef: string, slot: number) => api.post<Issue>(
    `/companies/${companyId}/chats/${encodeURIComponent(agentRef)}/${slot}/close`, {},
  ),
  list: (companyId: string) => api.get<Issue[]>(`/companies/${companyId}/chats`),
  get: (companyId: string, agentRef: string, slot = 1) =>
    api.get<Issue | null>(
      `/companies/${companyId}/chats/${encodeURIComponent(agentRef)}${slot === 1 ? "" : `/${slot}`}`,
    ),
  ensure: (companyId: string, agentRef: string, slot = 1, selection?: ChatSelection) =>
    api.post<Issue>(
      `/companies/${companyId}/chats/${encodeURIComponent(agentRef)}${slot === 1 ? "" : `/${slot}`}`,
      selection ? { selection } : {},
    ),
};
