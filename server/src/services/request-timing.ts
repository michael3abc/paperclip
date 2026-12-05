import { AsyncLocalStorage } from "node:async_hooks";

export type AttentionPhase = "setup" | "sources" | "enrichment" | "projection" | "read";
export const requestSegments = new AsyncLocalStorage<Map<AttentionPhase, number>>();

/** Fixed phase names only. Coalesced work belongs to the request that starts it. */
export function attentionTiming() {
  const segments = requestSegments.getStore();
  let start = segments ? performance.now() : 0;
  return (phase: AttentionPhase) => {
    if (!segments) return;
    const end = performance.now();
    segments.set(phase, (segments.get(phase) ?? 0) + end - start);
    start = end;
  };
}
