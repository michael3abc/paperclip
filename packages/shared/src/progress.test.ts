import { describe, expect, it } from "vitest";
import { parseProgressDocument, progressWatchSchema } from "./progress.js";

describe("progress document v1", () => {
  const header = JSON.stringify({ type: "progress", v: 1, title: "Training", unknown: "ignored" });
  const track = { id: "train-a", label: "Stage 2", state: "running", current: null, total: null };
  it("normalizes optional fields and strips unknown properties", () => {
    const result = parseProgressDocument(`${header}\n${JSON.stringify({ ...track, unknown: "secret" })}`)!;
    expect(result.title).toBe("Training");
    expect(result.tracks[0]).toMatchObject({ ...track, staleMinutes: 15, etaAt: null });
    expect(result.tracks[0]).not.toHaveProperty("unknown");
  });
  it("counts malformed, duplicate, over-limit and invalid rows without losing valid tracks", () => {
    const rows = [track, track, { ...track, id: "../bad" }, { ...track, id: "negative", current: -1 },
      { ...track, id: "time", updatedAt: "yesterday" }, ...Array.from({ length: 21 }, (_, i) => ({ ...track, id: `x${i}` }))];
    const result = parseProgressDocument(`${header}\nnot-json\n${rows.map(x => JSON.stringify(x)).join("\n")}`)!;
    expect(result.tracks).toHaveLength(20);
    expect(result.invalidLines).toBe(7);
  });
  it("rejects unsupported headers and validates watch paths and template requirements", () => {
    expect(parseProgressDocument('{"type":"progress","v":2}')).toBeNull();
    expect(parseProgressDocument('{"type":"progress","v":1,"title":"' + "x".repeat(121) + '"}')).toBeNull();
    const watch = { host: "local", path: "/tmp/train.log", parser: "tqdm" };
    expect(progressWatchSchema.safeParse(watch).success).toBe(true);
    for (const changes of [{ path: "/tmp/../x" }, { path: "/tmp/a b" }, { parser: "template" }, { template: "x" }]) {
      expect(progressWatchSchema.safeParse({ ...watch, ...changes }).success).toBe(false);
    }
  });
});
