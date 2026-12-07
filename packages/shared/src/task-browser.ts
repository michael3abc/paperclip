import { z } from "zod";

export const taskBrowserControlSchema = z.object({ mode: z.enum(["human", "agent"]) }).strict();
export const taskBrowserSessionSchema = z.object({
  id: z.string(),
  state: z.enum(["starting", "ready", "closing", "closed"]),
  control: z.object({ mode: z.enum(["agent", "human"]), isMe: z.boolean(), since: z.string() }),
  takeoverRequest: z.object({ reason: z.string(), at: z.string() }).nullable(),
  createdAt: z.string(),
  pageTitle: z.string().nullable(),
});
export const taskBrowserStatusSchema = z.object({ configured: z.boolean(), session: taskBrowserSessionSchema.nullable() });
export const taskBrowserViewerTicketSchema = z.object({ ticket: z.string(), wsPath: z.string(), expiresAt: z.string() });
export type TaskBrowserControl = z.infer<typeof taskBrowserControlSchema>;
export type TaskBrowserSession = z.infer<typeof taskBrowserSessionSchema>;
export type TaskBrowserStatus = z.infer<typeof taskBrowserStatusSchema>;
export type TaskBrowserViewerTicket = z.infer<typeof taskBrowserViewerTicketSchema>;
