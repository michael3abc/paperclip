import { taskBrowserStatusSchema, type TaskBrowserControl, type TaskBrowserViewerTicket } from "@paperclipai/shared";
import { api } from "./client";

const base = (issueId: string) => `/issues/${encodeURIComponent(issueId)}/browser-session`;
export const taskBrowserApi = {
  status: (issueId: string) => api.get<unknown>(base(issueId), { cache: "no-store" }).then(data => taskBrowserStatusSchema.parse(data)),
  open: (issueId: string) => api.post<unknown>(base(issueId), {}).then(data => taskBrowserStatusSchema.parse(data)),
  ticket: (issueId: string) => api.post<TaskBrowserViewerTicket>(`${base(issueId)}/viewer-ticket`, {}),
  control: (issueId: string, body: TaskBrowserControl) => api.post<{ ok: true }>(`${base(issueId)}/control`, body),
  close: (issueId: string) => api.delete<{ ok: true }>(base(issueId)),
};
