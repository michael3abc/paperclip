import { describe, expect, it } from "vitest";
import type { AdapterUsageCheckpoint } from "@paperclipai/adapter-utils";
import { priceCodexReceipt } from "./codex-pricing.js";

const receipt: AdapterUsageCheckpoint = {
  complete: true, usageBasis: "per_run", provider: "openai", biller: "openai",
  billingType: "metered_api", costStatus: "unpriced",
  usage: { inputTokens: 1_000_000, cachedInputTokens: 400_000, cacheWriteTokens: 100_000, outputTokens: 50_000 },
};

describe("Codex GPT-6 receipt pricing", () => {
  it.each([
    ["gpt-6.1-terra", "1.295000000", "2.465000000", ["100.0000000", "5.0000000", "125.0000000", "500.0000000"]],
    ["gpt-6.3-astra", "10.360000000", "19.720000000", ["800.0000000", "40.0000000", "1000.0000000", "4000.0000000"]],
    ["gpt-6.2-astra", "10.360000000", "19.720000000", ["800.0000000", "40.0000000", "1000.0000000", "4000.0000000"]],
    ["gpt-6.2-sol", "2.590000000", "4.930000000", ["200.0000000", "10.0000000", "250.0000000", "1000.0000000"]],
  ] as const)("prices %s at the 2026-12-29 Standard card with 30m cache writes", (model, cost, longCost, rates) => {
    const original = { ...receipt, model };
    const priced = priceCodexReceipt(original);
    // 900k plain input + 400k cache reads + 100k cache writes + 50k output.
    expect(priced.costUsdExact).toBe(cost);
    expect(priced.costStatus).toBe("estimated");
    expect(priced.pricingProvenance).toMatchObject({
      version: "openai-standard-2026-12-29", inputCentsPerMillion: rates[0],
      cachedInputCentsPerMillion: rates[1], cacheWriteCentsPerMillion: rates[2], outputCentsPerMillion: rates[3],
      serviceTier: "standard", contextTier: "short",
    });
    expect(priced.pricingProvenance?.evidence).toContain("https://developers.openai.com/api/docs/pricing");
    for (const serviceTier of ["fast", "priority"]) {
      const fast = priceCodexReceipt({ ...original, pricingContext: { serviceTier } });
      expect(Number(fast.costUsdExact)).toBe(Number(cost) * 2);
    }
    expect(priceCodexReceipt({ ...original, pricingContext: { contextTier: "long" } }).costUsdExact).toBe(longCost);
    expect(original.costStatus).toBe("unpriced");
    expect(priced.usage).toBe(original.usage);
    const previous = { ...priced, pricingProvenance: { ...priced.pricingProvenance!, version: "older-card" } };
    expect(priceCodexReceipt(previous)).toBe(previous);
  });

  it.each([
    { complete: false }, { biller: "compass" }, { billingType: "subscription_included" },
    { model: "gpt-6.2-astra-preview" }, { model: "gpt-6.2-sol[1m]" },
  ] as Partial<AdapterUsageCheckpoint>[])("keeps unsupported receipts unpriced: %j", override => {
    const original = { ...receipt, model: "gpt-6.2-sol", ...override };
    expect(priceCodexReceipt(original)).toBe(original);
  });
});
