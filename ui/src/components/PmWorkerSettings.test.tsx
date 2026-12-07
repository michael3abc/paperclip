// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pmWorkerPolicySchema, type PmWorkerPolicyView } from "@paperclipai/shared";
import { PmWorkerSettings, subagentModelHint } from "./PmWorkerSettings";

const api = vi.hoisted(() => ({ workerPolicy: vi.fn(), saveWorkerPolicy: vi.fn() }));
vi.mock("../api/agents", () => ({ agentsApi: api }));
const workerId = "10000000-0000-4000-8000-000000000001";
const choiceId = "10000000-0000-4000-8000-000000000002";
const fixture = (): PmWorkerPolicyView => ({ documentPath: "PROJECT.md", policy: null, revision: null, documentHash: null,
  document: "Handwritten review rules", warnings: ["Review legacy settings explicitly."],
  catalog: [{ agentId: workerId, name: "Shared Codex", harness: "codex_local", permissions: ["deny-all", "approve-reads"],
    models: [{ id: "gpt-6.1-sol", label: "Sol", thinking: ["low", "high"], speeds: ["standard", "fast"] },
      { id: "restricted-model", label: "Restricted", thinking: [], speeds: ["standard"] }] }],
});
let root: Root, container: HTMLDivElement, client: QueryClient;
async function render(mainProvider?: "claude" | "codex") {
  await act(async () => root.render(<QueryClientProvider client={client}><PmWorkerSettings agentId="pm" mainProvider={mainProvider} /></QueryClientProvider>));
  await vi.waitFor(() => expect(container.textContent).toContain("Add worker option"));
}
function button(text: string) { return [...container.querySelectorAll("button")].find(button => button.textContent === text)!; }
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function select(field: string, value: string) {
  const element = container.querySelector<HTMLSelectElement>(`[aria-label="Worker 1 ${field}"]`)!;
  await act(async () => { element.value = value; element.dispatchEvent(new Event("change", { bubbles: true })); });
}
async function purpose(value: string) {
  const element = container.querySelector<HTMLInputElement>('[aria-label="Worker 1 purpose"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function preview() { return JSON.parse(container.querySelector('[aria-label="Worker settings JSON"]')!.textContent!); }
function savedFixture(): PmWorkerPolicyView {
  const data = fixture();
  data.policy = { version: 2, defaultSelectionId: choiceId, workers: [{ agentId: workerId, harness: "codex_local",
    selections: [{ id: choiceId, model: "gpt-6.1-sol", thinking: "high", permission: "deny-all", speed: "standard", purpose: "Coding" }] }] };
  return data;
}
function reasons() { return container.querySelector('[aria-label="Worker save problems"]'); }
beforeEach(() => {
  vi.clearAllMocks(); api.workerPolicy.mockResolvedValue(fixture());
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); client.clear(); });

describe("Main worker settings", () => {
  it("explains a retired model and marks its field without changing the saved row", async () => {
    const data = savedFixture();
    data.policy!.workers[0]!.selections[0]!.model = "retired-model";
    api.workerPolicy.mockResolvedValue(data);
    await render();
    expect(button("Save workers").disabled).toBe(true);
    expect(reasons()?.textContent).toContain("Worker 1 (Coding) · Model: retired-model is no longer offered; choose another model.");
    expect(button("Save workers").getAttribute("aria-describedby")).toBe(reasons()!.id);
    expect(container.querySelector('[aria-label="Worker 1 model"]')!.getAttribute("aria-invalid")).toBe("true");
    expect(preview().workers[0].selections[0].model).toBe("retired-model");
    expect(api.saveWorkerPolicy).not.toHaveBeenCalled();
  });

  it("explains the missing permission after changing harness until a permission is chosen", async () => {
    const data = savedFixture();
    const otherId = "10000000-0000-4000-8000-000000000003";
    data.catalog.push({ ...data.catalog[0]!, agentId: otherId, name: "Other worker" });
    api.workerPolicy.mockResolvedValue(data);
    await render();
    await select("harness", otherId);
    await select("model", "gpt-6.1-sol");
    expect(reasons()?.textContent).toContain("Worker 1 (Coding) · Permission: not chosen; choose a permission.");
    expect(container.querySelector('[aria-label="Worker 1 permission"]')!.getAttribute("aria-invalid")).toBe("true");
    expect(button("Save workers").disabled).toBe(true);
    await select("permission", "approve-reads");
    expect(reasons()).toBeNull();
    expect(container.querySelector('[aria-label="Worker 1 permission"]')!.getAttribute("aria-invalid")).not.toBe("true");
    expect(button("Save workers").disabled).toBe(false);
  });

  it("enables saving a valid policy without a problem list or invalid fields", async () => {
    api.workerPolicy.mockResolvedValue(savedFixture());
    await render();
    expect(button("Save workers").disabled).toBe(false);
    expect(button("Save workers").hasAttribute("aria-describedby")).toBe(false);
    expect(reasons()).toBeNull();
    expect(container.querySelector('[aria-invalid="true"]')).toBeNull();
  });

  it.each([
    ["harness", "Worker unavailable", (data: PmWorkerPolicyView) => { data.catalog = []; }],
    ["thinking", "not supported by the chosen model", (data: PmWorkerPolicyView) => { data.catalog[0]!.models[0]!.thinking = ["low"]; }],
    ["permission", "not supported by the chosen worker", (data: PmWorkerPolicyView) => { data.catalog[0]!.permissions = ["approve-reads"]; }],
    ["speed", "not supported by the chosen model", (data: PmWorkerPolicyView) => { data.catalog[0]!.models[0]!.speeds = ["fast"]; }],
  ] as const)("identifies the row and marks unsupported %s", async (field, message, invalidate) => {
    const data = savedFixture(); invalidate(data);
    data.policy!.workers[0]!.selections[0]!.purpose = "";
    api.workerPolicy.mockResolvedValue(data);
    await render();
    expect(reasons()?.textContent).toContain(`Worker 1 (gpt-6.1-sol) · ${field[0]!.toUpperCase()}${field.slice(1)}:`);
    expect(reasons()?.textContent).toContain(message);
    const control = container.querySelector(`[aria-label="Worker 1 ${field}"]`)!;
    expect(control.getAttribute("aria-invalid")).toBe("true");
    expect(control.classList.contains("aria-invalid:border-destructive")).toBe(true);
    expect(button("Save workers").disabled).toBe(true);
  });

  it("explains empty rows and a missing default and clears them as the draft is filled", async () => {
    await render();
    expect(reasons()?.textContent).toContain("No rows; add a worker option.");
    expect(reasons()?.textContent).toContain("Choose a default worker option.");
    await click(button("Add worker option"));
    await select("harness", workerId); await select("model", "gpt-6.1-sol"); await select("permission", "deny-all");
    expect(reasons()?.textContent).not.toContain("No rows");
    const radio = container.querySelector<HTMLInputElement>("input[type=radio]")!;
    expect(radio.getAttribute("aria-invalid")).toBe("true");
    expect(button("Save workers").disabled).toBe(true);
    await click(radio);
    expect(reasons()).toBeNull();
    expect(button("Save workers").disabled).toBe(false);
  });

  it.each(["too many workers", "duplicate selection IDs"])("shows shared schema messages for %s", async (problem) => {
    const data = savedFixture();
    if (problem === "too many workers") {
      for (let index = 3; index <= 6; index++) {
        const id = `10000000-0000-4000-8000-00000000000${index}`;
        data.catalog.push({ ...data.catalog[0]!, agentId: id });
        data.policy!.workers.push({ ...data.policy!.workers[0]!, agentId: id,
          selections: [{ ...data.policy!.workers[0]!.selections[0]!, id }] });
      }
    } else data.policy!.workers[0]!.selections.push({ ...data.policy!.workers[0]!.selections[0]! });
    const parsed = pmWorkerPolicySchema.safeParse(data.policy);
    expect(parsed.success).toBe(false);
    api.workerPolicy.mockResolvedValue(data);
    await render();
    if (!parsed.success) for (const issue of parsed.error.issues) expect(reasons()?.textContent).toContain(issue.message);
    expect(button("Save workers").disabled).toBe(true);
    expect(api.saveWorkerPolicy).not.toHaveBeenCalled();
    if (problem === "duplicate selection IDs") expect(container.querySelector('[aria-invalid="true"]')).not.toBeNull();
  });

  it("maps grouped schema issues back to their displayed row and field", async () => {
    const data = savedFixture();
    data.policy!.workers[0]!.selections.push({ ...data.policy!.workers[0]!.selections[0]!,
      id: "10000000-0000-4000-8000-000000000003", purpose: "x".repeat(501) });
    const parsed = pmWorkerPolicySchema.safeParse(data.policy);
    api.workerPolicy.mockResolvedValue(data);
    await render();
    const items = reasons()!.querySelectorAll("li");
    expect(items).toHaveLength(1);
    expect(items[0]!.textContent).toContain("Worker 2 (");
    expect(items[0]!.textContent).toContain(" · Purpose:");
    if (!parsed.success) expect(items[0]!.textContent).toContain(parsed.error.issues[0]!.message);
    expect(container.querySelector('[aria-label="Worker 2 purpose"]')!.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector('[aria-label="Worker 1 purpose"]')!.hasAttribute("aria-invalid")).toBe(false);
    expect(button("Save workers").disabled).toBe(true);
  });

  it("keeps the CLI worker and subscription distinct from Bridge choices", async () => {
    const data = fixture();
    const binding = { mode: "shared" as const, provider: "antigravity" as const, method: "subscription" as const,
      connectionId: workerId, grantId: choiceId };
    data.catalog = [{ agentId: workerId, name: "Shared Antigravity CLI", harness: "agy_local", permissions: ["default", "full-access"],
      models: [{ id: "gemini-4-argon-high", label: "Argon · Subscription", thinking: ["high"], speeds: ["standard"], aiConnection: binding }] }];
    api.workerPolicy.mockResolvedValue(data);
    await render(); await click(button("Add worker option"));
    expect(container.querySelector('[aria-label="Worker 1 harness"]')!.textContent).toContain("Antigravity CLI");
    await select("harness", workerId);
    await select("model", 'gemini-4-argon-high::shared:' + binding.connectionId + ':' + binding.grantId);
    await select("thinking", "high"); await select("permission", "full-access");
    await click(container.querySelector("input[type=radio]")!);
    expect(button("Save workers").disabled).toBe(false);
    expect(preview().workers[0]).toMatchObject({ harness: "agy_local", selections: [{ aiConnection: binding, model: "gemini-4-argon-high" }] });
  });
  it.each(["PROJECT.md"] as const)("saves settings into %s and reloads the projection receipt", async (documentPath) => {
    api.workerPolicy.mockResolvedValue({ ...fixture(), documentPath });
    await render(); await click(button("Add worker option"));
    expect(container.textContent).not.toContain("Review legacy settings explicitly.");
    expect(container.textContent).not.toContain("Handwritten review rules");
    expect(container.textContent).not.toContain("Choose the default and allowed worker settings");
    await select("harness", workerId); await select("model", "gpt-6.1-sol");
    await select("thinking", "high"); await select("speed", "fast");
    await purpose('一般 coding | "檢查"');
    await click(container.querySelector("input[type=radio]")!);
    expect(button("Save workers").disabled).toBe(true);
    await select("permission", "approve-reads");
    expect(preview().workers[0].selections[0]).toMatchObject({ model: "gpt-6.1-sol", thinking: "high", speed: "fast", purpose: '一般 coding | "檢查"' });
    api.saveWorkerPolicy.mockImplementation(async (_id, input) => {
      api.workerPolicy.mockResolvedValue({ ...fixture(), documentPath, policy: input.policy, revision: "revision-1", documentHash: "a".repeat(64), warnings: [] });
      return { policy: input.policy, revision: "revision-1", documentHash: "a".repeat(64) };
    });
    await click(button("Save workers"));
    await vi.waitFor(() => expect(container.textContent).toContain(`Worker settings and ${documentPath} saved.`));
    const payload = api.saveWorkerPolicy.mock.calls[0]![1];
    expect(payload).toMatchObject({ baseRevision: null, baseHash: null, policy: { version: 2,
      workers: [{ agentId: workerId, harness: "codex_local", selections: [{ model: "gpt-6.1-sol", thinking: "high", permission: "approve-reads", speed: "fast", purpose: '一般 coding | "檢查"' }] }] } });
    expect(payload.policy.defaultSelectionId).toBe(payload.policy.workers[0].selections[0].id);
    await click(button("Discard and reload"));
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Worker 1 speed"]')!.value).toBe("fast");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Worker 1 purpose"]')!.value).toBe('一般 coding | "檢查"');
    await purpose("未儲存用途");
    expect(preview().workers[0].selections[0].purpose).toBe("未儲存用途");
    await click(button("Discard and reload"));
    expect(preview().workers[0].selections[0].purpose).toBe('一般 coding | "檢查"');
  });
  it("saves, reads back, validates and clears the concurrent worker cap", async () => {
    const data = fixture(); data.policy = { version: 2, defaultSelectionId: choiceId, maxConcurrentWorkers: 2,
      workers: [{ agentId: workerId, harness: "codex_local", selections: [{ id: choiceId, model: "gpt-6.1-sol",
        thinking: null, permission: "deny-all", speed: "standard" }] }] };
    api.workerPolicy.mockResolvedValue(data);
    api.saveWorkerPolicy.mockImplementation(async (_id, input) => {
      api.workerPolicy.mockResolvedValue({ ...data, policy: input.policy, revision: "saved", documentHash: "a".repeat(64) });
      return { revision: "saved", documentHash: "a".repeat(64) };
    });
    await render();
    const input = () => container.querySelector<HTMLInputElement>('[aria-label="最多同時 worker 數"]')!;
    const setLimit = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input().value).toBe("2");
    for (const value of ["0", "101", "1.5"]) {
      await setLimit(value);
      expect(button("Save workers").disabled).toBe(true);
      expect(reasons()?.textContent).toContain("最多同時 worker 數:");
      expect(input().getAttribute("aria-invalid")).toBe("true");
    }
    await setLimit("1");
    await click(button("Save workers"));
    await vi.waitFor(() => expect(container.querySelector('[role=status]')).not.toBeNull());
    expect(api.saveWorkerPolicy.mock.calls.at(-1)![1].policy.maxConcurrentWorkers).toBe(1);
    expect(input().value).toBe("1");
    await setLimit("");
    await click(button("Save workers"));
    await vi.waitFor(() => expect(container.querySelector('[role=status]')).not.toBeNull());
    expect(api.saveWorkerPolicy.mock.calls.at(-1)![1].policy).not.toHaveProperty("maxConcurrentWorkers");
    expect(input().value).toBe("");
  });

  it("disables unsupported speed and retains the draft on a conflict", async () => {
    const initial = fixture(); initial.revision = "old"; initial.documentHash = "a".repeat(64);
    initial.policy = { version: 2, defaultSelectionId: choiceId, workers: [{ agentId: workerId, harness: "codex_local",
      selections: [{ id: choiceId, model: "gpt-6.1-sol", thinking: "high", permission: "deny-all", speed: "standard" }] }] };
    api.workerPolicy.mockResolvedValue(initial); await render(); await select("model", "restricted-model");
    expect(preview().workers[0].selections[0].purpose).toBe("");
    expect(container.querySelector<HTMLOptionElement>('[aria-label="Worker 1 speed"] option[value=fast]')!.disabled).toBe(true);
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Worker 1 thinking"]')!.disabled).toBe(true);
    api.saveWorkerPolicy.mockRejectedValue(new Error("WORKERS.md changed. Reload before saving."));
    await click(button("Save workers"));
    await vi.waitFor(() => expect(container.querySelector('[role=alert]')?.textContent).toContain("changed"));
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Worker 1 model"]')!.value).toBe("restricted-model");
    expect(container.textContent).not.toContain("WORKERS.md saved.");
    expect(api.saveWorkerPolicy.mock.calls[0]![1]).toMatchObject({ baseRevision: "old", baseHash: "a".repeat(64) });
  });
  it("does not report success when readback differs from the save receipt", async () => {
    const initial = fixture(); initial.policy = { version: 2, defaultSelectionId: choiceId, workers: [{ agentId: workerId, harness: "codex_local",
      selections: [{ id: choiceId, model: "gpt-6.1-sol", thinking: null, permission: "deny-all", speed: "standard" }] }] };
    api.workerPolicy.mockResolvedValue(initial); api.saveWorkerPolicy.mockResolvedValue({ revision: "different", documentHash: "b".repeat(64) });
    await render(); await click(button("Save workers"));
    await vi.waitFor(() => expect(container.querySelector('[role=alert]')?.textContent).toContain("changed after saving"));
    expect(container.textContent).not.toContain("WORKERS.md saved.");
  });
  it("pins the selected model's connection and retains it in the saved JSON", async () => {
    const binding = { mode: "delegated" as const, provider: "anthropic" as const, method: "api_key" as const,
      connectionId: "10000000-0000-4000-8000-000000000003", grantId: "10000000-0000-4000-8000-000000000004" };
    const data = fixture(); data.catalog[0]!.harness = "claude_local";
    data.catalog[0]!.models = [{ id: "Qwen3.8_RTX2080ti_Strata", label: "Qwen · Local", thinking: ["high"], speeds: ["standard"], aiConnection: binding }];
    api.workerPolicy.mockResolvedValue(data);
    await render(); await click(button("Add worker option")); await select("harness", workerId);
    await select("model", `Qwen3.8_RTX2080ti_Strata::delegated:${binding.connectionId}:${binding.grantId}`);
    await select("thinking", "high"); await select("permission", "approve-reads");
    await click(container.querySelector("input[type=radio]")!);
    expect(button("Save workers").disabled).toBe(false);
    expect(preview().workers[0].selections[0]).toMatchObject({ model: "Qwen3.8_RTX2080ti_Strata", aiConnection: binding });
    await select("harness", workerId);
    expect(preview().workers[0].selections[0].aiConnection).toBeUndefined();
    expect(button("Save workers").disabled).toBe(true);
  });
  it("labels a CC Pocket Antigravity worker and saves its explicit Full access choice", async () => {
    const data = fixture();
    data.catalog = [{ agentId: workerId, name: "Antigravity worker", harness: "ccpocket_bridge", permissions: ["default", "full-access"],
      models: [{ id: "controller-host/antigravity/gemini-test", label: "Antigravity · gemini-test", thinking: ["low", "high"], speeds: ["standard"] }] }];
    api.workerPolicy.mockResolvedValue(data);
    await render(); await click(button("Add worker option"));
    expect(container.querySelector('[aria-label="Worker 1 harness"]')!.textContent).toContain("Antigravity · Antigravity worker");
    await select("harness", workerId); await select("model", "controller-host/antigravity/gemini-test");
    await select("thinking", "high"); await select("permission", "full-access");
    await click(container.querySelector("input[type=radio]")!);
    expect(button("Save workers").disabled).toBe(false);
    expect(preview().workers[0]).toMatchObject({ agentId: workerId, harness: "ccpocket_bridge",
      selections: [{ model: "controller-host/antigravity/gemini-test", thinking: "high", permission: "full-access", speed: "standard" }] });
  });

  it("tells a main agent what its native subagents use with the selected default", async () => {
    const initial = fixture(); initial.policy = { version: 2, defaultSelectionId: choiceId, workers: [{ agentId: workerId, harness: "codex_local",
      selections: [{ id: choiceId, model: "gpt-6.1-sol", thinking: "high", permission: "deny-all", speed: "fast" }] }] };
    api.workerPolicy.mockResolvedValue(initial);
    await render("codex");
    expect(container.querySelector('[aria-label="Native subagent model"]')!.textContent).toContain("Native subagents use gpt-6.1-sol (high) for fresh spawns");
    await act(async () => root.unmount()); root = createRoot(container);
    await render("claude");
    expect(container.querySelector('[aria-label="Native subagent model"]')!.textContent).toContain("main agent's own model: Codex gpt-6.1-sol cannot run as a Claude subagent");
    await act(async () => root.unmount()); root = createRoot(container);
    await render();
    expect(container.querySelector('[aria-label="Native subagent model"]')).toBeNull();
  });
  it("derives the subagent hint for every harness", () => {
    expect(subagentModelHint("codex", { harness: "agy_local", model: "gemini-4-hydrogen-high", thinking: "high" })).toContain("cannot run as a Codex subagent");
    expect(subagentModelHint("claude", { harness: "claude_local", model: "claude-sonnet-5-5", thinking: null })).toBe(
      "Native subagents use claude-sonnet-5-5, including Explore and Plan. It follows the main's subscription or Compass route and applies from the next turn.");
    expect(subagentModelHint("codex", { harness: "ccpocket_bridge", model: "remote-host-a/codex/gpt-6-astra", thinking: "high" })).toContain("Native subagents use gpt-6-astra (high)");
    expect(subagentModelHint("codex", { harness: "ccpocket_bridge", model: "remote-host-a/claude/sonnet", thinking: null })).toContain("Claude sonnet cannot run as a Codex subagent");
    expect(subagentModelHint("codex", undefined)).toBeNull();
  });
});
