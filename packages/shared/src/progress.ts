import { z } from "zod";

/** Shared wire contract: both the board and server consume this issue document. */
export const PROGRESS_DOCUMENT_KEY = "progress";
export const progressStateSchema = z.enum(["queued", "running", "paused", "done", "failed"]);
export const progressNumberSchema = z.number().finite().nonnegative();
export const progressTimeSchema = z.iso.datetime({ offset: true }).nullable();
export const progressAbsolutePathSchema = z.string().max(4096).regex(/^\/[a-zA-Z0-9/_.@+-]*$/)
  .refine(value => !value.split("/").includes(".."));
export const progressWatchSchema = z.object({
  host: z.string().regex(/^[a-zA-Z0-9_.-]+$/),
  path: progressAbsolutePathSchema,
  parser: z.enum(["tqdm", "mmengine", "json", "template"]),
  match: z.string().max(80).optional(),
  template: z.string().min(1).max(200).optional(),
}).refine(value => value.parser === "template" ? value.template !== undefined : value.template === undefined);
export const progressTrackSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/),
  label: z.string().min(1).max(120),
  state: progressStateSchema,
  current: progressNumberSchema.nullable().default(null),
  total: progressNumberSchema.nullable().default(null),
  unit: z.string().max(16).default(""),
  startedAt: progressTimeSchema.default(null),
  etaAt: progressTimeSchema.default(null),
  updatedAt: progressTimeSchema.default(null),
  next: z.string().max(300).nullable().default(null),
  note: z.string().max(300).nullable().default(null),
  staleMinutes: z.number().int().min(1).max(1440).default(15),
  watch: progressWatchSchema.optional(),
});
const headerSchema = z.object({
  type: z.literal("progress"), v: z.literal(1), title: z.string().max(120).optional(),
  updatedAt: progressTimeSchema.optional(),
});
export type ProgressState = z.infer<typeof progressStateSchema>;
export type ProgressWatch = z.infer<typeof progressWatchSchema>;
export type ProgressTrack = z.infer<typeof progressTrackSchema>;
export interface ProgressDocument {
  title: string | null;
  updatedAt: string | null;
  invalidLines: number;
  tracks: ProgressTrack[];
}

/** Invalid headers are distinguishable from a valid empty document; bad tracks are isolated. */
export function parseProgressDocument(body: string | null | undefined): ProgressDocument | null {
  const lines = (body ?? "").split("\n").map(line => line.trim()).filter(Boolean);
  let raw: unknown;
  try { raw = JSON.parse(lines[0] ?? ""); } catch { return null; }
  const header = headerSchema.safeParse(raw);
  if (!header.success) return null;
  const tracks: ProgressTrack[] = [];
  const ids = new Set<string>();
  let invalidLines = 0;
  for (const line of lines.slice(1)) {
    try { raw = JSON.parse(line); } catch { invalidLines++; continue; }
    const track = progressTrackSchema.safeParse(raw);
    if (!track.success || ids.has(track.data.id) || tracks.length >= 20) { invalidLines++; continue; }
    ids.add(track.data.id);
    tracks.push(track.data);
  }
  return { title: header.data.title ?? null, updatedAt: header.data.updatedAt ?? null, invalidLines, tracks };
}

export type ProgressErrorCode = "host_not_available" | "path_rejected" | "not_found" | "not_regular_file"
  | "read_failed" | "timeout" | "circuit_open" | "parse_no_match" | "too_large" | "invalid_json";
export interface ProgressLive {
  current: number | null;
  total: number | null;
  percent: number | null;
  etaAt: string | null;
  etaSource: "parser" | "declared" | "rate" | null;
  observedAt: string;
  sourceUpdatedAt: string | null;
  stale: boolean;
  staleForMinutes: number;
  state: ProgressState;
  next: string | null;
  note: string | null;
  error: { code: ProgressErrorCode } | null;
}
export interface IssueProgressResponse {
  issueId: string;
  exists: boolean;
  revisionId: string | null;
  title: string | null;
  updatedAt: string | null;
  invalidLines: number;
  tracks: (ProgressTrack & { live: ProgressLive })[];
}
