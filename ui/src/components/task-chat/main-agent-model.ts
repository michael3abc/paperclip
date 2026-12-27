import type { Agent } from "@paperclipai/shared";
import type { AdapterModel } from "@/api/agents";
import type { CurrentBoardAccess } from "@/api/access";

/**
 * Project main agents are CC Pocket Bridge agents with `adapterConfig.role === "main"`.
 * Chat selection is scoped to the conversation and applies to its next new turn.
 */
export const BRIDGE_ADAPTER_TYPE = "ccpocket_bridge";
export const MAIN_AGENT_MODEL_CATALOG_STALE_TIME = 60_000;

/** Slider changes are saved once the effort has rested this long (milliseconds). */
export const MAIN_AGENT_EFFORT_SAVE_DELAY = 400;

/** Codex service tier saved as `adapterConfig.serviceTier`; anything but "fast" runs at standard. */
export type MainAgentServiceTier = "standard" | "fast";

export interface MainAgentModelSelection {
  /** Qualified Bridge model ID (`<host>/<provider>/<model>`), stored verbatim. */
  model: string;
  inherit?: boolean;
  /** Empty string means the model's own default effort. */
  effort: string;
  serviceTier: MainAgentServiceTier;
}

export interface MainAgentModelScope extends MainAgentModelSelection {
  hostId: string;
  provider: string;
}

/** The Bridge catalog response carries capability metadata beyond the shared AdapterModel fields. */
type BridgeModelCapabilities = Partial<AdapterModel> & { efforts?: unknown; serviceTiers?: unknown };
export type BridgeCatalogModel = AdapterModel & BridgeModelCapabilities & { collapsedMembers?: unknown };

type CatalogScope = Pick<MainAgentModelScope, "hostId" | "provider">;

export function isBridgeMainAgent(agent: Agent | null | undefined): agent is Agent {
  return Boolean(agent && agent.adapterType === BRIDGE_ADAPTER_TYPE
    && (agent.adapterConfig as { role?: unknown } | null | undefined)?.role === "main");
}

function configString(config: Record<string, unknown> | null | undefined, key: string): string {
  const value = config?.[key];
  return typeof value === "string" ? value.trim() : "";
}

export function readMainAgentModelScope(config: Record<string, unknown> | null | undefined): MainAgentModelScope {
  const model = configString(config, "model");
  const parts = model.split("/");
  return {
    hostId: configString(config, "hostId"),
    provider: configString(config, "provider") || (parts.length >= 3 && parts[1] === "claude" ? "claude" : "codex"),
    model,
    effort: configString(config, "effort"),
    serviceTier: configString(config, "serviceTier") === "fast" ? "fast" : "standard",
  };
}

export function sameSelection(a: MainAgentModelSelection, b: MainAgentModelSelection): boolean {
  return !!a.inherit === !!b.inherit && a.model === b.model && a.effort === b.effort && a.serviceTier === b.serviceTier;
}

/**
 * Tooltip for Plan mode on a Codex main agent. The browser cannot see the host Bridge's protocol capabilities, so the
 * option stays enabled and says what an older Bridge does with it.
 */
export const NATIVE_PLAN_CODEX_HINT =
  "Plan mode in Codex needs a CC Pocket Bridge with Codex plan support (codex_plan_client_drive_v1). If unavailable, no message is sent.";

export interface MainAgentNativePlan {
  /** English tooltip shown with the option; null when nothing needs explaining. */
  hint: string | null;
}

/**
 * Native plan runs the harness's own plan mode and shows its plan here for approval: Claude implements in the same
 * turn, Codex in a follow-up turn of the same run. The provider is the saved `provider`, else the qualified model's
 * provider segment.
 */
export function mainAgentNativePlan(agent: Agent): MainAgentNativePlan {
  const config = agent.adapterConfig as Record<string, unknown> | null | undefined;
  const segments = configString(config, "model").split("/");
  const provider = configString(config, "provider") || (segments.length >= 3 ? segments[1]! : "");
  return { hint: provider === "claude" ? null : NATIVE_PLAN_CODEX_HINT };
}

/**
 * Keep the Bridge order and IDs. The scoped catalog already returns only the selected
 * host and executor; the prefix check keeps the provider fixed even if an older Bridge
 * adapter returns every host's models.
 */
export function bridgeCatalogForScope(models: readonly BridgeCatalogModel[], scope: CatalogScope) {
  const prefix = `${scope.hostId}/${scope.provider}/`;
  return models.filter((model) => typeof model?.id === "string" &&
    (scope.hostId ? model.id.startsWith(prefix) : model.id.split("/", 3)[1] === scope.provider));
}

function isCapabilityList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.trim().length > 0);
}

/** A saved explicit selector can use its own capabilities when a routing family hides it. */
export function bridgeCollapsedModelCapabilities(
  modelId: string, catalog: readonly BridgeCatalogModel[], scope: CatalogScope,
): BridgeModelCapabilities | undefined {
  if (!scope.hostId || scope.provider !== "codex") return undefined;
  const prefix = `${scope.hostId}/${scope.provider}/`;
  const familyPrefix = `${prefix}family:`;
  if (!modelId.startsWith(prefix) || modelId.length === prefix.length || modelId.startsWith(familyPrefix)) return undefined;

  for (const family of catalog) {
    if (!family.id.startsWith(familyPrefix) || !Array.isArray(family.collapsedMembers)) continue;
    for (const value of family.collapsedMembers as unknown[]) {
      if (!value || typeof value !== "object") continue;
      const member = value as Record<string, unknown>;
      if (member.id === modelId && (member.source === "Subscription" || member.source === "Compass")
        && isCapabilityList(member.efforts) && isCapabilityList(member.serviceTiers)) {
        return { id: modelId, source: member.source, efforts: member.efforts, serviceTiers: member.serviceTiers };
      }
    }
  }
  return undefined;
}

export function bridgeModelEfforts(model: BridgeModelCapabilities | undefined): string[] {
  if (!model || !Array.isArray(model.efforts)) return [];
  return [...new Set(model.efforts.filter((value): value is string => typeof value === "string" && value.trim().length > 0))];
}

/** Whether the catalog entry offers the fast service tier (Codex models and route families that report it). */
export function bridgeModelHasFastTier(model: BridgeModelCapabilities | undefined): boolean {
  return Boolean(model && Array.isArray(model.serviceTiers) && model.serviceTiers.includes("fast"));
}

/** The model part of a qualified `<host>/<provider>/<model>` ID. */
export function unqualifiedBridgeModelId(modelId: string, scope: CatalogScope): string {
  const prefix = `${scope.hostId}/${scope.provider}/`;
  if (scope.hostId && modelId.startsWith(prefix)) return modelId.slice(prefix.length);
  const parts = modelId.split("/");
  return parts.length >= 3 ? parts.slice(2).join("/") : modelId;
}

/** Bare Bridge aliases that name a Claude family rather than a version. */
const MODEL_ALIASES: Record<string, string> = {
  default: "Default", opus: "Claude Opus", sonnet: "Claude Sonnet", haiku: "Claude Haiku", fable: "Claude Fable",
};
const ACRONYMS: Record<string, string> = { gpt: "GPT", glm: "GLM", oss: "OSS" };
const HARDWARE_SUFFIXES: Record<string, string> = { ti: "Ti", super: "Super", xt: "XT" };

function capitalize(word: string): string {
  return word ? word[0]!.toUpperCase() + word.slice(1) : word;
}

function humanizeWords(id: string): string {
  const words: string[] = [];
  const hardware: string[] = [];
  for (const part of id.split(/[-_\s]+/).filter(Boolean)) {
    // GPU tags such as RTX2080ti describe where a local model runs, not its name.
    const gpu = /^(rtx|gtx|rx)(\d+)(ti|super|xt)?$/i.exec(part);
    if (gpu) {
      hardware.push([gpu[1]!.toUpperCase(), gpu[2]!, gpu[3] ? HARDWARE_SUFFIXES[gpu[3].toLowerCase()]! : ""].filter(Boolean).join(" "));
      continue;
    }
    // A lowercase family glued to its version: opus5.5 -> opus 5.5.
    const glued = /^([a-z]{2,})(\d+(?:\.\d+)*)$/.exec(part);
    if (glued && !ACRONYMS[glued[1]!]) words.push(glued[1]!, glued[2]!);
    else words.push(part);
  }
  // Short numeric runs are dotted versions: fable-5-1 -> Fable 5.1 (dates stay whole).
  const merged: string[] = [];
  for (const word of words) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && /^\d{1,2}$/.test(previous) && /^\d{1,2}$/.test(word)) merged[merged.length - 1] = `${previous}.${word}`;
    else merged.push(word);
  }
  const out: string[] = [];
  for (let index = 0; index < merged.length; index += 1) {
    const word = merged[index]!;
    const acronym = ACRONYMS[word.toLowerCase()];
    const next = merged[index + 1];
    if (acronym && next && /^\d/.test(next)) {
      out.push(`${acronym}-${next}`);
      index += 1;
    } else if (acronym) {
      out.push(acronym);
    } else {
      out.push(word === word.toLowerCase() ? capitalize(word) : word);
    }
  }
  const name = out.join(" ");
  return hardware.length ? `${name} (${hardware.join(", ")})`.trim() : name;
}

/**
 * Readable name for an unqualified Bridge model ID. Compass routes drop their `compass-`
 * prefix (the picker groups them under Compass) and a bracketed context tag becomes a
 * suffix: `claude-fable-5-1[1m]` -> "Claude Fable 5.1 · 1M".
 */
export function humanizeBridgeModelId(rawId: string): string {
  let id = rawId.trim();
  if (!id) return "";
  let context = "";
  const bracket = /\[([^\]]+)\]$/.exec(id);
  if (bracket) {
    context = bracket[1]!.trim().toUpperCase();
    id = id.slice(0, bracket.index).trim();
  }
  // Route-router families (`family:opus`) show only the family name.
  id = id.replace(/^family:/i, "");
  const compass = /^compass[-_]/i.test(id);
  if (compass) id = id.replace(/^compass[-_]/i, "");
  const name = (!compass ? MODEL_ALIASES[id.toLowerCase()] : undefined) ?? humanizeWords(id);
  if (!name) return rawId.trim();
  return context ? `${name} · ${context}` : name;
}

/** Catalog labels that merely repeat or resemble the ID are not human labels. */
function isHumanModelLabel(label: string, modelId: string, unqualified: string): boolean {
  if (!label) return false;
  const lower = label.toLowerCase();
  if (lower === modelId.toLowerCase() || lower === unqualified.toLowerCase()) return false;
  if (/\s/.test(label)) return true;
  if (/[_[\]/]/.test(label)) return false;
  return label !== lower;
}

// The Bridge supplies this billing route separately from the family name.
const SUBSCRIPTION_FIRST = "訂閱優先（Compass 備援）";

export function bridgeModelDisplayName(modelId: string, catalog: readonly BridgeCatalogModel[], scope: CatalogScope): string {
  if (!modelId) return "";
  const unqualified = unqualifiedBridgeModelId(modelId, scope);
  const model = catalog.find((entry) => entry.id === modelId);
  const label = model?.label?.trim() ?? "";
  const name = isHumanModelLabel(label, modelId, unqualified) ? label : humanizeBridgeModelId(unqualified);
  return scope.provider === "claude" && model?.source?.trim() === SUBSCRIPTION_FIRST && !name.includes("Compass")
    ? `${name}（Compass 備援）` : name;
}

/** The composer pill drops the redundant vendor word: "Claude Opus" -> "Opus". */
export function compactBridgeModelName(displayName: string): string {
  const compact = displayName.replace(/^Claude\s+/, "");
  return compact || displayName;
}

const ROUTE_LABELS: Record<string, string> = { subscription: "Subscription", compass: "Compass", local: "Local" };
const ROUTE_ORDER = [SUBSCRIPTION_FIRST.toLowerCase(), "subscription", "compass", "local"];

/** The model's billing route from the catalog `source`, or Compass by its ID prefix. */
export function bridgeModelRoute(model: BridgeCatalogModel, scope: CatalogScope): string | null {
  const source = model.source?.trim();
  if (source) return ROUTE_LABELS[source.toLowerCase()] ?? source;
  return /^compass[-_]/i.test(unqualifiedBridgeModelId(model.id, scope)) ? ROUTE_LABELS.compass! : null;
}

export interface BridgeCatalogGroup {
  key: string;
  /** Null when the catalog reports no billing routes at all. */
  label: string | null;
  models: BridgeCatalogModel[];
}

/** Filter only the choices. Saved selectors still need the full catalog for labels and capabilities. */
export function groupBridgeCatalog(models: readonly BridgeCatalogModel[], scope: CatalogScope): BridgeCatalogGroup[] {
  const groups = new Map<string, BridgeCatalogGroup>();
  for (const model of models) {
    const route = bridgeModelRoute(model, scope);
    if (scope.provider === "claude" && route === "Subscription"
      && /^claude-(opus|sonnet)-5-6$/.test(unqualifiedBridgeModelId(model.id, scope))) continue;
    const key = route?.toLowerCase() ?? "";
    let group = groups.get(key);
    if (!group) {
      group = { key, label: route, models: [] };
      groups.set(key, group);
    }
    group.models.push(model);
  }
  if (scope.provider === "claude") {
    const priority = (model: BridgeCatalogModel) => {
      const id = unqualifiedBridgeModelId(model.id, scope);
      return id === "family:opus-5.6" ? 0 : id === "family:sonnet-5.6" ? 1 : 2;
    };
    groups.get(SUBSCRIPTION_FIRST.toLowerCase())?.models.sort((a, b) => priority(a) - priority(b));
  }
  const rank = (key: string) => {
    if (!key) return ROUTE_ORDER.length + 2;
    const known = ROUTE_ORDER.indexOf(key);
    return known >= 0 ? known : ROUTE_ORDER.length + 1;
  };
  const list = [...groups.values()].sort((a, b) => rank(a.key) - rank(b.key));
  const routed = list.some((group) => group.key);
  return list.map((group) => (group.key || !routed ? group : { ...group, label: "Other" }));
}

const EFFORT_LABELS: Record<string, string> = {
  off: "Off", none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High",
  xhigh: "Extra high", max: "Max", ultra: "Ultra",
};

export function mainAgentEffortLabel(effort: string): string {
  if (!effort) return "Default";
  return EFFORT_LABELS[effort] ?? capitalize(effort);
}

/** When a newly chosen model does not offer the current effort, fall back to the model default. */
export function effortForModel(effort: string, efforts: readonly string[]): string {
  return effort && efforts.includes(effort) ? effort : "";
}

/** Fast stays on only for a model that offers it; any other model runs at standard. */
export function serviceTierForModel(serviceTier: MainAgentServiceTier, model: BridgeCatalogModel | undefined): MainAgentServiceTier {
  return serviceTier === "fast" && bridgeModelHasFastTier(model) ? "fast" : "standard";
}

/**
 * Presentation hint only: mirrors the default `agents:configure` grants of the viewer's
 * company role (and local/instance-admin access). The server's `agent_config:update`
 * check stays authoritative; a denied save reverts and reports the error.
 */
export function canEditAgentConfiguration(access: CurrentBoardAccess | null | undefined, companyId: string): boolean {
  if (!access) return false;
  if (access.source === "local_implicit" || access.isInstanceAdmin) return true;
  const membership = access.memberships?.find((item) => item.companyId === companyId && item.status === "active");
  return ["owner", "admin", "operator", "member"].includes(membership?.membershipRole ?? "");
}
