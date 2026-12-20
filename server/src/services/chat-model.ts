import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isMultiChatAgent } from "@paperclipai/shared";
import { refreshAdapterModels } from "../adapters/registry.js";
import { conflict, unprocessable } from "../errors.js";

const selection = z.object({
  provider: z.enum(["codex", "claude"]), model: z.string().min(1),
  effort: z.string(), serviceTier: z.enum(["standard", "fast"]),
}).strict();
export const chatModelWrite = z.object({
  issueId: z.string().uuid(), revision: z.string().uuid().nullable(), selection: selection.nullable(),
}).strict();
export const draftModelWrite = z.object({ selection }).strict();
const stored = z.object({ revision: z.string().uuid(), selection: selection.nullable() }).strict();
type Agent = { adapterType: string; adapterConfig: Record<string, unknown>; companyId: string };
type Selection = z.infer<typeof selection>;

export function readChatModel(overrides: Record<string, unknown> | null) {
  return overrides?.chatModel === undefined ? null : stored.parse(overrides.chatModel);
}

const list = z.array(z.string().trim().min(1));
const memberSchema = z.object({ id: z.string(), source: z.enum(["Subscription", "Compass"]), efforts: list, serviceTiers: list });
export async function validateChatModel(agent: Agent, next: Selection | null, previous?: Selection | null) {
  if (!isMultiChatAgent(agent)) throw unprocessable("Only Bridge main Chats support model selection");
  if (!next) return { revision: randomUUID(), selection: null };
  const { hostId } = agent.adapterConfig;
  if (typeof hostId !== "string" || !hostId.trim()) throw unprocessable("Configure a Bridge host first");
  const prefix = hostId + "/" + next.provider + "/";
  if (!next.model.startsWith(prefix) || next.model === prefix) throw unprocessable("Wrong Chat host or harness");
  const models: Array<{ id: string; efforts?: unknown; serviceTiers?: unknown; collapsedMembers?: unknown }> =
    await refreshAdapterModels(agent.adapterType, { companyId: agent.companyId, hostId, serverVerifiedHostId: hostId, provider: next.provider });
  let match = models.find(m => m.id === next.model);
  if (!match && next.provider === "codex" && next.model === (previous?.model ?? agent.adapterConfig.model)
      && !next.model.startsWith(prefix + "family:")) {
    for (const family of models) {
      if (!family.id.startsWith(prefix + "family:") || !Array.isArray(family.collapsedMembers)) continue;
      const member = family.collapsedMembers.map(value => memberSchema.safeParse(value))
        .find(result => result.success && result.data.id === next.model);
      if (member?.success) { match = member.data; break; }
    }
  }
  if (!match || (next.effort && !list.safeParse(match.efforts).data?.includes(next.effort))
    || (next.serviceTier === "fast" && (next.provider !== "codex" || !list.safeParse(match.serviceTiers).data?.includes("fast")))) {
    throw unprocessable("Model, effort or Fast tier is unavailable on this harness");
  }
  return { revision: randomUUID(), selection: next };
}

// Only server-prepared turn snapshots reach this merge. Never spread arbitrary wake fields.
export function chatTurnConfig(config: Record<string, unknown>, snapshot: unknown): Record<string, unknown> {
  if (snapshot == null) return config;
  const chosen = selection.parse(snapshot);
  if (!config.hostId || !chosen.model.startsWith(config.hostId + "/" + chosen.provider + "/")) {
    throw conflict("Chat model belongs to another Bridge host. Select a model on the current host.");
  }
  const result: Record<string, unknown> = { ...config, ...chosen };
  if (chosen.provider === "codex") delete result.contextWindow;
  else delete result.serviceTier;
  return result;
}

export function defaultChatModel(config: Record<string, unknown>) {
  const parsed = selection.safeParse({
    model: config.model, provider: config.provider ?? String(config.model).split("/")[1],
    effort: config.effort ?? "", serviceTier: config.serviceTier ?? "standard",
  });
  return parsed.success && parsed.data.model.startsWith(config.hostId + "/" + parsed.data.provider + "/") ? parsed.data : null;
}
