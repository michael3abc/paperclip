import { z } from "zod";

const memberIds = z.array(z.uuid()).max(12).refine(ids => new Set(ids).size === ids.length);
export const groupInput = z.object({ name: z.string().trim().min(1).max(64), agentIds: memberIds }).strict();
export const postInput = z.object({
  requestId: z.uuid(), body: z.string().trim().min(1).max(8000),
  mode: z.enum(["mention", "everyone", "round"]), agentIds: memberIds,
  limit: z.number().int().min(2).max(12).default(3),
}).strict();
