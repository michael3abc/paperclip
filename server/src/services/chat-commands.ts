import { z } from "zod";
import { conflict, forbidden } from "../errors.js";

const change = z.object({
  requestId: z.string().uuid(), revision: z.string().regex(/^[0-9a-f]{64}$/),
});
export const chatCommandBody = z.union([
  change.extend({ action: z.literal("set"), objective: z.string().trim().min(1).max(4000) }).strict(),
  change.extend({ action: z.enum(["pause", "resume", "clear", "compact"]) }).strict(),
]);

type Chat = {
  companyId: string; id: string; conversationAgentId: string | null; conversationUserId: string | null;
  assigneeAgentId: string | null; conversationSessionGeneration: number; status: string;
};
type Agent = { id: string; companyId: string; adapterType: string; status: string };
export function commandScope(chat: Chat, actor: string, agent: Agent, config: Record<string, unknown>, write: boolean) {
  if (!actor || chat.conversationUserId !== actor || chat.companyId !== agent.companyId ||
    chat.conversationAgentId !== agent.id || chat.assigneeAgentId !== agent.id ||
    agent.adapterType !== "ccpocket_bridge" || config.role !== "main") throw forbidden("Only the owner of this Chat can use its controls.");
  const model = String(config.model ?? "");
  const [hostId, provider] = model.split("/");
  if (!hostId || hostId !== config.hostId || !provider || !["claude", "codex"].includes(provider)
    || (config.provider && provider !== config.provider)) throw conflict("Select a supported Chat model first.");
  if (write && (["cancelled", "done"].includes(chat.status) || !["running", "idle", "active"].includes(agent.status)))
    throw conflict("This Chat is not accepting changes.");
  return { companyId: chat.companyId, agentId: agent.id, issueId: chat.id,
    generation: chat.conversationSessionGeneration, hostId, provider, model };
}

type CommandsAdapter = { chatCommands?: (input: Record<string, unknown>) => Promise<Record<string, unknown>> };
export async function callChatCommands(adapter: unknown, input: Record<string, unknown>) {
  const control = (adapter as CommandsAdapter | null)?.chatCommands;
  if (!control) throw conflict("Native Chat controls are unavailable on this server.");
  try { return await control(input); }
  catch (err) {
    const code = (err as {code?:string})?.code;
    if (code && ["command_busy","command_target_changed","command_duplicate","command_uncertain"].includes(code) && err instanceof Error)
      throw conflict(err.message);
    throw conflict(input.action ? "Command not confirmed. Refresh the current state before acting." : "Cannot read this Chat's native session.");
  }
}

// Newest first. Interleaved heartbeat entries are not evidence of delivery.
export function pendingCardProgress(events: {kind: string; at: Date; text: string | null}[]) {
  const matching = events.filter(row => ["ccpocket.card.waiting", "ccpocket.card.delivered",
    "ccpocket.card.assistant", "ccpocket.card.tool_use"].includes(row.kind));
  const boundary = matching.findIndex(row => row.kind === "ccpocket.card.delivered");
  const pending = boundary < 0 ? matching : matching.slice(0, boundary);
  if (!pending.length) return null;
  const note = pending.find(row => row.kind === "ccpocket.card.assistant");
  return { at: pending[0]!.at, text: note?.text ?? null, textAt: note?.at ?? null };
}
