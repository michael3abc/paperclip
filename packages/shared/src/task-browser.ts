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
export const taskBrowserProfileNameSchema = z.string().regex(/^[a-z0-9-]{1,40}$/);
// Human-only selector. The companion decides which fixed desktops the user may open.
export const taskBrowserOpenSchema = z.object({ desktop: taskBrowserProfileNameSchema.optional() }).strict();
export const taskBrowserChromeDirectorySchema = z.string().max(40).regex(/^(?:Default|Profile [1-9][0-9]*)$/);
export const TASK_BROWSER_PROFILE_LIMIT = 32;
export const taskBrowserAgentProfileSchema = z.object({
  profile: taskBrowserProfileNameSchema,
  chromeProfile: taskBrowserChromeDirectorySchema.optional(),
}).strict();
export const taskBrowserAgentProfilesSchema = z.array(taskBrowserAgentProfileSchema).max(TASK_BROWSER_PROFILE_LIMIT)
  .refine(profiles => new Set(profiles.map(taskBrowserProfileKey)).size === profiles.length, "Browser profiles must be unique");
export const taskBrowserProfileChoiceSchema = taskBrowserAgentProfileSchema.extend({
  label: z.string().min(1).max(120),
});
export const taskBrowserProfileCatalogSchema = z.object({ profiles: z.array(taskBrowserProfileChoiceSchema) }).nullable();
export const taskBrowserProfileAuthorizationSchema = z.object({ challenge: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export type TaskBrowserAgentProfile = z.infer<typeof taskBrowserAgentProfileSchema>;
export type TaskBrowserProfileChoice = z.infer<typeof taskBrowserProfileChoiceSchema>;
export function taskBrowserProfileKey(choice: TaskBrowserAgentProfile): string {
  return choice.chromeProfile ? `${choice.profile}/${choice.chromeProfile}` : choice.profile;
}
const taskBrowserStateSchema = z.enum(["starting", "ready", "closing", "closed"]);
export const TASK_BROWSER_LINUX_LABEL = "Linux Chrome";
export const taskBrowserTiny11ControlErrorCodeSchema = z.enum([
  "tiny11_agent_active", "tiny11_lock_busy", "tiny11_unavailable",
]);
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
  backend: z.enum(["linux", "tiny11"]).default("linux"),
  label: z.string().nullable().default(null),
  backendStatus: z.object({
    state: z.enum(["online", "offline"]), holder: z.enum(["none", "agent", "human", "external"]),
  }).nullable().default(null),
});
export const taskBrowserHolderSchema = taskBrowserSessionSchema.pick({ backend: true, label: true, backendStatus: true }).extend({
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
    alternate: z.object({ name: taskBrowserProfileNameSchema, label: z.string().min(1).max(120) }).optional(),
    label: z.string().default(TASK_BROWSER_LINUX_LABEL),
    backend: taskBrowserSessionSchema.shape.backend,
  }).nullable().default(null),
});
export const taskBrowserViewerTicketSchema = z.object({ ticket: z.string(), wsPath: z.string(), expiresAt: z.string() });
export type TaskBrowserControl = z.infer<typeof taskBrowserControlSchema>;
export type TaskBrowserControlResult = z.infer<typeof taskBrowserControlResultSchema>;
export type TaskBrowserViewerTicketRequest = z.infer<typeof taskBrowserViewerTicketRequestSchema>;
export type TaskBrowserSession = z.infer<typeof taskBrowserSessionSchema>;
export type TaskBrowserStatus = z.infer<typeof taskBrowserStatusSchema>;
export type TaskBrowserViewerTicket = z.infer<typeof taskBrowserViewerTicketSchema>;
