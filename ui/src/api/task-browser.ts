import type { TaskBrowserControl, TaskBrowserStatus, TaskBrowserViewerTicket } from "@paperclipai/shared";
import { api } from "./client";

const base = (issueId: string) => `/issues/${encodeURIComponent(issueId)}/browser-session`;
export const taskBrowserApi = {
  status: (issueId: string) => api.get<TaskBrowserStatus>(base(issueId), { cache: "no-store" }),
  ticket: (issueId: string) => api.post<TaskBrowserViewerTicket>(`${base(issueId)}/viewer-ticket`, {}),
  control: (issueId: string, body: TaskBrowserControl) => api.post<{ ok: true }>(`${base(issueId)}/control`, body),
  close: (issueId: string) => api.delete<{ ok: true }>(base(issueId)),
};
