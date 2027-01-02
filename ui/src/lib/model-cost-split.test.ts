import { describe, expect, it } from "vitest";
import type { CostByProviderModel } from "@paperclipai/shared";
import { legacyAstra, legacyCompass, mixedAstra, recordedCompass, subsetAstra, subsetCompass, tinyAstra } from "./compass-astra.test-fixture";
import { modelColorVar, modelCostPeriodStartIso, modelFamily, OTHER_SLICE_KEY, splitModelCosts, splitModelTokens } from "./model-cost-split";

function row(partial: Partial<CostByProviderModel>): CostByProviderModel {
  return {
    provider: "claude",
    biller: "compass",
    billingType: "metered_api",
    model: "compass-opus5.5",
    costCents: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    apiRunCount: 0,
    subscriptionRunCount: 0,
    subscriptionCachedInputTokens: 0,
    subscriptionInputTokens: 0,
    subscriptionOutputTokens: 0,
    ...partial,
  } as CostByProviderModel;
}

describe("Compass Claude 5.6 estimates", () => {
  const opus = Object.freeze(row({
    model: "compass-opus5.6", referenceUsage: null, costCentsExact: "0.0000000",
    eventCount: 1, unpricedEventCount: 1, estimatedEventCount: 0, apiRunCount: 1,
    inputTokens: 1_000_000, cachedInputTokens: 2_000_000, outputTokens: 300_000,
  }));

  it.each([
    ["compass-opus5.6", 1040], ["claude-opus-5-6[1m]", 1040],
    ["compass-sonnet5.6[1m]", 520], ["claude-sonnet-5-6", 520],
  ] as const)("prices the fully unpriced %s row once without changing records", (model, cents) => {
    const rows = Object.freeze([Object.freeze({ ...opus, model })]);
    const result = splitModelCosts(rows);
    expect(result.compass).toMatchObject({ totalCents: 0, slices: [], unpriced: [{ events: 1 }] });
    expect(result.compassTrial?.whole).toMatchObject({
      totalCents: cents, slices: [{ cents, share: 1 }], unpriced: [],
    });
    expect(splitModelTokens(rows).compass.totalTokens).toBe(3_300_000);
  });

  it("combines Astra and Claude estimates with recorded spend and excludes only uncovered rows", () => {
    const result = splitModelCosts([
      opus, subsetAstra, { ...opus, model: "compass-sonnet5.6", referenceUsage: undefined },
      { ...opus, model: "claude-opus-5-6", costCents: 100, costCentsExact: "100", unpricedEventCount: 0 },
      { ...opus, model: "vendor/compass-opus5.6" },
      { ...opus, billingType: "subscription_included" },
    ]);
    expect(result.compass.totalCents).toBe(300);
    expect(result.subscription.totalCents).toBe(1040);
    expect(result.compassTrial).toMatchObject({
      claudeEvents: 2, astraCents: 400, uncoveredEvents: 1,
      whole: { totalCents: 2260, slices: [{ cents: 1140 }, { cents: 600 }, { cents: 520 }] },
    });
    expect(result.compassTrial?.whole.unpriced.find((item) => item.key === "opus-5.6"))
      .toMatchObject({ events: 1, tokens: 3_300_000 });
  });

  it.each([
    { model: "compass-opus5.6-high" }, { model: "compass-opus5.5" }, { model: "vendor/claude-opus-5-6" },
    { provider: "codex" }, { biller: "other" }, { billingType: "unknown" },
    { eventCount: 2 }, { estimatedEventCount: 1 }, { eventCount: 0 }, { unpricedEventCount: 0 },
    { costCents: 1 }, { costCentsExact: "0.000001" }, { costCentsExact: undefined },
    { inputTokens: -1 }, { outputTokens: 0.5 }, { cachedInputTokens: NaN },
    { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, { referenceUsage: subsetAstra.referenceUsage },
  ])("does not estimate mixed, ambiguous or invalid usage %j", (change) => {
    expect(splitModelCosts([{ ...opus, ...change } as CostByProviderModel]).compassTrial).toBeNull();
  });
});

describe("modelFamily", () => {
  it("folds subscription, Compass and 1M selectors into one family", () => {
    for (const model of ["opus", "opus[1m]", "compass-opus5.5", "compass-opus5.5[1m]", "claude-opus-5-5"]) {
      expect(modelFamily(model).key).toBe("opus");
    }
    expect(modelFamily("compass-6-astra").key).toBe("gpt-6-astra");
    expect(modelFamily("gpt-6-astra").key).toBe("gpt-6-astra");
    expect(modelFamily("compass-6.1-sol").key).toBe("gpt-6.1-sol");
    expect(modelFamily("gpt-6-sol").key).toBe("gpt-6-sol");
    expect(modelFamily("controller-host/antigravity/gemini-4-argon-high").key).toBe("gemini-4-argon");
    expect(modelFamily("vendor/some-model")).toEqual({ key: "some-model", label: "some-model" });
  });

  it("keeps one color per family regardless of rank", () => {
    expect(modelColorVar("opus")).toBe("var(--chart-series-1)");
    expect(modelColorVar("unknown-model")).toBe("var(--chart-series-other)");
  });
});

describe("splitModelCosts", () => {
  it("adds the legacy Astra trial only to the alternate Compass total and shares", () => {
    const { compass, compassTrial } = splitModelCosts(legacyCompass);
    expect(compass.totalCents).toBe(437912);
    expect(compass.unpriced).toMatchObject([{ key: "gpt-6.3-astra", events: 869 }]);
    expect(compassTrial?.whole.totalCents).toBe(577912);
    expect(compassTrial?.astraCents).toBe(140000);
    expect(compassTrial?.astraShare).toBeCloseTo(0.24225, 5);
    expect(compassTrial?.whole.slices.filter(({ key }) => key === "fable-5.2"))
      .toMatchObject([{ cents: 35295 }]);
    expect(splitModelCosts(legacyCompass)).toMatchObject({ compass, compassTrial });
    expect(splitModelTokens(legacyCompass).compass.totalTokens).toBe(610_000_000);
  });

  it.each([
    ["nonzero recorded cents", { ...legacyAstra, costCents: 1 }],
    ["nonzero exact cents", { ...legacyAstra, costCentsExact: "0.0000001" }],
    ["missing exact cents", { ...legacyAstra, costCentsExact: undefined }],
    ["contradictory counts", { ...legacyAstra, eventCount: 868 }],
    ["estimated events", { ...legacyAstra, estimatedEventCount: 1 }],
    ["missing estimate count", { ...legacyAstra, estimatedEventCount: undefined }],
    ["unknown alias", { ...legacyAstra, model: "vendor/gpt-6.3-astra" }],
    ["case variant", { ...legacyAstra, model: "GPT-6.3-Astra" }],
    ["missing token count", { ...legacyAstra, outputTokens: undefined }],
    ["all zero tokens", { ...legacyAstra, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }],
    ["negative tokens", { ...legacyAstra, inputTokens: -1 }],
    ["invalid tokens", { ...legacyAstra, inputTokens: NaN }],
    ["fractional tokens", { ...legacyAstra, inputTokens: 0.5 }],
    ["subscription", { ...legacyAstra, billingType: "subscription_included" }],
    ["other biller", { ...legacyAstra, biller: "openai" }],
    ["other billing type", { ...legacyAstra, billingType: "unknown" }],
  ] as const)("keeps %s out of the legacy trial", (_, input) => {
    const item = Object.freeze(input) as CostByProviderModel;
    const rows = Object.freeze([item]);
    const result = splitModelCosts(rows);
    expect(result.compassTrial).toBeNull();
    expect(splitModelCosts(rows)).toEqual(result);
  });

  it("preserves the paid amount and unpriced count for a mixed legacy row", () => {
    const rows = Object.freeze([mixedAstra]);
    const result = splitModelCosts(rows);
    expect(result.compassTrial).toBeNull();
    expect(result.compass).toMatchObject({
      totalCents: 200, slices: [{ cents: 200 }], unpriced: [{ events: 869 }],
    });
    expect(splitModelCosts(rows)).toEqual(result);
  });

  it("adds only the eligible subset to the trial for a mixed-price response", () => {
    const { compass, compassTrial } = splitModelCosts(subsetCompass);
    expect(compass.totalCents).toBe(35495);
    expect(compass.slices).toMatchObject([{ cents: 35295 }, { cents: 200 }]);
    expect(compass.unpriced).toMatchObject([{ events: 2 }]);
    expect(compassTrial).toMatchObject({
      astraCents: 400, subsetEvents: 1, legacyEvents: 0, uncoveredEvents: 1,
      whole: { totalCents: 35895, slices: [{ cents: 35295 }, { cents: 600 }] },
    });
  });

  it("adds both exact Astra identifiers and reports legacy and subset coverage separately", () => {
    const { compass, compassTrial } = splitModelCosts([
      { ...legacyAstra, model: "gpt-6.3-astra" },
      subsetAstra,
      { ...legacyAstra, model: "partner/gpt-6.3-astra", eventCount: 1, unpricedEventCount: 1 },
    ]);
    expect(compass.totalCents).toBe(200);
    expect(compassTrial).toMatchObject({
      astraCents: 140400, legacyEvents: 869, subsetEvents: 1, uncoveredEvents: 2,
      whole: { totalCents: 140600 },
    });
  });

  it.each([
    ["null", null],
    ["explicit undefined", undefined],
    ["invalid count", { ...subsetAstra.referenceUsage, events: 0.5 }],
    ["excess count", { ...subsetAstra.referenceUsage, events: 870 }],
    ["negative tokens", { ...subsetAstra.referenceUsage, outputTokens: -1 }],
    ["excess tokens", { ...subsetAstra.referenceUsage, outputTokens: 10_000_001 }],
    ["empty tokens", { events: 1, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }],
    ["partial tokens for all events", { ...subsetAstra.referenceUsage, events: 869 }],
  ] as const)("refuses whole-row estimation for a present %s subset", (_, referenceUsage) => {
    expect(splitModelCosts([{ ...legacyAstra, referenceUsage } as CostByProviderModel]).compassTrial).toBeNull();
  });

  it("preserves Other totals and an independently readable trial when Astra falls into Other", () => {
    const { compassTrial } = splitModelCosts([...recordedCompass, tinyAstra]);
    expect(compassTrial?.whole.slices).toHaveLength(6);
    expect(compassTrial?.whole.slices.at(-1)).toMatchObject({
      key: OTHER_SLICE_KEY, models: expect.arrayContaining([tinyAstra.model]),
    });
    expect(compassTrial?.astraCents).toBeCloseTo(0.0008, 10);
    expect(compassTrial?.whole.totalCents).toBeCloseTo(437912.0008, 6);
    expect(compassTrial?.whole.slices.reduce((sum, slice) => sum + slice.cents, 0))
      .toBeCloseTo(compassTrial!.whole.totalCents, 6);
  });

  it.each([
    ["GPT-6.3 Astra", ["gpt-6.3-astra", "compass-6.3-astra"], 5000],
    ["Fable 5.2", ["claude-fable-5-2[1m]", "claude-fable-5-2", "fable", "fable[1m]", "compass-fable5.2", "compass-fable5.2[1m]"], 4900],
  ] as const)("counts %s subscriptions once per alias and keeps Compass spend separate", (label, aliases, cents) => {
    const subscriptions = aliases.map((model) => row({
      model, billingType: "subscription_included", biller: "subscription",
      inputTokens: 1_000_000, cachedInputTokens: 5_000_000, outputTokens: 1_000_000,
    }));
    const rows = [...subscriptions, row({ model: aliases.find((id) => id.startsWith("compass-"))!, costCents: 123, inputTokens: 20 })];
    const { subscription, compass } = splitModelCosts(rows);
    expect(subscription.unpriced).toEqual([]);
    expect(subscription.slices).toMatchObject([{ label, cents: cents * aliases.length }]);
    expect(compass.slices).toMatchObject([{ label, cents: 123, color: subscription.slices[0]!.color }]);
    const tokens = splitModelTokens(rows);
    expect(tokens.subscription.slices).toMatchObject([{ label, tokens: 7_000_000 * aliases.length }]);
    expect(tokens.compass.totalTokens).toBe(20);
  });

  it("keeps earlier Fable, unknown selectors and unpriced Compass events outside new estimates", () => {
    const models = ["claude-fable-5", "compass-fable5", "claude-fable-5-2-preview", "gpt-6.3-astra[1m]", "vendor/gpt-6.3-astra"];
    const { subscription, compass } = splitModelCosts([
      ...models.map((model) => row({ model, billingType: "subscription_included", inputTokens: 100 })),
      row({ model: "compass-6.3-astra", unpricedEventCount: 11, inputTokens: 100 }),
    ]);
    expect(subscription.totalCents).toBe(0);
    expect(subscription.unpriced.reduce((sum, item) => sum + item.tokens, 0)).toBe(500);
    expect(compass.totalCents).toBe(0);
    expect(compass.unpriced).toMatchObject([{ label: "GPT-6.3 Astra", events: 11 }]);
    expect(compass.unpriced[0]?.reference).toBeUndefined();
  });

  it.each([
    ["astra", 5000], ["sol", 1250],
  ] as const)("prices GPT-6.2 %s subscriptions and groups Compass aliases", (variant, cents) => {
    const model = `gpt-6.2-${variant}`;
    const alias = `compass-6.2-${variant}`;
    const subscription = splitModelCosts([model, alias].map(id => row({
      provider: "codex", biller: "openai_subscription", billingType: "subscription_included", model: id,
      inputTokens: 1_000_000, cachedInputTokens: 5_000_000, outputTokens: 1_000_000,
    }))).subscription;
    expect(subscription.totalCents).toBe(cents * 2);
    expect(subscription.unpriced).toEqual([]);
    expect(subscription.slices).toHaveLength(1);
    expect(subscription.slices[0]).toMatchObject({ key: model, cents: cents * 2 });
    expect(modelFamily(alias)).toEqual(modelFamily(model));
    expect(splitModelCosts([row({ model: alias, costCents: cents })]).compass.totalCents).toBe(cents);
    expect(modelColorVar(model)).toBe(modelColorVar(variant === "astra" ? "gpt-6-astra" : "gpt-6.1-sol"));
  });
  it("keeps Compass spend and estimates subscription usage at API list prices in USD", () => {
    const split = splitModelCosts([
      row({ model: "compass-opus5.5[1m]", costCents: 3000, inputTokens: 10 }),
      row({ model: "compass-opus5.5", costCents: 1000 }),
      row({ provider: "codex", model: "compass-6-astra", costCents: 1000 }),
      row({ biller: "anthropic_subscription", billingType: "subscription_included", model: "opus[1m]", inputTokens: 1_000_000, cachedInputTokens: 5_000_000, outputTokens: 1_000_000 }),
      row({ provider: "codex", biller: "openai_subscription", billingType: "subscription_included", model: "gpt-6.1-sol", inputTokens: 2_000_000 }),
      row({ provider: "google", biller: "google", billingType: "subscription_included", model: "gemini-4-hydrogen-high", inputTokens: 1_000_000 }),
      row({ biller: "anthropic", billingType: "subscription_included", model: "opus", inputTokens: 0 }),
    ]);
    expect(split.compass.totalCents).toBe(5000);
    expect(split.compass.slices.map((s) => [s.key, s.cents])).toEqual([["opus", 4000], ["gpt-6-astra", 1000]]);
    expect(split.compass.slices[0]!.share).toBeCloseTo(0.8);
    expect(split.subscription.totalCents).toBe(3050);
    expect(split.subscription.slices.map((s) => [s.key, s.cents])).toEqual([
      ["opus", 2500],
      ["gpt-6.1-sol", 400],
      ["gemini-4-hydrogen", 150],
    ]);
    expect(split.subscription.slices[0]!.share).toBeCloseTo(2500 / 3050);
    expect(split.subscription.unpriced).toEqual([]);
    // A subscription row never leaks into Compass even if the model name is a Compass alias.
    expect(splitModelCosts([row({ billingType: "subscription_included", model: "compass-opus5.5[1m]", outputTokens: 1_000_000 })]).compass.slices).toEqual([]);
  });

  it("sizes subscription slices by dollars when token counts are equal", () => {
    const { subscription } = splitModelCosts([
      row({ biller: "anthropic_subscription", billingType: "subscription_included", model: "opus", outputTokens: 1_000_000 }),
      row({ provider: "codex", biller: "openai_subscription", billingType: "subscription_included", model: "gpt-6-luna", outputTokens: 1_000_000 }),
    ]);
    expect(subscription.totalCents).toBe(2050);
    expect(subscription.slices.map((slice) => slice.cents)).toEqual([2000, 50]);
    expect(subscription.slices[0]!.share).toBeCloseTo(2000 / 2050);
  });

  it("prices exclusive input, cached input and output exactly once for each subscription provider", () => {
    const { subscription } = splitModelCosts([
      row({ biller: "anthropic_subscription", billingType: "subscription_included", model: "opus", inputTokens: 1_000_000, cachedInputTokens: 5_000_000, outputTokens: 1_000_000 }),
      row({ provider: "codex", biller: "openai_subscription", billingType: "subscription_included", model: "gpt-6.1-sol", inputTokens: 1_000_000, cachedInputTokens: 5_000_000, outputTokens: 1_000_000 }),
    ]);
    // Opus: $4 + $1 + $20; Sol: $2 + $0.50 + $10.
    expect(subscription.totalCents).toBe(3750);
    expect(subscription.slices.map((slice) => [slice.key, slice.cents])).toEqual([
      ["opus", 2500],
      ["gpt-6.1-sol", 1250],
    ]);
  });

  it("keeps unknown subscription models unpriced rather than reporting free usage", () => {
    const { subscription } = splitModelCosts([
      row({ provider: "google", biller: "google", billingType: "subscription_included", model: "gemini-4-argon-preview", inputTokens: 40, cachedInputTokens: 20, outputTokens: 10 }),
      row({ biller: "vendor_subscription", billingType: "subscription_included", model: "vendor/new-model", inputTokens: 100 }),
    ]);
    expect(subscription.slices).toEqual([]);
    expect(subscription.unpriced).toEqual([
      { key: "new-model", label: "new-model", tokens: 100, events: 0 },
      { key: "gemini-4-argon", label: "Gemini 4 Argon", tokens: 70, events: 0 },
    ]);
  });

  it("uses exact model rates inside a shared family instead of pricing older Sonnet as 5.5", () => {
    const subscription = (model: string) => row({
      biller: "anthropic_subscription", billingType: "subscription_included", model, cachedInputTokens: 1_000_000,
    });
    expect(splitModelCosts([subscription("claude-sonnet-5")]).subscription.totalCents).toBe(20);
    expect(splitModelCosts([subscription("sonnet")]).subscription.totalCents).toBe(10);
    const combined = splitModelCosts([subscription("claude-sonnet-5"), subscription("sonnet[1m]")]).subscription;
    expect(combined.totalCents).toBeCloseTo(30);
    expect(combined.slices).toHaveLength(1);
    expect(combined.slices[0]!.models).toEqual(["claude-sonnet-5", "sonnet[1m]"]);
    expect(combined.unpriced).toEqual([]);
  });

  it("keeps known older OpenAI model rates while rejecting unknown model variants", () => {
    const subscription = (model: string) => row({
      biller: "openai_subscription", billingType: "subscription_included", model, cachedInputTokens: 1_000_000,
    });
    expect(splitModelCosts([subscription("gpt-5.6-sol")]).subscription.totalCents).toBe(40);
    for (const model of ["gpt-6-astra[1m]", "gpt-6.1-sol-preview", "vendor/gpt-6-astra"]) {
      const whole = splitModelCosts([subscription(model)]).subscription;
      expect(whole.slices, model).toEqual([]);
      expect(whole.unpriced, model).toHaveLength(1);
      expect(whole.unpriced[0]!.tokens, model).toBe(1_000_000);
    }
  });

  it("retains unpriced usage alongside a priced member of the same family in either order", () => {
    const known = row({
      biller: "anthropic_subscription", billingType: "subscription_included", model: "opus", inputTokens: 1_000_000,
    });
    const unknown = row({
      biller: "vendor_subscription", billingType: "subscription_included", model: "vendor/opus-preview", inputTokens: 40, cachedInputTokens: 20, outputTokens: 10,
    });
    for (const rows of [[known, unknown], [unknown, known]]) {
      const whole = splitModelCosts(rows).subscription;
      expect(whole.totalCents).toBe(400);
      expect(whole.slices).toHaveLength(1);
      expect(whole.slices[0]!.models).toEqual(["opus"]);
      expect(whole.unpriced).toEqual([
        { key: "opus", label: "Opus 5.5 (vendor/opus-preview)", tokens: 70, events: 0 },
      ]);
    }
  });

  it("lists unpriced Compass runs instead of guessing", () => {
    const split = splitModelCosts([
      row({ provider: "codex", model: "compass-6.1-sol", costCents: 0, unpricedEventCount: 3, inputTokens: 10 }),
      row({ provider: "claude", biller: "local", billingType: "fixed", model: "Qwen3.8", costCents: 50, inputTokens: 10 }),
    ]);
    expect(split.compass.totalCents).toBe(0);
    expect(split.compass.slices).toEqual([]);
    expect(split.compass.unpriced).toEqual([{ key: "gpt-6.1-sol", label: "GPT-6.1 Sol", tokens: 10, events: 3 }]);
    expect(split.subscription.slices).toEqual([]);
  });

  it("folds a long tail into Other", () => {
    const models = ["opus", "sonnet", "haiku", "gpt-6-astra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna"];
    const split = splitModelCosts(models.map((model, index) => row({ model: `compass-${model}`, costCents: 100 * (index + 1) })));
    expect(split.compass.slices).toHaveLength(6);
    expect(split.compass.slices.at(-1)!.key).toBe(OTHER_SLICE_KEY);
    expect(split.compass.slices.reduce((sum, s) => sum + s.cents, 0)).toBe(2800);
  });
});

describe("splitModelTokens", () => {
  it("sizes both wholes by recorded tokens and keeps models without a price", () => {
    const split = splitModelTokens([
      row({ model: "compass-opus5.5[1m]", costCents: 3000, inputTokens: 100, cachedInputTokens: 300 }),
      row({ model: "compass-opus5.5", outputTokens: 100 }),
      row({ provider: "codex", model: "compass-6-astra", inputTokens: 500 }),
      row({ provider: "google", biller: "google", billingType: "subscription_included", model: "gemini-4-hydrogen-high", inputTokens: 600 }),
      row({ biller: "anthropic_subscription", billingType: "subscription_included", model: "sonnet[1m]", outputTokens: 200 }),
      row({ biller: "anthropic_subscription", billingType: "subscription_included", model: "vendor/sonnet-preview", inputTokens: 200 }),
      row({ biller: "anthropic", billingType: "metered_api", model: "claude-opus-5-5", inputTokens: 999 }),
      row({ billingType: "subscription_included", model: "opus", inputTokens: 0 }),
    ]);
    expect(split.compass.totalTokens).toBe(1000);
    expect(split.compass.slices.map((s) => [s.key, s.tokens, s.share])).toEqual([["gpt-6-astra", 500, 0.5], ["opus", 500, 0.5]]);
    expect(split.compass.slices.find((s) => s.key === "opus")!.models).toEqual(["compass-opus5.5", "compass-opus5.5[1m]"]);
    expect(split.subscription.totalTokens).toBe(1000);
    expect(split.subscription.slices.map((s) => [s.key, s.tokens])).toEqual([["gemini-4-hydrogen", 600], ["sonnet", 400]]);
    expect(split.subscription.slices[0]!.color).toBe(modelColorVar("gemini-4-hydrogen"));
    expect(split.subscription.slices[1]!.models).toEqual(["sonnet[1m]", "vendor/sonnet-preview"]);
  });

  it("folds a long token tail into Other", () => {
    const rows = ["a", "b", "c", "d", "e", "f", "g"].map((model, index) =>
      row({ billingType: "subscription_included", model, inputTokens: 100 - index }));
    const split = splitModelTokens(rows);
    expect(split.subscription.slices).toHaveLength(6);
    expect(split.subscription.slices.at(-1)).toMatchObject({ key: OTHER_SLICE_KEY, tokens: 95 + 94, models: ["f", "g"] });
  });
});

describe("modelCostPeriodStartIso", () => {
  // Sunday 2026-11-15 18:30 local time; process TZ is pinned by the UI test setup or system.
  const now = new Date(2026, 10, 15, 18, 30);
  it("starts year and month on the UTC calendar", () => {
    expect(modelCostPeriodStartIso("year", new Date("2026-11-15T09:00:00Z"))).toBe("2026-01-01T00:00:00.000Z");
    expect(modelCostPeriodStartIso("month", new Date("2026-11-15T09:00:00Z"))).toBe("2026-11-01T00:00:00.000Z");
  });
  it("starts week on local Monday and today at local midnight", () => {
    expect(modelCostPeriodStartIso("week", now)).toBe(new Date(2026, 10, 9).toISOString());
    expect(modelCostPeriodStartIso("week", new Date(2026, 10, 9, 0, 0))).toBe(new Date(2026, 10, 9).toISOString());
    expect(modelCostPeriodStartIso("today", now)).toBe(new Date(2026, 10, 15).toISOString());
  });
});

describe("December subscription list prices", () => {
  it.each([
    ["claude-opus-5-6", "Opus 5.6", 2420],
    ["claude-sonnet-5-6", "Sonnet 5.6", 1210],
    ["claude-opus-5-5-high", "Opus 5.5", 2420],
    ["claude-sonnet-5-5-high", "Sonnet 5.5", 1210],
    ["claude-haiku-4-5-20251001", "Haiku 4.5", 610],
    ["gpt-6.1-terra", "GPT-6.1 Terra", 605],
    ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen", 907.5],
    ["gemini-4-hydrogen-xhigh", "Gemini 4 Hydrogen", 907.5],
    ["gemini-4-argon-high", "Gemini 4 Argon", 2420],
    ["gemini-3.8-flash-low", "Gemini 3.8 Flash", 457.5],
  ] as const)("prices %s once with separate cached reads", (model, label, cents) => {
    const usage = row({ model, billingType: "subscription_included",
      inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 1_000_000 });
    const split = splitModelCosts([usage], Date.UTC(2026, 11, 29));
    expect(split.subscription.totalCents).toBeCloseTo(cents);
    expect(split.subscription.slices[0]?.label).toBe(label);
    expect(split.subscription.unpriced).toEqual([]);
    expect(split.compass.totalCents).toBe(0);
  });

  it("uses the published Flash price after the promotion ends", () => {
    const usage = row({ model: "gemini-3.8-flash-low", billingType: "subscription_included", inputTokens: 1_000_000 });
    expect(splitModelCosts([usage], Date.UTC(2027, 0, 1)).subscription.totalCents).toBe(150);
  });

  it("separates 5.6 in both charts and leaves unknown versions and past charges alone", () => {
    const rows = [
      row({ model: "compass-opus5.5", costCents: 100, inputTokens: 200 }),
      row({ model: "compass-opus5.6[1m]", costCents: 30, inputTokens: 100, unpricedEventCount: 1 }),
      row({ model: "claude-opus-5-6-preview", billingType: "subscription_overage", inputTokens: 200 }),
    ];
    const split = splitModelCosts(rows);
    expect(split.compass.totalCents).toBe(130);
    expect(split.compass.slices.map((s) => s.label)).toEqual(["Opus 5.5", "Opus 5.6"]);
    expect(split.compass.unpriced[0]?.events).toBe(1);
    expect(split.subscription.unpriced[0]?.tokens).toBe(200);
    expect(splitModelTokens(rows).compass.slices.map((s) => s.label)).toEqual(["Opus 5.5", "Opus 5.6"]);
  });
});
