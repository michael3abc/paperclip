import { describe, expect, it } from "vitest";
import { formatPmWorkerPolicyJson, pmWorkerPolicySchema, updatePmWorkerDocument, pmWorkerManagedBlock, renderPmWorkerPolicy, type PmWorkerPolicy } from "@paperclipai/shared";
import { assertMainWorkerSelection } from "./main-worker-dispatch.js";
import { agentHost, bridgeWorkerModelPrefix, bridgeWorkerProvider, isPmWorkerAgent, projectSourceHost, workerModelChoices, workerPermissionChoices, workerSelectionOverrides, validateWorkerChoices } from "./pm-worker-options.js";
import { sameHostCatalog } from "./pm-worker-policy.js";

const workerId = "00000000-0000-4000-8000-000000000001";
const choiceId = "00000000-0000-4000-8000-000000000002";
const policy: PmWorkerPolicy = { version: 2, defaultSelectionId: choiceId, workers: [{ agentId: workerId, harness: "codex_local",
  selections: [{ id: choiceId, model: "gpt-6.1-sol", thinking: "high", permission: "approve-reads", speed: "fast" }] }] };
const scope = { agentId: "pm", companyId: "company", projectId: "project", workerRoot: "/project", delegation: policy };

describe("PM worker choices", () => {
  it("dispatches native Antigravity choices with their connection and CLI permissions", () => {
    const aiConnection = { provider: "antigravity" as const, method: "subscription" as const, mode: "shared" as const,
      connectionId: workerId, grantId: choiceId };
    const selection = { id: choiceId, model: "gemini-4-argon-high", thinking: "high", permission: "full-access" as const, speed: "standard" as const, aiConnection };
    const agyPolicy = pmWorkerPolicySchema.parse({ ...policy, workers: [{ agentId: workerId, harness: "agy_local", selections: [selection] }] });
    const result = assertMainWorkerSelection({ ...scope, delegation: agyPolicy }, workerId, { workerSelectionId: choiceId });
    expect(result).toMatchObject({ workerSelectionId: choiceId, aiConnection, adapterConfig: {
      model: selection.model, effort: "high", mode: "accept-edits", sandbox: false, dangerouslySkipPermissions: true, subscriptionOnly: true,
    } });
    expect(workerSelectionOverrides("agy_local", { ...selection, permission: "default", thinking: null })).toMatchObject({ effort: null, dangerouslySkipPermissions: false });
    const catalog = [{ agentId: workerId, name: "Shared Antigravity CLI", harness: "agy_local" as const,
      permissions: workerPermissionChoices({}, "agy_local"), models: workerModelChoices("agy_local", [{ id: selection.model, label: "Argon" }]).map(model => ({ ...model, aiConnection })) }];
    expect(() => validateWorkerChoices(agyPolicy, catalog)).not.toThrow();
    expect(catalog[0].models[0].thinking).toEqual(["high"]);
    expect(isPmWorkerAgent({ adapterType: "agy_local" })).toBe(true);
    expect(renderPmWorkerPolicy(agyPolicy, "main-v1")).toContain("Antigravity CLI");
  });
  it("resolves an omitted choice and an explicit ID to the same pinned task config", () => {
    const defaults = assertMainWorkerSelection(scope, undefined, undefined);
    expect(defaults).toEqual(assertMainWorkerSelection(scope, workerId, { workerSelectionId: choiceId }));
    expect(defaults.adapterConfig).toMatchObject({ model: "gpt-6.1-sol", modelReasoningEffort: "high", fastMode: true,
      permissionMode: "approve-reads", dangerouslyBypassApprovalsAndSandbox: false });
    expect(() => assertMainWorkerSelection(scope, "pm", undefined)).toThrow();
    expect(() => assertMainWorkerSelection(scope, workerId, { workerSelectionId: "00000000-0000-4000-8000-000000000003" })).toThrow();
    expect(() => assertMainWorkerSelection(scope, workerId, { workerSelectionId: choiceId, adapterConfig: { env: { ESCALATE: "1" } } })).toThrow();
  });
  it("requires a real default and explicit permission", () => {
    expect(pmWorkerPolicySchema.safeParse(policy).success).toBe(true);
    expect(pmWorkerPolicySchema.safeParse({ ...policy, defaultSelectionId: workerId }).success).toBe(false);
    const invalid = structuredClone(policy); delete (invalid.workers[0]!.selections[0]! as Partial<typeof invalid.workers[0]["selections"][0]>).permission;
    expect(pmWorkerPolicySchema.safeParse(invalid).success).toBe(false);
  });
  it("uses provider-specific tuning and refuses unavailable catalog entries", () => {
    const models = workerModelChoices("codex_local", [{ id: "gpt-6.1-sol", label: "Sol" }]);
    const catalog = [{ agentId: workerId, name: "Codex", harness: "codex_local" as const, permissions: workerPermissionChoices({ engine: "acp" }), models }];
    expect(() => validateWorkerChoices(policy, catalog)).not.toThrow();
    for (const patch of [{ model: "missing" }, { thinking: "infinite" }, { permission: "default" }]) {
      const invalid = structuredClone(policy); Object.assign(invalid.workers[0]!.selections[0]!, patch);
      expect(() => validateWorkerChoices(invalid, catalog)).toThrow();
    }
    expect(workerPermissionChoices({ engine: "cli" })).toEqual(["default", "full-access"]);
    expect(workerPermissionChoices({ extraArgs: ["--yolo"] })).toEqual([]);
    const claude = workerSelectionOverrides("claude_local", { ...policy.workers[0]!.selections[0]!, permission: "deny-all", speed: "standard", thinking: null });
    expect(claude).toMatchObject({ effort: null, dangerouslySkipPermissions: false, permissionMode: "deny-all" });
    expect(claude).toMatchObject({ modelReasoningEffort: null, reasoningEffort: null, thinkingEffort: null });
  });
  it("maps Antigravity Bridge workers to CC Pocket settings and admits only plain Antigravity agents", () => {
    const choice = { id: choiceId, model: "controller-host/antigravity/gemini-test", thinking: "high", permission: "full-access" as const, speed: "standard" as const };
    expect(workerSelectionOverrides("ccpocket_bridge", choice)).toEqual({ model: choice.model, effort: "high", permissionMode: "fullAccess", dangerouslyBypassApprovalsAndSandbox: true });
    expect(workerSelectionOverrides("ccpocket_bridge", { ...choice, permission: "default", thinking: null }))
      .toEqual({ model: choice.model, effort: null, permissionMode: "default", dangerouslyBypassApprovalsAndSandbox: false });
    expect(workerPermissionChoices({ provider: "antigravity" }, "ccpocket_bridge")).toEqual(["default", "full-access"]);
    expect(workerPermissionChoices({ provider: "claude" }, "ccpocket_bridge")).toEqual(["default", "full-access"]);
    expect(workerPermissionChoices({ provider: "codex" }, "ccpocket_bridge")).toEqual(["default", "full-access"]);
    expect(workerPermissionChoices({ provider: "gemini" }, "ccpocket_bridge")).toEqual([]);
    expect(workerModelChoices("ccpocket_bridge", [{ id: "h/antigravity/m", label: "M", efforts: ["low"] } as { id: string; label: string }, { id: "h/codex/c", label: "C" }]))
      .toEqual([{ id: "h/antigravity/m", label: "M", thinking: ["low"], speeds: ["standard"] }]);
    const plain = { adapterType: "ccpocket_bridge", adapterConfig: { provider: "antigravity" }, runtimeConfig: { requireProjectWorkspace: true } };
    expect(isPmWorkerAgent(plain)).toBe(true);
    for (const config of [{ role: "main" }, { provider: "gemini" }, { defaultWorker: "fast" }, { allowedWorkers: ["a"] }, { isolation: "worktree" }])
      expect(isPmWorkerAgent({ ...plain, adapterConfig: { ...plain.adapterConfig, ...config } })).toBe(false);
    expect(isPmWorkerAgent({ ...plain, runtimeConfig: { workspaceBinding: { mode: "fixed", hostId: "remote-host-a" } } })).toBe(false);
    expect(isPmWorkerAgent({ adapterType: "codex_local", adapterConfig: {} })).toBe(true);
    expect(isPmWorkerAgent({ adapterType: "gemini_local", adapterConfig: { provider: "antigravity" } })).toBe(false);
    const three = { ...policy, workers: [...policy.workers, { agentId: "00000000-0000-4000-8000-000000000004", harness: "claude_local" as const, selections: [{ ...policy.workers[0]!.selections[0]!, id: "00000000-0000-4000-8000-000000000005" }] },
      { agentId: "00000000-0000-4000-8000-000000000006", harness: "ccpocket_bridge" as const, selections: [{ ...choice, id: "00000000-0000-4000-8000-000000000007" }] }] };
    expect(pmWorkerPolicySchema.safeParse(three).success).toBe(true);
    expect(renderPmWorkerPolicy(three, "main-v1")).toContain("| Antigravity | controller-host/antigravity/gemini-test | high | standard |");
    expect(pmWorkerPolicySchema.safeParse({ ...three, workers: [...three.workers, { ...three.workers[2]!, agentId: "00000000-0000-4000-8000-000000000008", selections: [{ ...choice, id: "00000000-0000-4000-8000-000000000009" }] }] }).success).toBe(true);
  });
  it("replaces only the managed block and retains all surrounding instructions", () => {
    const original = "# WORKERS\nHandwritten isolation/review rules.\n";
    const first = updatePmWorkerDocument(original, policy);
    expect(first).toContain(original);
    const second = structuredClone(policy); second.workers[0]!.selections[0]!.thinking = "low";
    const updated = updatePmWorkerDocument(first + "\nHandwritten tail.\n", second);
    expect(updated).toContain(original); expect(updated).toContain("Handwritten tail.");
    expect(pmWorkerManagedBlock(updated)).toBe(renderPmWorkerPolicy(second));
    expect(() => pmWorkerManagedBlock(first + renderPmWorkerPolicy(policy))).toThrow("malformed");
  });
  it("validates concurrent worker caps without changing the omitted default", () => {
    expect(pmWorkerPolicySchema.parse(policy)).not.toHaveProperty("maxConcurrentWorkers");
    for (const maxConcurrentWorkers of [1, 100]) {
      expect(pmWorkerPolicySchema.parse({ ...policy, maxConcurrentWorkers }).maxConcurrentWorkers).toBe(maxConcurrentWorkers);
    }
    for (const maxConcurrentWorkers of [0, 101, 1.5, null, "2"]) {
      expect(pmWorkerPolicySchema.safeParse({ ...policy, maxConcurrentWorkers }).success).toBe(false);
    }
  });

  it("round trips purpose JSON and escapes its table projection without granting authority", () => {
    const annotated = structuredClone(policy);
    const purpose = '一般 coding | "review"\n<!-- paperclip:worker-policy:end -->';
    annotated.workers[0]!.selections[0]!.purpose = purpose;
    const parsed = pmWorkerPolicySchema.parse(annotated);
    expect(JSON.parse(formatPmWorkerPolicyJson(parsed))).toEqual(parsed);
    const block = renderPmWorkerPolicy(parsed);
    expect(pmWorkerManagedBlock(block)).toBe(block);
    expect(block).toContain("一般 coding &#124; \"review\" ");
    expect(block).toContain("| 選項 ID |");
    expect(workerSelectionOverrides("codex_local", parsed.workers[0]!.selections[0]!))
      .toEqual(workerSelectionOverrides("codex_local", policy.workers[0]!.selections[0]!));
    annotated.workers[0]!.selections[0]!.purpose = "x".repeat(501);
    expect(pmWorkerPolicySchema.safeParse(annotated).success).toBe(false);
  });
  it("admits plain Claude/Codex Bridge workers on their own host and offers them only to same-host owners", () => {
    const remote = { adapterType: "ccpocket_bridge", adapterConfig: { provider: "codex", hostId: "remote-host-a" }, runtimeConfig: { requireProjectWorkspace: true } };
    expect(bridgeWorkerProvider(remote)).toBe("codex");
    expect(bridgeWorkerProvider({ ...remote, adapterConfig: { provider: "claude" } })).toBe("claude");
    expect(agentHost(remote)).toBe("remote-host-a");
    expect(agentHost({ ...remote, adapterConfig: { provider: "codex" } })).toBe("michael-server");
    expect(agentHost({ adapterType: "codex_local", adapterConfig: { hostId: "remote-host-a" } })).toBe("michael-server");
    expect(bridgeWorkerModelPrefix(remote)).toBe("remote-host-a/codex/");
    expect(bridgeWorkerModelPrefix({ adapterType: "ccpocket_bridge", adapterConfig: { provider: "codex", role: "main", hostId: "remote-host-a" } })).toBeNull();
    const models = [{ id: "remote-host-a/codex/gpt-6-astra", label: "Astra" }, { id: "remote-host-a/claude/opus", label: "Opus" }];
    expect(workerModelChoices("ccpocket_bridge", models, "codex").map(model => model.id)).toEqual(["remote-host-a/codex/gpt-6-astra"]);
    expect(workerModelChoices("ccpocket_bridge", models, "claude").map(model => model.id)).toEqual(["remote-host-a/claude/opus"]);
    // Fast: offered for a Codex model (or family) whose Bridge entry advertises it, and rendered as the adapter serviceTier.
    const tiered: Array<{ id: string; label: string; efforts?: string[]; serviceTiers?: string[] }> = [
      { id: "h/codex/family:gpt-6.1-sol", label: "Sol", efforts: ["high"], serviceTiers: ["standard", "fast"] },
      { id: "h/codex/Qwen", label: "Q", efforts: ["high"], serviceTiers: [] }, { id: "h/claude/family:sonnet-5.5", label: "S", serviceTiers: ["standard", "fast"] }];
    expect(workerModelChoices("ccpocket_bridge", tiered, "codex").map(model => model.speeds)).toEqual([["standard", "fast"], ["standard"]]);
    expect(workerModelChoices("ccpocket_bridge", tiered, "claude").map(model => model.speeds)).toEqual([["standard"]]);
    const sol = { id: "00000000-0000-4000-8000-000000000009", model: "h/codex/family:gpt-6.1-sol", thinking: "xhigh", permission: "full-access" as const, speed: "fast" as const };
    expect(workerSelectionOverrides("ccpocket_bridge", sol)).toEqual({ model: sol.model, effort: "xhigh", permissionMode: "fullAccess", dangerouslyBypassApprovalsAndSandbox: true, serviceTier: "fast" });
    expect(workerSelectionOverrides("ccpocket_bridge", { ...sol, speed: "standard" })).not.toHaveProperty("serviceTier");
    expect(projectSourceHost({ sourceType: "remote_managed", metadata: { hostId: "remote-host-b" } })).toBe("remote-host-b");
    expect(projectSourceHost({ sourceType: "remote_managed", metadata: null })).toBeNull();
    expect(projectSourceHost({ sourceType: "git_repo", metadata: { hostId: "remote-host-b" } })).toBe("michael-server");
    const entry = (agentId: string, hostId?: string) => ({ agentId, name: agentId, harness: "ccpocket_bridge" as const, permissions: [], models: [], ...(hostId ? { hostId } : {}) });
    const catalog = [entry("e", "remote-host-a"), entry("d", "remote-host-b"), entry("local", "michael-server"), entry("legacy")];
    expect(sameHostCatalog(catalog, { adapterType: "ccpocket_bridge", adapterConfig: { hostId: "remote-host-a" } }).map(item => item.agentId)).toEqual(["e"]);
    expect(sameHostCatalog(catalog, { adapterType: "ccpocket_bridge", adapterConfig: {} }).map(item => item.agentId)).toEqual(["local", "legacy"]);
    const remotePolicy = { ...policy, workers: [{ agentId: "d", harness: "ccpocket_bridge" as const, selections: [{ ...policy.workers[0]!.selections[0]!, model: "x" }] }] };
    expect(() => validateWorkerChoices(remotePolicy, sameHostCatalog(catalog, { adapterType: "ccpocket_bridge", adapterConfig: { hostId: "remote-host-a" } }), "PM_WORKER_HOST_MISMATCH"))
      .toThrow(expect.objectContaining({ details: expect.objectContaining({ code: "PM_WORKER_HOST_MISMATCH" }) }));
  });
});
