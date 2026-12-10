import { z } from "zod";
import { progressNumberSchema, progressStateSchema, progressTimeSchema, type ProgressErrorCode, type ProgressState, type ProgressWatch } from "@paperclipai/shared";

export interface ProgressObservation {
  current?: number | null;
  total?: number | null;
  state?: ProgressState;
  etaAt?: string | null;
  next?: string | null;
  note?: string | null;
}
export type ParsedProgress = ProgressObservation & { error?: { code: ProgressErrorCode } };
const NUMBER = "(?:[0-9]+(?:\\.[0-9]+)?)";
const DURATION = "(?:(?:[0-9]+) days?, )?[0-9]+:[0-5][0-9](?::[0-5][0-9])?";
// Batch scripts often write the next item number; show it as text instead of rejecting the file.
const jsonText = z.union([z.string().max(300), z.number().finite().transform(value => String(value))]);
const jsonSchema = z.object({
  current: progressNumberSchema.nullable().optional(), total: progressNumberSchema.nullable().optional(),
  state: progressStateSchema.optional(), etaSeconds: progressNumberSchema.nullable().optional(),
  etaAt: progressTimeSchema.optional(), next: jsonText.nullable().optional(),
  note: jsonText.nullable().optional(),
});
function duration(text: string): number | null {
  if (text === "?") return null;
  const match = /^(?:(\d+) days?, )?(\d+):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (!match) return null;
  const [, days, first, second, third] = match;
  const result = Number(days ?? 0) * 86400 + (third === undefined
    ? Number(first) * 60 + Number(second)
    : Number(first) * 3600 + Number(second) * 60 + Number(third));
  return Number.isFinite(result) ? result : null;
}
function eta(seconds: number | null, now: number): string | undefined {
  if (seconds === null) return undefined;
  const at = now + seconds * 1000;
  return Number.isFinite(at) && Math.abs(at) <= 8.64e15 ? new Date(at).toISOString() : undefined;
}
function templateRegex(template: string): { regex: RegExp; fields: string[] } | null {
  const fields: string[] = [];
  const parts = template.split(/(\{[^}]*\})/);
  const source = parts.map(part => {
    if (!part.startsWith("{")) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const field = part.slice(1, -1);
    if (!["current", "total", "eta"].includes(field) || fields.includes(field)) return null;
    fields.push(field);
    return field === "eta" ? `(${DURATION}|\\?)` : `(${NUMBER})`;
  });
  if (source.includes(null) || !fields.length) return null;
  return { regex: new RegExp(source.join(""), "g"), fields };
}

/** Only normalized numbers/times and the explicit JSON whitelist escape this module. */
export function parseProgressSource(body: string, watch: ProgressWatch, now: number, size = Buffer.byteLength(body)): ParsedProgress {
  if (watch.parser === "json") {
    if (size > 65536) return { error: { code: "too_large" } };
    let raw: unknown;
    try { raw = JSON.parse(body); } catch { return { error: { code: "invalid_json" } }; }
    const parsed = jsonSchema.safeParse(raw);
    if (!parsed.success) return { error: { code: "invalid_json" } };
    const { etaSeconds, ...data } = parsed.data;
    const etaAt = etaSeconds != null ? eta(etaSeconds, now) : data.etaAt;
    return { ...data, ...(etaAt !== undefined ? { etaAt } : {}) };
  }
  // CSI includes cursor-up (ESC[A); OSC and other escape sequences are removed too.
  const clean = body.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b[@-_]/g, "");
  const segments = clean.split(/[\r\n]/).filter(segment => !watch.match || segment.includes(watch.match));
  let last: ProgressObservation | undefined;
  const template = watch.parser === "template" ? templateRegex(watch.template ?? "") : null;
  for (const segment of segments) {
    let regex: RegExp;
    if (watch.parser === "tqdm") regex = new RegExp(`(${NUMBER})\\/(${NUMBER})\\s*\\[[^<\\]]*<(${DURATION}|\\?)`, "g");
    else if (watch.parser === "mmengine") regex = new RegExp(`(?:Iter\\(train\\)\\s*|Epoch\\(train\\)\\s*\\[\\s*\\d+\\s*\\])\\[\\s*(${NUMBER})\\/(${NUMBER})\\s*\\]`, "g");
    else if (template) regex = template.regex;
    else continue;
    regex.lastIndex = 0;
    for (const match of segment.matchAll(regex)) {
      const observation: ProgressObservation = {};
      let remaining: number | null = null;
      if (watch.parser === "template") {
        template!.fields.forEach((field, i) => {
          if (field === "eta") remaining = duration(match[i + 1]!);
          else observation[field as "current" | "total"] = Number(match[i + 1]);
        });
      } else {
        observation.current = Number(match[1]);
        observation.total = Number(match[2]);
        remaining = watch.parser === "tqdm" ? duration(match[3]!)
          : duration(new RegExp(`eta:\\s*(${DURATION})`).exec(segment.slice(match.index! + match[0].length))?.[1] ?? "?");
      }
      if ([observation.current, observation.total].some(value => value != null && !Number.isFinite(value))) continue;
      const etaAt = eta(remaining, now);
      if (etaAt !== undefined) observation.etaAt = etaAt;
      last = observation;
    }
  }
  return last ?? { error: { code: "parse_no_match" } };
}
