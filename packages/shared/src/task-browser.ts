import { z } from "zod";

export const taskBrowserControlSchema = z.object({ mode: z.enum(["human", "agent"]) }).strict();
export const taskBrowserOpenSchema = z.object({}).strict();
export const taskBrowserProfileNameSchema = z.string().regex(/^[a-z0-9-]{1,40}$/);
const taskBrowserStateSchema = z.enum(["starting", "ready", "closing", "closed"]);
export const taskBrowserSessionSchema = z.object({
  id: z.string(),
  state: taskBrowserStateSchema,
  control: z.object({ mode: z.enum(["agent", "human"]), isMe: z.boolean(), since: z.string() }),
  takeoverRequest: z.object({ reason: z.string(), at: z.string() }).nullable(),
  createdAt: z.string(),
  pageTitle: z.string().nullable(),
  profile: taskBrowserProfileNameSchema.nullable().default(null),
  consent: z.boolean().default(false),
});
export const taskBrowserHolderSchema = z.object({
  issueId: z.string().uuid(),
  identifier: z.string().nullable(),
  title: z.string(),
  state: taskBrowserStateSchema,
});
export const taskBrowserStatusSchema = z.object({
  configured: z.boolean(),
  session: taskBrowserSessionSchema.nullable(),
  personalProfile: z.object({
    name: taskBrowserProfileNameSchema,
    holder: taskBrowserHolderSchema.nullable(),
  }).nullable().default(null),
});
export const taskBrowserViewerTicketSchema = z.object({ ticket: z.string(), wsPath: z.string(), expiresAt: z.string() });
export type TaskBrowserControl = z.infer<typeof taskBrowserControlSchema>;
export type TaskBrowserSession = z.infer<typeof taskBrowserSessionSchema>;
export type TaskBrowserStatus = z.infer<typeof taskBrowserStatusSchema>;
export type TaskBrowserViewerTicket = z.infer<typeof taskBrowserViewerTicketSchema>;
