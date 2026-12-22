import type { CostByProviderModel } from "@paperclipai/shared";

function metered(model: string, costCents: number): CostByProviderModel {
  return {
    provider: "codex", biller: "compass", billingType: "metered_api", model,
    costCents, costCentsExact: costCents.toFixed(7), eventCount: 1,
    unpricedEventCount: 0, estimatedEventCount: 0,
    inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, apiRunCount: 1,
    subscriptionRunCount: 0, subscriptionInputTokens: 0,
    subscriptionCachedInputTokens: 0, subscriptionOutputTokens: 0,
  };
}

const fable = Object.freeze(metered("compass-fable5.2", 35295));
export const recordedCompass = Object.freeze([
  ...[
    metered("compass-opus5.5", 251716),
    metered("compass-gemini-4-argon", 77874),
    metered("gpt-6.1-terra", 39722),
    metered("compass-sonnet5.5", 16198),
    metered("compass-haiku4.5", 10000),
    metered("compass-6.1-sol", 7106),
    metered("compass-6-luna", 1),
  ].map((row) => Object.freeze(row)),
  fable,
]);

export const legacyAstra = Object.freeze({
  ...metered("compass-6.3-astra", 0),
  inputTokens: 100_000_000, cachedInputTokens: 500_000_000, outputTokens: 10_000_000,
  eventCount: 869, unpricedEventCount: 869, apiRunCount: 869,
});

export const legacyCompass = Object.freeze([...recordedCompass, legacyAstra]);
export const mixedAstra = Object.freeze({
  ...legacyAstra, costCents: 200, costCentsExact: "200.0000000", eventCount: 870, apiRunCount: 870,
});
export const subsetAstra = Object.freeze({
  ...metered("compass-6.3-astra", 200),
  inputTokens: 2_000_000, eventCount: 3, unpricedEventCount: 2, apiRunCount: 3,
  referenceUsage: Object.freeze({ events: 1, inputTokens: 500_000, cachedInputTokens: 0, outputTokens: 0 }),
});
export const subsetCompass = Object.freeze([fable, subsetAstra]);
export const tinyAstra = Object.freeze({
  ...legacyAstra, eventCount: 1, unpricedEventCount: 1, apiRunCount: 1,
  inputTokens: 1, cachedInputTokens: 0, outputTokens: 0,
});
