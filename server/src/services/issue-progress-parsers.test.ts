import { describe, expect, it } from "vitest";
import { parseProgressSource } from "./issue-progress-parsers.js";
const at = Date.parse("2026-11-30T11:00:00Z");
const watch = { host: "local", path: "/tmp/train.log", parser: "tqdm" as const };
const train = "train 0.00/5 ep:   0%|          | 0.0006738544474393531/5.0 [00:33<69:34:14, 50097.60s/it]";
const evalBar = "eval:reasoning-masklet-selection:   0%| | 0/424 [00:00<?, ?it/s]\x1b[A";
describe("progress log parsers", () => {
  it("uses the final matching decimal tqdm bar across ANSI, CR and competing eval bars", () => {
    const result = parseProgressSource(`\x1b[32mtrain 1/5 [00:01<01:02]\x1b[0m\r${train}\n${evalBar}`, { ...watch, match: "train" }, at);
    expect(result).toEqual({ current: 0.0006738544474393531, total: 5, etaAt: new Date(at + 250454000).toISOString() });
    expect(parseProgressSource(`${train}\r${evalBar}`, { ...watch, match: "eval" }, at)).toEqual({ current: 0, total: 424 });
    expect(parseProgressSource(evalBar, { ...watch, match: "train" }, at)).toEqual({ error: { code: "parse_no_match" } });
  });
  it("reads mmengine iter/day ETA and epoch-local progress", () => {
    const mm = { ...watch, parser: "mmengine" as const };
    expect(parseProgressSource("Iter(train) [  50/90000] loss: 0.4 eta: 1 day, 2:03:04", mm, at))
      .toEqual({ current: 50, total: 90000, etaAt: new Date(at + 93784000).toISOString() });
    expect(parseProgressSource("Epoch(train) [2][ 3/40] eta: 00:02:01", mm, at)).toMatchObject({ current: 3, total: 40 });
  });
  it("validates JSON whitelist, state, size and ETA", () => {
    const json = { ...watch, parser: "json" as const };
    expect(parseProgressSource('{"current":12,"total":40,"etaSeconds":60,"state":"done","next":"x","note":"ok","secret":"never"}', json, at))
      .toEqual({ current: 12, total: 40, state: "done", next: "x", note: "ok", etaAt: new Date(at + 60000).toISOString() });
    expect(parseProgressSource('{"current":8,"total":20,"next":9,"note":1.5}', json, at)).toEqual({ current: 8, total: 20, next: "9", note: "1.5" });
    for (const text of ["no", "[]", '{"current":-1}', '{"state":"bad"}', '{"next":true}', '{"next":{}}', JSON.stringify({ note: "x".repeat(301) })]) {
      expect(parseProgressSource(text, json, at)).toEqual({ error: { code: "invalid_json" } });
    }
    expect(parseProgressSource("{}", json, at, 65537)).toEqual({ error: { code: "too_large" } });
  });
  it("escapes template literals, reads the last match and rejects regex-like instructions", () => {
    const template = { ...watch, parser: "template" as const, template: "audit [{current}/{total}] eta {eta}" };
    expect(parseProgressSource("audit [1/40] eta 00:02\raudit [12/40] eta 1 day, 2:03:04", template, at))
      .toEqual({ current: 12, total: 40, etaAt: new Date(at + 93784000).toISOString() });
    expect(parseProgressSource("audit 12/40 eta 02:01", template, at)).toEqual({ error: { code: "parse_no_match" } });
    expect(parseProgressSource("anything", { ...template, template: ".*{arbitrary}" }, at)).toEqual({ error: { code: "parse_no_match" } });
  });
});
