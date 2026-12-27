// @vitest-environment jsdom

import { ChatModelContext, type ChatModelControl } from "./chat-model";
import { act } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { Agent } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accessApi, type CurrentBoardAccess } from "@/api/access";
import { agentsApi } from "@/api/agents";
import { ToastProvider, useToastState } from "@/context/ToastContext";
import { queryKeys } from "@/lib/queryKeys";
import { MainAgentModelPicker } from "./MainAgentModelPicker";
import { MAIN_AGENT_EFFORT_SAVE_DELAY } from "./main-agent-model";

const agent = {
  id: "agent-main", companyId: "company-1", name: "Data-mining", urlKey: "data-mining",
  adapterType: "ccpocket_bridge", defaultEnvironmentId: null,
  adapterConfig: {
    role: "main", hostId: "controller-host", provider: "codex",
    model: "controller-host/codex/gpt-6-sol", effort: "high", cwd: "/srv/data-mining",
  },
} as unknown as Agent;

const catalog = [
  { id: "controller-host/codex/gpt-6-sol", label: "GPT-6.1 Sol", source: "Subscription", efforts: ["low", "medium", "high", "xhigh"], serviceTiers: ["standard", "fast"] },
  { id: "controller-host/codex/compass-6.1-sol", label: "compass-6.1-sol", source: "Compass", efforts: [], serviceTiers: ["standard"] },
  { id: "controller-host/codex/gpt-6-astra", label: "gpt-6-astra", source: "Subscription", efforts: ["low", "medium"], serviceTiers: ["standard", "fast"] },
];

function boardAccess(role: "owner" | "operator" | "viewer"): CurrentBoardAccess {
  return {
    user: null, userId: "user-1", isInstanceAdmin: false, companyIds: ["company-1"],
    memberships: [{ companyId: "company-1", membershipRole: role, status: "active" }],
    source: "session", keyId: null,
  };
}

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let serverAgent: Agent = agent;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function settle() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
}

function ToastList() {
  const toasts = useToastState();
  return <ul data-testid="toasts">{toasts.map((toast) => <li key={toast.id} data-tone={toast.tone}>{toast.title}: {toast.body}</li>)}</ul>;
}

const save = vi.fn<ChatModelControl["save"]>();
const barrier: ChatModelControl["barrier"] = {};
function Harness({ mobile }: { mobile?: boolean }) {
  const { data } = useQuery({ queryKey: queryKeys.agents.list("company-1"), queryFn: async () => [serverAgent] });
  const current = data?.[0];
  return current ? <ChatModelContext.Provider value={{ key: "chat-1", save, barrier, selection: {
    model: String(current.adapterConfig.model), provider: current.adapterConfig.provider === "claude" ? "claude" : "codex",
    effort: "high", serviceTier: "standard",
  } }}><MainAgentModelPicker agent={current} defaults={agent.adapterConfig} companyId="company-1" mobile={mobile} /></ChatModelContext.Provider> : null;
}

function mockSavedUpdate() {
  return save.mockImplementation(async next => {
    serverAgent = { ...serverAgent, adapterConfig: { ...serverAgent.adapterConfig, ...next } };
  });
}

async function render(options: { role?: "owner" | "operator" | "viewer"; mobile?: boolean } = {}) {
  vi.spyOn(accessApi, "getCurrentBoardAccess").mockResolvedValue(boardAccess(options.role ?? "owner"));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  flushSync(() => root!.render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Harness mobile={options.mobile} />
        <ToastList />
      </ToastProvider>
    </QueryClientProvider>,
  ));
  await settle();
  return queryClient;
}

async function click(element: Element | null | undefined) {
  expect(element).toBeTruthy();
  flushSync(() => (element as HTMLElement).click());
  await settle();
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const pill = () => container!.querySelector<HTMLButtonElement>('[data-testid="main-agent-model-pill"]');
const pillEffort = () => container!.querySelector('[data-testid="main-agent-model-pill-effort"]')?.textContent ?? null;
const pillModel = () => container!.querySelector('[data-testid="main-agent-model-pill-model"]')?.textContent ?? null;
const slider = () => document.querySelector<HTMLInputElement>('input[aria-label="Effort"]');
const resetButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Revert changes"]');
const fastToggle = () => document.querySelector<HTMLButtonElement>('button[aria-label="Fast mode"]');
const pillFast = () => container!.querySelector('[data-testid="main-agent-model-pill-fast"]')?.textContent ?? null;
const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
const option = (name: string) => options().find((item) => item.textContent === name);

function setRange(range: HTMLInputElement, value: string) {
  flushSync(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(range, value);
    range.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function release(range: HTMLInputElement) {
  flushSync(() => range.dispatchEvent(new Event("pointerup", { bubbles: true })));
  await settle();
}

beforeEach(() => {
  serverAgent = agent;
  vi.spyOn(agentsApi, "adapterModels").mockResolvedValue(catalog);
  save.mockReset();
  vi.spyOn(agentsApi, "update");
});

afterEach(() => {
  expect(agentsApi.update).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  flushSync(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe("MainAgentModelPicker", () => {
  it.each([false, true])("keeps the Chat harness and saved billing while listing only the 5.6 families first (mobile %s)", async mobile => {
    const raw = "controller-host/claude/claude-opus-5-6";
    const family = "controller-host/claude/family:opus-5.6";
    const sonnet = "controller-host/claude/family:sonnet-5.6";
    const older = "controller-host/claude/family:opus-5.5";
    const local = "controller-host/claude/Qwen3.8";
    const source = "訂閱優先（Compass 備援）";
    serverAgent = { ...agent, adapterConfig: { ...agent.adapterConfig, provider: "claude", model: raw } };
    const mixedCatalog = [...catalog,
      { id: older, label: "Opus 5.5", source },
      { id: local, label: "Qwen3.8", source: "Local" },
      { id: sonnet, label: "Sonnet 5.6", source },
      { id: "controller-host/claude/claude-sonnet-5-6", label: "Sonnet 5.6（僅訂閱）", source: "Subscription" },
      { id: raw, label: "Opus 5.6（僅訂閱）", source: "Subscription", efforts: ["high"] },
      { id: family, label: "Opus 5.6", source, efforts: ["high"] },
    ];
    vi.mocked(agentsApi.adapterModels).mockResolvedValue(mixedCatalog);
    await render({ mobile });
    await click(pill());
    expect(document.querySelector('[aria-label="Harness"]')).toBeNull();
    expect(byTestId("main-agent-model-main-view")?.textContent).not.toContain("Use main defaults");
    expect(byTestId("main-agent-model-current")?.textContent).toBe("Opus 5.6（僅訂閱）");
    await click(byTestId("main-agent-model-current"));
    expect(options().map(m => m.title)).toEqual([family, sonnet, older, local]);
    expect(options().filter(m => m.tabIndex === 0)).toEqual([options()[0]]);
    expect(options().some(m => m.getAttribute("aria-selected") === "true")).toBe(false);
    expect([...document.querySelectorAll('[data-testid="main-agent-model-route"]')].map(el => el.textContent))
      .toEqual([source, "Local"]);
    expect(save).not.toHaveBeenCalled();
    await click(options()[0]);
    expect(save).toHaveBeenCalledExactlyOnceWith({ provider: "claude", model: family, effort: "high", serviceTier: "standard" });
    expect(byTestId("main-agent-model-current")?.textContent).toContain("Compass");
    expect(agentsApi.adapterModels).toHaveBeenCalledExactlyOnceWith("company-1", "ccpocket_bridge",
      expect.objectContaining({ provider: "claude" }));
  });

  it("restores same-harness main defaults without a harness selector", async () => {
    await render();
    await click(pill());
    expect(document.querySelector('[aria-label="Harness"]')).toBeNull();
    await click([...document.querySelectorAll("button")].find(button => button.textContent === "Use main defaults"));
    expect(save).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("uses a collapsed Codex member's capabilities and saves the same explicit selector", async () => {
    const model = "controller-host/codex/compass-6.1-sol";
    const family = {
      id: "controller-host/codex/family:gpt-6.1-sol", label: "GPT-6.1 Sol", efforts: ["high"], serviceTiers: [],
      collapsedMembers: [{ id: model, source: "Compass", efforts: ["high", "xhigh"], serviceTiers: ["fast"] }],
    };
    serverAgent = { ...agent, adapterConfig: { ...agent.adapterConfig, model, effort: "xhigh", serviceTier: "fast" } };
    vi.mocked(agentsApi.adapterModels).mockResolvedValue([family]);
    const update = mockSavedUpdate();
    await render();
    await click(pill());
    expect(slider()?.getAttribute("aria-valuetext")).toBe("Extra high");
    expect(fastToggle()?.getAttribute("title")).toBe("Fast mode is on");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(update).not.toHaveBeenCalled();

    setRange(slider()!, "1");
    await release(slider()!);
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ model, effort: "high" }));
    expect(serverAgent.adapterConfig.serviceTier).toBe("fast");

    await click(byTestId("main-agent-model-current"));
    expect(options().map((item) => [item.title, item.getAttribute("aria-selected"), item.tabIndex]))
      .toEqual([[family.id, "false", 0]]);
    await click(options()[0]);
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ model: family.id, effort: "high", serviceTier: "standard" }));
  });

  it("refreshes an expired Bridge catalog when the picker reopens", async () => {
    const queryClient = await render();
    await click(pill());
    expect(agentsApi.adapterModels).toHaveBeenCalledTimes(1);
    await click(pill());
    const key = queryKeys.agents.adapterModels(agent.companyId, agent.adapterType, null,
      JSON.stringify(["controller-host", "codex", agent.id]));
    queryClient.setQueryData(key, catalog, { updatedAt: Date.now() - 61_000 });
    vi.mocked(agentsApi.adapterModels).mockResolvedValueOnce(catalog.slice(1));
    expect(agentsApi.adapterModels).toHaveBeenCalledTimes(1);
    await click(pill());
    expect(agentsApi.adapterModels).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("isn't offered");
  });

  it("shows the saved effort and a compact model name without loading the Bridge catalog", async () => {
    await render();
    expect(pillEffort()).toBe("High");
    // Before the catalog loads, the qualified ID is humanized without its host/provider prefix.
    expect(pillModel()).toBe("GPT-6 Sol");
    expect(pill()!.getAttribute("aria-label")).toBe("Effort and model: High, GPT-6 Sol");
    expect(pill()!.querySelector("svg")).not.toBeNull();
    expect(agentsApi.adapterModels).not.toHaveBeenCalled();
  });

  it("keeps catalog data separate for two agents pinned to the same host", async () => {
    const queryClient = await render();
    await click(pill());
    expect(agentsApi.adapterModels).toHaveBeenCalledTimes(1);
    await act(async () => queryClient.setQueryData(queryKeys.agents.list("company-1"), [{ ...agent, id: "another-agent" }]));
    await settle();
    expect(agentsApi.adapterModels).toHaveBeenLastCalledWith("company-1", "ccpocket_bridge",
      { environmentId: null, hostId: "controller-host", provider: "codex", agentId: "another-agent" });
    const catalogs = queryClient.getQueryCache().findAll().filter(query => query.queryKey.includes("adapter-models"));
    expect(catalogs).toHaveLength(2);
  });

  it("keeps ordinary company discovery for an agent without an explicit saved host", async () => {
    serverAgent = { ...agent, adapterConfig: { ...agent.adapterConfig, hostId: undefined } };
    await render();
    await click(pill());
    expect(agentsApi.adapterModels).toHaveBeenLastCalledWith("company-1", "ccpocket_bridge",
      { environmentId: null, hostId: undefined, provider: "codex", agentId: undefined });
  });

  it("opens a compact English panel with a slider, a model link and no Apply button", async () => {
    await render();
    await click(pill());
    expect(agentsApi.adapterModels).toHaveBeenCalledWith("company-1", "ccpocket_bridge",
      { environmentId: null, hostId: "controller-host", provider: "codex", agentId: "agent-main" });
    const panel = byTestId("main-agent-model-popover")!;
    expect(byTestId("main-agent-model-effort")!.textContent).toBe("High");
    expect(byTestId("main-agent-model-current")!.textContent).toBe("GPT-6.1 Sol");
    expect(byTestId("main-agent-model-hint")!.textContent).toBe("Applies to the next new turn in this Chat only.");
    const range = slider()!;
    expect(range.max).toBe("4");
    expect(range.value).toBe("3");
    expect(range.getAttribute("aria-valuetext")).toBe("High");
    // The header names the current stop; there are no tick labels, Apply button or Chinese copy.
    expect(panel.textContent).not.toMatch(/Low|Medium|Extra high/);
    expect([...panel.querySelectorAll("button")].some((button) => /apply/i.test(button.textContent ?? ""))).toBe(false);
    expect(panel.textContent).not.toMatch(/[㐀-鿿]/);
    expect(resetButton()!.disabled).toBe(true);
    expect(document.activeElement).toBe(range);
  });

  it.each([false, true])("picks a model from the grouped model view and saves it immediately (mobile: %s)", async (mobile) => {
    const update = mockSavedUpdate();
    await render({ mobile });
    await click(pill());
    if (mobile) expect(byTestId("main-agent-model-sheet")).not.toBeNull();
    await click(byTestId("main-agent-model-current"));

    expect(byTestId("main-agent-model-main-view")).toBeNull();
    expect(byTestId("main-agent-model-models-view")!.textContent).toContain("Model");
    expect([...document.querySelectorAll('[data-testid="main-agent-model-route"]')].map((item) => item.textContent))
      .toEqual(["Subscription", "Compass"]);
    // Bridge order within each route; clean names without per-row route labels.
    expect(options().map((item) => item.textContent)).toEqual(["GPT-6.1 Sol", "GPT-6 Astra", "6.1 Sol"]);
    expect(option("GPT-6.1 Sol")!.getAttribute("aria-selected")).toBe("true");
    expect(option("GPT-6.1 Sol")!.querySelector("svg")).not.toBeNull();
    expect(option("GPT-6 Astra")!.querySelector("svg")).toBeNull();
    expect(document.activeElement).toBe(option("GPT-6.1 Sol"));

    await click(option("GPT-6 Astra"));
    expect(update).toHaveBeenCalledTimes(1);
    // The stored ID stays qualified; "high" is not offered by GPT-6 Astra, so effort falls back to the model default.
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ model: "controller-host/codex/gpt-6-astra", effort: "" }));
    expect(byTestId("main-agent-model-main-view")).not.toBeNull();
    expect(byTestId("main-agent-model-current")!.textContent).toBe("GPT-6 Astra");
    expect(byTestId("main-agent-model-effort")!.textContent).toBe("Default");
    expect(document.activeElement).toBe(byTestId("main-agent-model-current"));
    expect(pillModel()).toBe("GPT-6 Astra");
    expect(pillEffort()).toBeNull();
  });

  it("moves through models with arrow keys and returns with Back", async () => {
    const update = mockSavedUpdate();
    await render();
    await click(pill());
    await click(byTestId("main-agent-model-current"));
    const list = document.querySelector('[role="listbox"]')!;
    flushSync(() => list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(document.activeElement).toBe(option("GPT-6 Astra"));
    flushSync(() => list.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })));
    expect(document.activeElement).toBe(option("6.1 Sol"));
    expect(options().map((item) => item.tabIndex)).toEqual([0, -1, -1]);

    await click(document.querySelector('button[aria-label="Back"]'));
    expect(byTestId("main-agent-model-main-view")).not.toBeNull();
    expect(document.activeElement).toBe(byTestId("main-agent-model-current"));
    expect(update).not.toHaveBeenCalled();
  });

  it("saves the effort as soon as the slider is released", async () => {
    const update = mockSavedUpdate();
    await render();
    await click(pill());
    setRange(slider()!, "4");
    expect(slider()!.getAttribute("aria-valuetext")).toBe("Extra high");
    expect(byTestId("main-agent-model-effort")!.textContent).toBe("Extra high");
    expect(update).not.toHaveBeenCalled();

    await release(slider()!);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ model: "controller-host/codex/gpt-6-sol", effort: "xhigh" }));
    expect(pillEffort()).toBe("Extra high");
    expect(byTestId("main-agent-model-popover")).not.toBeNull();
  });

  it("collapses rapid keyboard changes into one debounced save", async () => {
    const update = mockSavedUpdate();
    await render();
    await click(pill());
    setRange(slider()!, "2");
    setRange(slider()!, "1");
    await settle();
    expect(update).not.toHaveBeenCalled();

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, MAIN_AGENT_EFFORT_SAVE_DELAY + 50)); });
    await settle();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ model: "controller-host/codex/gpt-6-sol", effort: "low" }));
  });

  it("saves a pending slider change when Escape closes the picker and returns focus to the pill", async () => {
    const update = mockSavedUpdate();
    await render();
    await click(pill());
    setRange(slider()!, "2");
    flushSync(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await settle();
    expect(byTestId("main-agent-model-popover")).toBeNull();
    expect(document.activeElement).toBe(pill());
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ model: "controller-host/codex/gpt-6-sol", effort: "medium" }));
  });

  it("reverts to the setting from when the picker opened", async () => {
    const update = mockSavedUpdate();
    await render();
    await click(pill());
    setRange(slider()!, "4");
    await release(slider()!);
    expect(resetButton()!.disabled).toBe(false);

    await click(resetButton());
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ model: "controller-host/codex/gpt-6-sol", effort: "high" }));
    expect(slider()!.getAttribute("aria-valuetext")).toBe("High");
    expect(resetButton()!.disabled).toBe(true);
    expect(document.activeElement).toBe(slider());
  });

  it("saves a change made during a running save after it, against the value just stored", async () => {
    const resolvers: Array<() => void> = [];
    const update = save.mockImplementation(() => new Promise<void>((resolve) => {
      resolvers.push(() => resolve());
    }));
    await render();
    await click(pill());
    setRange(slider()!, "4");
    await release(slider()!);
    expect(byTestId("main-agent-model-saving")).not.toBeNull();
    expect(pill()!.getAttribute("aria-busy")).toBe("true");
    setRange(slider()!, "2");
    await release(slider()!);
    expect(update).toHaveBeenCalledTimes(1);

    // The lightning toggle shows the spinner in place of its icon while saving.
    expect(fastToggle()!.contains(byTestId("main-agent-model-saving"))).toBe(true);
    await act(async () => { resolvers.shift()!(); });
    await settle();
    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ model: "controller-host/codex/gpt-6-sol", effort: "medium" }));
    await act(async () => { resolvers.shift()!(); });
    await settle();
    expect(byTestId("main-agent-model-saving")).toBeNull();
    expect(pillEffort()).toBe("Medium");
    expect(container!.querySelector('[data-testid="toasts"] li')).toBeNull();
  });

  it("hides the effort slider when the selected model reports no efforts", async () => {
    mockSavedUpdate();
    await render();
    await click(pill());
    expect(slider()).not.toBeNull();
    await click(byTestId("main-agent-model-current"));
    await click(option("6.1 Sol"));
    expect(slider()).toBeNull();
    expect(byTestId("main-agent-model-effort")!.textContent).toBe("Default");
    expect(pillModel()).toBe("6.1 Sol");
  });

  it.each([false, true])("toggles fast mode with the lightning button and marks the pill (mobile: %s)", async (mobile) => {
    const update = mockSavedUpdate();
    await render({ mobile });
    expect(pillFast()).toBeNull();
    await click(pill());
    const toggle = fastToggle()!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-disabled")).toBe("false");
    expect(toggle.title).toBe("Fast mode is off");
    expect(toggle.querySelector("svg")).not.toBeNull();
    expect(toggle.classList.contains("main-agent-model-accent")).toBe(false);

    await click(toggle);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ model: "controller-host/codex/gpt-6-sol", effort: "high", serviceTier: "fast" }));
    expect(fastToggle()!.getAttribute("aria-pressed")).toBe("true");
    expect(fastToggle()!.title).toBe("Fast mode is on");
    expect(fastToggle()!.classList.contains("main-agent-model-accent")).toBe(true);
    expect(pillFast()).toBe("Fast");
    expect(pill()!.getAttribute("aria-label")).toBe("Effort and model: High, GPT-6.1 Sol, Fast");
    expect(resetButton()!.disabled).toBe(false);

    await click(fastToggle());
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ model: "controller-host/codex/gpt-6-sol", effort: "high", serviceTier: "standard" }));
    expect(fastToggle()!.getAttribute("aria-pressed")).toBe("false");
    expect(pillFast()).toBeNull();
  });

  it("mutes fast mode for a model without the fast tier", async () => {
    const update = mockSavedUpdate();
    await render();
    await click(pill());
    await click(byTestId("main-agent-model-current"));
    await click(option("6.1 Sol"));
    expect(update).toHaveBeenCalledTimes(1);
    const toggle = fastToggle()!;
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.title).toBe("This model has no fast tier");
    await click(toggle);
    expect(update).toHaveBeenCalledTimes(1);
    expect(pillFast()).toBeNull();
  });

  it("saves standard when switching from fast mode to a model without the fast tier", async () => {
    serverAgent = { ...agent, adapterConfig: { ...agent.adapterConfig, serviceTier: "fast" } } as Agent;
    const update = mockSavedUpdate();
    await render();
    // The pill shows fast mode before the catalog loads.
    expect(pillFast()).toBe("Fast");
    expect(pill()!.getAttribute("aria-label")).toBe("Effort and model: High, GPT-6 Sol, Fast");
    await click(pill());
    expect(fastToggle()!.getAttribute("aria-pressed")).toBe("true");
    await click(byTestId("main-agent-model-current"));
    // A model that also offers fast keeps it; the tier is not rewritten.
    await click(option("GPT-6 Astra"));
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ model: "controller-host/codex/gpt-6-astra", effort: "" }));
    expect(pillFast()).toBe("Fast");
    await click(byTestId("main-agent-model-current"));
    await click(option("6.1 Sol"));
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ model: "controller-host/codex/compass-6.1-sol", effort: "", serviceTier: "standard" }));
    expect(fastToggle()!.getAttribute("aria-pressed")).toBe("false");
    expect(pillFast()).toBeNull();
    expect(serverAgent.adapterConfig).toMatchObject({ serviceTier: "standard" });
  });

  it("does not save over fast mode changed elsewhere", async () => {
    const update = save.mockRejectedValue(new Error("Chat model changed elsewhere"));
    await render();
    await click(pill());
    await click(fastToggle());
    expect(update).toHaveBeenCalledOnce();
    expect(container!.querySelector('[data-testid="toasts"] li')!.textContent).toContain("changed elsewhere");
    expect(fastToggle()!.getAttribute("aria-pressed")).toBe("false");
  });

  it("shows the same pill, read-only, to viewers without agent configuration access", async () => {
    await render({ role: "viewer" });
    expect(pill()).toBeNull();
    const readOnly = container!.querySelector('[data-testid="main-agent-model-readonly"]')!;
    expect(readOnly.textContent).toBe("High·GPT-6 Sol");
    expect(readOnly.tagName).toBe("SPAN");
    expect(readOnly.querySelector("button, svg")).toBeNull();
    expect(agentsApi.adapterModels).not.toHaveBeenCalled();
  });

  it("shows fast mode on the read-only pill", async () => {
    serverAgent = { ...agent, adapterConfig: { ...agent.adapterConfig, serviceTier: "fast" } } as Agent;
    await render({ role: "viewer" });
    expect(container!.querySelector('[data-testid="main-agent-model-readonly"]')!.textContent).toBe("High·GPT-6 Sol·Fast");
  });

  it("reverts the optimistic selection and reports a failed save", async () => {
    let reject!: (error: Error) => void;
    save.mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }) as never);
    await render({ role: "operator" });
    await click(pill());
    await click(byTestId("main-agent-model-current"));
    await click(option("GPT-6 Astra"));
    expect(pillModel()).toBe("GPT-6 Astra");
    expect(byTestId("main-agent-model-saving")).not.toBeNull();

    reject(new Error("Agent configuration changed while you were editing."));
    await settle();
    expect(byTestId("main-agent-model-saving")).toBeNull();
    expect(pillModel()).toBe("GPT-6.1 Sol");
    expect(byTestId("main-agent-model-current")!.textContent).toBe("GPT-6.1 Sol");
    expect(byTestId("main-agent-model-effort")!.textContent).toBe("High");
    const toast = container!.querySelector('[data-testid="toasts"] li')!;
    expect(toast.getAttribute("data-tone")).toBe("error");
    expect(toast.textContent).toBe("Couldn't change the model: Agent configuration changed while you were editing.");
  });

  it("does not save over a model changed elsewhere", async () => {
    const update = save.mockRejectedValue(new Error("Chat model changed elsewhere"));
    await render();
    await click(pill());
    await click(byTestId("main-agent-model-current"));
    await click(option("GPT-6 Astra"));
    expect(update).toHaveBeenCalledOnce();
    expect(container!.querySelector('[data-testid="toasts"] li')!.textContent).toContain("changed elsewhere");
  });
});
