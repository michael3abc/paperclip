import { describe, expect, it } from "vitest";
import { agentChatPath, agentChatSlotLimit, isMultiChatAgent } from "./agent-chat-slots.js";
import { AGENT_DEFAULT_MAX_CONCURRENT_RUNS } from "./constants.js";
const main = { adapterType: "ccpocket_bridge", adapterConfig: { role: "main" }, runtimeConfig: {} };
describe("main Chat slot contract", () => {
  it("shares the main runtime limit with project and non-project mains", () => {
    expect(isMultiChatAgent(main)).toBe(true);
    expect(agentChatSlotLimit(main)).toBe(AGENT_DEFAULT_MAX_CONCURRENT_RUNS);
    expect(agentChatSlotLimit({ ...main, runtimeConfig: { heartbeat: { maxConcurrentRuns: 2 } } })).toBe(2);
    expect(isMultiChatAgent({ ...main, adapterConfig: { role: "main", projectId: "project" } })).toBe(true);
    expect(agentChatSlotLimit({ ...main, adapterType: "process" })).toBe(1);
    expect(agentChatSlotLimit({ ...main, adapterConfig: { role: "worker" } })).toBe(1);
  });
  it("keeps the original default URL and encodes secondary Chat routes", () => {
    expect(agentChatPath("main")).toBe("/chats/main");
    expect(agentChatPath("main", 1)).toBe("/chats/main");
    expect(agentChatPath("a/b", 3)).toBe("/chats/a%2Fb/3");
  });
});
