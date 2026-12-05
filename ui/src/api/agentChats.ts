import type { Issue } from "@paperclipai/shared";
import { api } from "./client";
export const agentChatsApi = {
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
  ensure: (companyId: string, agentRef: string, slot = 1) =>
    api.post<Issue>(
      `/companies/${companyId}/chats/${encodeURIComponent(agentRef)}${slot === 1 ? "" : `/${slot}`}`,
      {},
    ),
};
