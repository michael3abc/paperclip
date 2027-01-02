import type { CostByProviderModel } from "@paperclipai/shared";

/**
 * Split model spend into two wholes for the dashboard pies:
 *
 * - Compass: the recorded (estimated, list-price) cost of runs that went
 *   through the Compass gateway.
 * - Subscription: slices use the API list-price estimate of recorded tokens,
 *   not the subscription fee or money charged per run.
 *
 * Model IDs are folded into families so `opus`, `opus[1m]` and
 * `compass-opus5.5[1m]` read as one slice and keep one color in both pies.
 */

const SUBSCRIPTION_BILLING_TYPES = new Set(["subscription_included", "subscription_overage"]);

/** USD per million tokens: [input, cache read, output]. Existing public list
 * prices, matching server rate cards (anthropic-pricing.ts,
 * compass-pricing.ts, codex-pricing.ts) and the current Bridge aliases.
 * Standard processing is assumed; cache writes are not separately recorded. */
type Rates = readonly [number, number, number];

interface Family {
  key: string;
  label: string;
}

const ASTRA_63_FAMILY = { key: "gpt-6.3-astra", label: "GPT-6.3 Astra" };

const FAMILIES: ReadonlyArray<{ test: RegExp } & Family> = [
  { test: /(?:^|\/)(?:claude-opus-5-6|compass-opus5\.6)(?:\[1m\])?$/i, key: "opus-5.6", label: "Opus 5.6" },
  { test: /(?:^|\/)(?:claude-sonnet-5-6|compass-sonnet5\.6)(?:\[1m\])?$/i, key: "sonnet-5.6", label: "Sonnet 5.6" },
  { test: /opus(?!-?5[.-](?!5\b))/i, key: "opus", label: "Opus 5.5" },
  { test: /sonnet(?!-?5[.-](?!5\b))/i, key: "sonnet", label: "Sonnet 5.5" },
  { test: /haiku/i, key: "haiku", label: "Haiku 4.5" },
  { test: /^(?:fable|claude-fable-5-2|compass-fable5\.2)(?:\[1m\])?$/i, key: "fable-5.2", label: "Fable 5.2" },
  { test: /(^|[-/])(gpt-)?6\.3-astra$/i, ...ASTRA_63_FAMILY },
  { test: /(^|[-/])(gpt-)?6\.2-astra$/i, key: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
  { test: /(^|[-/])(gpt-)?6\.2-sol$/i, key: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { test: /(^|[-/])(gpt-)?6-astra$/i, key: "gpt-6-astra", label: "GPT-6 Astra" },
  { test: /(^|[-/])(gpt-)?6\.1-sol$/i, key: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
  { test: /(^|[-/])(gpt-)?6-sol$/i, key: "gpt-6-sol", label: "GPT-6 Sol" },
  { test: /(^|[-/])(gpt-)?6-luna$/i, key: "gpt-6-luna", label: "GPT-6 Luna" },
  { test: /(^|[-/])(gpt-)?6\.1-terra$/i, key: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { test: /gemini-3\.8-flash/i, key: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
  { test: /gemini-4-hydrogen/i, key: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
  { test: /gemini-4-argon/i, key: "gemini-4-argon", label: "Gemini 4 Argon" },
];

// Family matching controls grouping and color only. Prices require a known,
// exact model or current Bridge alias; future/unknown family members stay unpriced.
// Standard list prices checked 2026-12-29 at https://platform.claude.com/docs/en/about-claude/pricing
// and https://developers.openai.com/api/docs/pricing. The 1M Fable selector uses the same rate.
const FABLE_52: Rates = [8, 0.2, 40];
const ASTRA_63: Rates = [8, 0.4, 40];
const OPUS_55_56: Rates = [4, 0.2, 20];
const SONNET_55_56: Rates = [2, 0.1, 10];
const TERRA_61: Rates = [1, 0.05, 5];
// https://ai.google.dev/gemini-api/docs/pricing and https://cloud.google.com/model-garden/pricing
const HYDROGEN: Rates = [1.5, 0.075, 7.5];
const ARGON: Rates = [4, 0.2, 20];
const FLASH_38: Rates = [1.5, 0.15, 7.5];
const FLASH_38_PROMO: Rates = [0.75, 0.075, 3.75];
const SUBSCRIPTION_RATES: Readonly<Record<string, Rates>> = {
  fable: FABLE_52,
  "fable[1m]": FABLE_52,
  "claude-fable-5-2": FABLE_52,
  "claude-fable-5-2[1m]": FABLE_52,
  "compass-fable5.2": FABLE_52,
  "compass-fable5.2[1m]": FABLE_52,
  "gpt-6.3-astra": ASTRA_63,
  "compass-6.3-astra": ASTRA_63,
  opus: OPUS_55_56,
  "opus[1m]": OPUS_55_56,
  "claude-opus-5-5": OPUS_55_56,
  "compass-opus5.5": OPUS_55_56,
  "compass-opus5.5[1m]": OPUS_55_56,
  "claude-opus-5-5-high": OPUS_55_56,
  "claude-opus-5-6": OPUS_55_56,
  "compass-opus5.6": OPUS_55_56,
  "compass-opus5.6[1m]": OPUS_55_56,
  sonnet: SONNET_55_56,
  "sonnet[1m]": SONNET_55_56,
  "claude-sonnet-5-5": SONNET_55_56,
  "compass-sonnet5.5": SONNET_55_56,
  "compass-sonnet5.5[1m]": SONNET_55_56,
  "claude-sonnet-5-5-high": SONNET_55_56,
  "claude-sonnet-5-6": SONNET_55_56,
  "compass-sonnet5.6": SONNET_55_56,
  "compass-sonnet5.6[1m]": SONNET_55_56,
  "claude-sonnet-5": [2, 0.2, 10],
  haiku: [1, 0.1, 5],
  "haiku[1m]": [1, 0.1, 5],
  "claude-haiku-4-5": [1, 0.1, 5],
  "claude-haiku-4-5-20251001": [1, 0.1, 5],
  "gemini-4-hydrogen": HYDROGEN,
  "gemini-4-hydrogen-high": HYDROGEN,
  "gemini-4-hydrogen-xhigh": HYDROGEN,
  "gemini-4-argon": ARGON,
  "gemini-4-argon-high": ARGON,
  "gemini-3.8-flash": FLASH_38,
  "gemini-3.8-flash-low": FLASH_38,
  "gemini-3.8-flash-high": FLASH_38,
  "gpt-6.1-terra": TERRA_61,
  "compass-6.1-terra": TERRA_61,
  // GPT-6.2 Standard rates retrieved 2026-12-04 from https://developers.openai.com/api/docs/pricing.
  "gpt-6.2-astra": [8, 0.4, 40],
  "compass-6.2-astra": [8, 0.4, 40],
  "gpt-6.2-sol": [2, 0.1, 10],
  "compass-6.2-sol": [2, 0.1, 10],
  "gpt-6-astra": [10, 1, 50],
  "compass-6-astra": [10, 1, 50],
  "gpt-6.1-sol": [2, 0.1, 10],
  "compass-6.1-sol": [2, 0.1, 10],
  "gpt-6-sol": [2, 0.2, 10],
  "compass-6-sol": [2, 0.2, 10],
  "gpt-6-luna": [0.1, 0.01, 0.5],
  "compass-6-luna": [0.1, 0.01, 0.5],
  "gpt-5.6-sol": [4, 0.4, 20],
};

function subscriptionRates(model: string, asOf: number): Rates | null {
  if (!Object.hasOwn(SUBSCRIPTION_RATES, model)) return null;
  const rates = SUBSCRIPTION_RATES[model]!;
  // Period aggregates have no request dates. Quote the whole period at today's list price.
  return rates === FLASH_38 && asOf < Date.UTC(2027, 0, 1) ? FLASH_38_PROMO : rates;
}

/** Fixed color slot per family: color follows the model, never its rank. */
const FAMILY_SLOTS: Record<string, number> = {
  opus: 1,
  "opus-5.6": 7,
  "sonnet-5.6": 3,
  "gpt-6.1-terra": 6,
  "gemini-3.8-flash": 2,
  "fable-5.2": 7,
  "gpt-6.3-astra": 8,
  "gpt-6-astra": 2,
  "gpt-6.2-astra": 2,
  "gpt-6.1-sol": 3,
  "gpt-6.2-sol": 3,
  sonnet: 4,
  "gemini-4-hydrogen": 5,
  "gemini-4-argon": 6,
  haiku: 7,
  "gpt-6-luna": 8,
};

export const OTHER_SLICE_KEY = "__other__";
const MAX_SLICES = 6;

export function modelFamily(model: string): Family {
  const found = FAMILIES.find((family) => family.test.test(model));
  if (found) return { key: found.key, label: found.label };
  const bare = model.split("/").pop() || model;
  return { key: bare, label: bare };
}

export function modelColorVar(key: string): string {
  const slot = FAMILY_SLOTS[key];
  return slot ? `var(--chart-series-${slot})` : "var(--chart-series-other)";
}

type TokenCounts = Pick<CostByProviderModel, "inputTokens" | "cachedInputTokens" | "outputTokens">;

export function listPriceCents(rates: Rates, row: TokenCounts): number {
  // The API's inputTokens excludes cache reads for every provider. Each input
  // category is priced once; do not subtract cachedInputTokens a second time.
  const usd =
    (row.inputTokens * rates[0] + row.cachedInputTokens * rates[1] + row.outputTokens * rates[2]) / 1_000_000;
  return usd * 100;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function hasTokenCounts(value: unknown): value is TokenCounts {
  return !!value && typeof value === "object" &&
    "inputTokens" in value && isCount(value.inputTokens) &&
    "cachedInputTokens" in value && isCount(value.cachedInputTokens) &&
    "outputTokens" in value && isCount(value.outputTokens);
}

function hasZeroCost(row: CostByProviderModel) {
  return row.costCents === 0 && typeof row.costCentsExact === "string" && /^0(?:\.0+)?$/.test(row.costCentsExact);
}

function claudeTrialCents(row: CostByProviderModel) {
  // referenceUsage describes Astra only. Claude aggregates cannot separate
  // tokens from paid and unpriced events, so never estimate a mixed row.
  if (row.provider !== "claude" || row.biller !== "compass" || row.billingType !== "metered_api" ||
      row.referenceUsage != null || !isCount(row.eventCount) || row.eventCount === 0 ||
      row.unpricedEventCount !== row.eventCount || row.estimatedEventCount !== 0 ||
      !hasZeroCost(row) || !hasTokenCounts(row)) return 0;

  switch (row.model.replace(/\[1m\]$/i, "")) {
    case "compass-opus5.6":
    case "claude-opus-5-6":
      return listPriceCents(OPUS_55_56, row);
    case "compass-sonnet5.6":
    case "claude-sonnet-5-6":
      return listPriceCents(SONNET_55_56, row);
    default:
      return 0;
  }
}

function astraTrialUsage(row: CostByProviderModel) {
  if (row.biller !== "compass" || row.billingType !== "metered_api" ||
      (row.model !== "compass-6.3-astra" && row.model !== "gpt-6.3-astra")) return null;

  const { eventCount, estimatedEventCount, unpricedEventCount } = row;
  if (!isCount(eventCount) || !isCount(unpricedEventCount) || unpricedEventCount === 0 ||
      unpricedEventCount > eventCount || !isCount(estimatedEventCount) ||
      estimatedEventCount > eventCount - unpricedEventCount || !hasTokenCounts(row)) return null;

  const entirelyUnpriced = unpricedEventCount === eventCount;
  if (entirelyUnpriced && !hasZeroCost(row)) return null;

  // Omission identifies the older API. An explicit subset must stand on its own.
  if (!("referenceUsage" in row)) {
    const cents = entirelyUnpriced ? listPriceCents(ASTRA_63, row) : 0;
    return cents > 0 ? { cents, usage: row, legacyEvents: unpricedEventCount, subsetEvents: 0 } : null;
  }

  const usage = row.referenceUsage;
  if (!hasTokenCounts(usage) || !("events" in usage) || !isCount(usage.events) ||
      usage.events === 0 || usage.events > unpricedEventCount) return null;
  const allEventsCovered = usage.events === eventCount;
  for (const key of ["inputTokens", "cachedInputTokens", "outputTokens"] as const) {
    if (allEventsCovered ? usage[key] !== row[key] : usage[key] > row[key]) return null;
  }
  const cents = listPriceCents(ASTRA_63, usage);
  return cents > 0 ? { cents, usage, legacyEvents: 0, subsetEvents: usage.events } : null;
}

interface SliceBreakdown {
  breakdown?: { key: string; label: string; value: number }[];
}

export interface ModelCostSlice extends SliceBreakdown {
  key: string;
  label: string;
  cents: number;
  share: number;
  color: string;
  models: string[];
}

interface ReferenceEstimate {
  events: number;
  tokens: number;
  cents: number;
}

export interface ModelCostWhole {
  totalCents: number;
  slices: ModelCostSlice[];
  /** Families with usage but no rate card (or unpriced Compass runs). */
  unpriced: { key: string; label: string; tokens: number; events: number; reference?: ReferenceEstimate }[];
}

export interface ModelCostSplit {
  compass: ModelCostWhole;
  compassTrial: {
    whole: ModelCostWhole;
    claudeEvents: number;
    astraCents: number;
    astraShare: number;
    legacyEvents: number;
    subsetEvents: number;
    uncoveredEvents: number;
  } | null;
  subscription: ModelCostWhole;
}

export function isCompassRow(row: CostByProviderModel): boolean {
  if (SUBSCRIPTION_BILLING_TYPES.has(row.billingType)) return false;
  return row.biller === "compass" || /^compass-/i.test(row.model);
}

export function isSubscriptionRow(row: CostByProviderModel): boolean {
  return SUBSCRIPTION_BILLING_TYPES.has(row.billingType);
}

interface Bucket {
  key: string;
  label: string;
  cents: number;
  reference?: ReferenceEstimate;
  trial?: ReferenceEstimate;
  unpricedTokens: number;
  unpricedEvents: number;
  priced: boolean;
  models: Set<string>;
  unpricedModels: Set<string>;
}

interface ShareItem extends SliceBreakdown {
  key: string;
  label: string;
  value: number;
  models: string[];
}

/** Largest items first; past MAX_SLICES the tail folds into one Other slice. */
function topSlices(items: ShareItem[]): { total: number; slices: (ShareItem & { share: number; color: string })[] } {
  const positive = items.filter((item) => item.value > 0);
  positive.sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  const total = positive.reduce((sum, item) => sum + item.value, 0);
  const head = positive.length > MAX_SLICES ? positive.slice(0, MAX_SLICES - 1) : positive;
  const tail = positive.length > MAX_SLICES ? positive.slice(MAX_SLICES - 1) : [];
  const slices = head.map((item) => ({ ...item, share: total > 0 ? item.value / total : 0, color: modelColorVar(item.key) }));
  if (tail.length > 0) {
    const value = tail.reduce((sum, item) => sum + item.value, 0);
    slices.push({
      key: OTHER_SLICE_KEY,
      label: "Other",
      value,
      breakdown: tail.map(({ key, label, value }) => ({ key, label, value })),
      models: tail.flatMap((item) => item.models).sort(),
      share: total > 0 ? value / total : 0,
      color: "var(--chart-series-other)",
    });
  }
  return { total, slices };
}

function buildCostSlices(buckets: Map<string, Bucket>) {
  const { total: totalCents, slices: shared } = topSlices(
    [...buckets.values()]
      .filter((bucket) => bucket.priced)
      .map((bucket) => ({
        key: bucket.key, label: bucket.label,
        value: bucket.cents,
        models: [...bucket.models].sort(),
      })),
  );
  const slices: ModelCostSlice[] = shared.map(({ value, ...slice }) => ({ ...slice, cents: value }));
  return { totalCents, slices };
}

function buildWhole(buckets: Map<string, Bucket>): ModelCostWhole {
  const unpriced = [...buckets.values()]
    .filter((bucket) => bucket.unpricedModels.size > 0 || bucket.unpricedEvents > 0)
    .map((bucket) => ({
      key: bucket.key,
      label: bucket.priced && bucket.unpricedModels.size > 0
        ? `${bucket.label} (${[...bucket.unpricedModels].sort().join(", ")})`
        : bucket.label,
      tokens: bucket.unpricedTokens,
      events: bucket.unpricedEvents,
      ...(bucket.reference && { reference: bucket.reference }),
    }))
    .sort((a, b) => b.tokens - a.tokens);
  return { ...buildCostSlices(buckets), unpriced };
}

function bucketFor(buckets: Map<string, Bucket>, family: Family): Bucket {
  let bucket = buckets.get(family.key);
  if (!bucket) {
    bucket = { key: family.key, label: family.label, cents: 0, unpricedTokens: 0, unpricedEvents: 0, priced: false, models: new Set(), unpricedModels: new Set() };
    buckets.set(family.key, bucket);
  }
  return bucket;
}

export function splitModelCosts(rows: readonly CostByProviderModel[], asOf = Date.now()): ModelCostSplit {
  const compass = new Map<string, Bucket>();
  const subscription = new Map<string, Bucket>();
  let claudeEvents = 0;
  let legacyEvents = 0;
  let subsetEvents = 0;
  for (const row of rows) {
    const tokens = row.inputTokens + row.cachedInputTokens + row.outputTokens;
    const family = modelFamily(row.model);
    if (isSubscriptionRow(row)) {
      if (tokens <= 0) continue;
      const bucket = bucketFor(subscription, family);
      const rates = subscriptionRates(row.model, asOf);
      if (rates) {
        bucket.models.add(row.model);
        bucket.priced = true;
        bucket.cents += listPriceCents(rates, row);
      } else {
        bucket.unpricedTokens += tokens;
        bucket.unpricedModels.add(row.model);
      }
    } else if (isCompassRow(row)) {
      const bucket = bucketFor(compass, family);
      bucket.models.add(row.model);
      bucket.priced = true;
      bucket.cents += row.costCents;
      const unpriced = row.unpricedEventCount ?? 0;
      bucket.unpricedEvents += unpriced;
      if (unpriced > 0) bucket.unpricedTokens += tokens;
      const astra = astraTrialUsage(row);
      const cents = astra?.cents ?? claudeTrialCents(row);
      if (cents > 0) {
        const trial = bucket.trial ??= { cents: 0, events: 0, tokens: 0 };
        const covered = astra?.usage ?? row;
        trial.cents += cents;
        trial.tokens += covered.inputTokens + covered.cachedInputTokens + covered.outputTokens;
        if (astra) {
          legacyEvents += astra.legacyEvents;
          subsetEvents += astra.subsetEvents;
          trial.events += astra.legacyEvents + astra.subsetEvents;
        } else {
          claudeEvents += unpriced;
          trial.events += unpriced;
        }
      }
      const usage = row.referenceUsage;
      if (row.model === "compass-6.3-astra" && row.biller === "compass" && row.billingType === "metered_api" &&
          usage && usage.events > 0 && usage.events <= (row.unpricedEventCount ?? 0)) {
        const count = usage.inputTokens + usage.cachedInputTokens + usage.outputTokens;
        if (count > 0) {
          const reference = bucket.reference ??= { events: 0, tokens: 0, cents: 0 };
          reference.events += usage.events;
          reference.tokens += count;
          reference.cents += listPriceCents(ASTRA_63, usage);
        }
      }
    }
  }
  const recorded = buildWhole(compass);
  const astraCents = compass.get(ASTRA_63_FAMILY.key)?.trial?.cents ?? 0;
  // The recorded chart has already been materialized. Apply each covered
  // subset to the local buckets once, before ranking and folding into Other.
  for (const bucket of compass.values()) {
    const { trial } = bucket;
    if (!trial) continue;
    bucket.cents += trial.cents;
    bucket.unpricedEvents -= trial.events;
    bucket.unpricedTokens -= trial.tokens;
    delete bucket.reference;
  }
  const trial = astraCents > 0 || claudeEvents > 0 ? buildWhole(compass) : null;
  return {
    compass: recorded,
    compassTrial: trial && {
      whole: trial,
      claudeEvents,
      astraCents,
      astraShare: astraCents / trial.totalCents,
      legacyEvents,
      subsetEvents,
      uncoveredEvents: compass.get(ASTRA_63_FAMILY.key)?.unpricedEvents ?? 0,
    },
    subscription: buildWhole(subscription),
  };
}

export interface ModelTokenSlice extends SliceBreakdown {
  key: string;
  label: string;
  tokens: number;
  share: number;
  color: string;
  models: string[];
}

export interface ModelTokenWhole {
  totalTokens: number;
  slices: ModelTokenSlice[];
}

export interface ModelTokenSplit {
  compass: ModelTokenWhole;
  subscription: ModelTokenWhole;
}

/**
 * Token usage by model family, with the same Compass/subscription split and
 * colors as the cost pies. Every recorded model counts, priced or not, so a
 * subscription without a rate card still shows its usage.
 */
export function splitModelTokens(rows: readonly CostByProviderModel[]): ModelTokenSplit {
  const compass = new Map<string, ShareItem & { modelSet: Set<string> }>();
  const subscription = new Map<string, ShareItem & { modelSet: Set<string> }>();
  for (const row of rows) {
    const tokens = row.inputTokens + row.cachedInputTokens + row.outputTokens;
    if (tokens <= 0) continue;
    const target = isSubscriptionRow(row) ? subscription : isCompassRow(row) ? compass : null;
    if (!target) continue;
    const family = modelFamily(row.model);
    let item = target.get(family.key);
    if (!item) {
      item = { key: family.key, label: family.label, value: 0, models: [], modelSet: new Set() };
      target.set(family.key, item);
    }
    item.value += tokens;
    item.modelSet.add(row.model);
  }
  const whole = (items: Map<string, ShareItem & { modelSet: Set<string> }>): ModelTokenWhole => {
    const { total, slices } = topSlices(
      [...items.values()].map((item) => ({ key: item.key, label: item.label, value: item.value, models: [...item.modelSet].sort() })),
    );
    return { totalTokens: total, slices: slices.map(({ value, ...slice }) => ({ ...slice, tokens: value })) };
  };
  return { compass: whole(compass), subscription: whole(subscription) };
}

export type ModelCostPeriod = "year" | "month" | "week" | "today";

export const MODEL_COST_PERIODS: ReadonlyArray<{ key: ModelCostPeriod; label: string; detail: string }> = [
  { key: "year", label: "This year", detail: "This year (UTC)" },
  { key: "month", label: "This month", detail: "This month (UTC)" },
  { key: "week", label: "This week", detail: "This week (from Monday, local time)" },
  { key: "today", label: "Today", detail: "Today (local time)" },
];

export function isModelCostPeriod(value: unknown): value is ModelCostPeriod {
  return MODEL_COST_PERIODS.some((period) => period.key === value);
}

/**
 * Start of the selected period. Year and month follow the UTC calendar like
 * Month Spend, budgets and the Costs page presets; week (Monday start) and
 * today follow the viewer's local calendar like the Costs page week view.
 */
export function modelCostPeriodStartIso(period: ModelCostPeriod, now = new Date()): string {
  switch (period) {
    case "year":
      return new Date(Date.UTC(now.getUTCFullYear(), 0, 1)).toISOString();
    case "month":
      return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    case "week": {
      const day = now.getDay();
      const diffToMonday = day === 0 ? -6 : 1 - day;
      return new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday).toISOString();
    }
    case "today":
      return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  }
}
