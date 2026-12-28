import { taskBrowserProfileCatalogSchema, taskBrowserStatusSchema, type TaskBrowserControlResult, type TaskBrowserViewerTicket } from "@paperclipai/shared";
import { api, requestResponse } from "./client";

const base = (issueId: string) => `/issues/${encodeURIComponent(issueId)}/browser-session`;
export const taskBrowserApi = {
  profiles: (companyId: string) => api.get<unknown>(`/companies/${encodeURIComponent(companyId)}/task-browser/profiles`, { cache: "no-store" })
    .then(data => taskBrowserProfileCatalogSchema.parse(data)),
  // `fresh`: a read after a take must not join an older in-flight poll that predates it.
  status: (issueId: string) => api.get<unknown>(base(issueId), { cache: "no-store", fresh: true })
    .then(data => taskBrowserStatusSchema.parse(data)),
  open: (issueId: string, desktop?: string) => api.post<unknown>(base(issueId), desktop ? { desktop } : {}).then(data => taskBrowserStatusSchema.parse(data)),
  /** One single-use VNC ticket for one mounted viewer; `viewerId` stays the same across its reconnects (HOM-1173). */
  ticket: (issueId: string, viewerId: string) =>
    api.post<TaskBrowserViewerTicket>(`${base(issueId)}/viewer-ticket`, { viewerId }),
  /** Takes control for this connected viewer; the returned lease names this control episode. */
  take: (issueId: string, viewerId: string) =>
    api.post<TaskBrowserControlResult>(`${base(issueId)}/control`, { mode: "human", viewerId }),
  /**
   * Returns this episode's control to the agent. The server ignores a lease that is
   * no longer current. `keepalive` lets the request finish while the page unloads.
   */
  release: async (issueId: string, lease: string) => {
    await requestResponse(`${base(issueId)}/control`, {
      method: "POST", body: JSON.stringify({ mode: "agent", lease }), keepalive: true });
  },
};
