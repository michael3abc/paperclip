import { z } from "zod";

/** Opaque, client-generated ID of one mounted viewer; it outlives reconnects of that viewer. */
export const taskBrowserViewerIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const taskBrowserLeaseSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
/**
 * HOM-1173: a take names the connected viewer that holds control; a release names
 * the lease that take returned, so a late release from an older episode is a no-op.
 */
export const taskBrowserControlSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("human"), viewerId: taskBrowserViewerIdSchema }).strict(),
  z.object({ mode: z.literal("agent"), lease: taskBrowserLeaseSchema.optional() }).strict(),
]);
export const taskBrowserControlResultSchema = z.object({
  ok: z.literal(true), lease: z.string().optional(), released: z.boolean().optional(),
});
export const taskBrowserViewerTicketRequestSchema = z.object({ viewerId: taskBrowserViewerIdSchema.optional() }).strict();
export const taskBrowserOpenSchema = z.object({}).strict();
export const taskBrowserProfileNameSchema = z.string().regex(/^[a-z0-9-]{1,40}$/);
const taskBrowserStateSchema = z.enum(["starting", "ready", "closing", "closed"]);
export const taskBrowserSessionSchema = z.object({
  id: z.string(),
  state: taskBrowserStateSchema,
  control: z.object({
    mode: z.enum(["agent", "human"]), isMe: z.boolean(), since: z.string(),
    /** Present only for the controlling user while a viewer-bound take is current. */
    lease: z.string().optional(),
  }),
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
export type TaskBrowserControlResult = z.infer<typeof taskBrowserControlResultSchema>;
export type TaskBrowserViewerTicketRequest = z.infer<typeof taskBrowserViewerTicketRequestSchema>;
export type TaskBrowserSession = z.infer<typeof taskBrowserSessionSchema>;
export type TaskBrowserStatus = z.infer<typeof taskBrowserStatusSchema>;
export type TaskBrowserViewerTicket = z.infer<typeof taskBrowserViewerTicketSchema>;
