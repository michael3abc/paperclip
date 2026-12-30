import { z } from "zod";

export const collaboratorAgents = z
  .array(z.string().uuid())
  .max(100)
  .refine((ids) => new Set(ids).size === ids.length);
export const collaboratorInvite = z
  .object({
    email: z.string().trim().email().max(254).toLowerCase(),
    agentIds: collaboratorAgents.default([]),
  })
  .strict();
export const collaboratorEdit = z
  .object({
    revision: z.number().int().positive(),
    agentIds: collaboratorAgents.optional(),
    revoke: z.literal(true).optional(),
  })
  .strict()
  .refine((input) => Boolean(input.agentIds) !== Boolean(input.revoke));
export const collaboratorProvider = z.enum(["openai", "anthropic"]);
export type CollaboratorProvider = z.infer<typeof collaboratorProvider>;
export const collaboratorRequest = z
  .object({
    requestId: z.string().uuid(),
    mainId: z.string().uuid(),
    prompt: z.string().trim().min(1).max(16000),
    workerIds: z
      .array(z.string().uuid())
      .max(3)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
    review: z.boolean().optional(),
    retryOf: z.string().uuid().optional(),
  })
  .strict();
export type CollaboratorRequest = z.infer<typeof collaboratorRequest>;
export type CollaboratorAgent = {
  id: string;
  name: string;
  provider: CollaboratorProvider;
  role: "main" | "worker";
  workerIds: string[];
};
export type CollaboratorAdmin = {
  agents: CollaboratorAgent[];
  seats: {
    id: string;
    email: string;
    revision: number;
    agentIds: string[];
    status: "active" | "invited" | "expired";
  }[];
};
export type CollaboratorTurn = {
  id: string;
  mainId: string;
  prompt: string;
  status: string;
  result: string | null;
  steps: { agentId: string; provider: string; kind: string; result: string }[];
};
export type CollaboratorView = {
  agents: CollaboratorAgent[];
  accounts: CollaboratorProvider[];
  company: string;
  email: string;
  turns: CollaboratorTurn[];
};
