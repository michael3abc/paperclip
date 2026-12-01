import { AGENT_DEFAULT_MAX_CONCURRENT_RUNS } from "./constants.js";

type ChatAgent = { adapterType: string; adapterConfig: Record<string, unknown>; runtimeConfig: Record<string, unknown> };
export function isMultiChatAgent(agent: Pick<ChatAgent, "adapterType" | "adapterConfig">): boolean {
  return agent.adapterType === "ccpocket_bridge" && agent.adapterConfig.role === "main";
}
export function agentChatSlotLimit(agent: ChatAgent): number {
  if (!isMultiChatAgent(agent)) return 1;
  const heartbeat = agent.runtimeConfig.heartbeat;
  const cap = heartbeat && typeof heartbeat === "object" ? (heartbeat as Record<string, unknown>).maxConcurrentRuns : undefined;
  return typeof cap === "number" && Number.isSafeInteger(cap) && cap > 0 ? cap : AGENT_DEFAULT_MAX_CONCURRENT_RUNS;
}
export function agentChatPath(agentRef: string, slot = 1): string {
  return `/chats/${encodeURIComponent(agentRef)}${slot === 1 ? "" : `/${slot}`}`;
}
