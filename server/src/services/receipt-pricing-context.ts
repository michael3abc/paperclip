import { pricingProvenanceSchema } from "@paperclipai/shared";
import { z } from "zod";

export const pricingContextSchema = z.object({ serviceTier: z.string().max(50).optional(), contextTier: z.enum(["short", "long"]).optional() });

// Resolve only the current checkpoint. Null means unsafe evidence, {} means no tiers.
export function resolveReceiptPricingContext(usage: { pricingContext?: unknown; pricingProvenance?: unknown }) {
  const context = pricingContextSchema.strict().safeParse(usage.pricingContext ?? {});
  const provenance = pricingProvenanceSchema.safeParse(usage.pricingProvenance ?? {});
  if (!context.success || !provenance.success) return null;
  const { serviceTier, contextTier } = provenance.data;
  const explicit = context.data;
  const rate = (tier: string) => tier === "priority" ? "fast" : tier === "default" ? "standard" : tier;
  if (explicit.serviceTier === "" || serviceTier === ""
    || (explicit.serviceTier && serviceTier && rate(explicit.serviceTier) !== rate(serviceTier))
    || (explicit.contextTier && contextTier && explicit.contextTier !== contextTier)) return null;
  return { serviceTier: explicit.serviceTier ?? serviceTier, contextTier: explicit.contextTier ?? contextTier };
}
