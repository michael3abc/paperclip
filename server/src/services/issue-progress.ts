import { hostname } from "node:os";
import { parseProgressDocument, type IssueProgressResponse, type ProgressTrack, type ProgressLive, type ProgressErrorCode } from "@paperclipai/shared";
import { listCompanyHosts, type RegistryHost } from "./host-registry.js";
import { hostCircuitBreaker, type HostCircuitBreaker } from "./host-circuit-breaker.js";
import { isIdleTaskDrainActive, trackIdleWork } from "./task-admission.js";
import { parseProgressSource, type ParsedProgress } from "./issue-progress-parsers.js";
import { ProgressReadError, progressPathAllowed, readLocalProgressSource, readRemoteProgressSource, type ProgressSource, type ProgressTransport } from "./issue-progress-source.js";

interface SourceObservation { source: ProgressSource; observedAt: number }
interface Point { current: number; at: number; mtimeMs: number }
interface Rate { source: string; previous?: Point; latest: Point }
interface Carried { source: string; size: number; mtimeMs: number; data: ParsedProgress }
interface Document { body?: string; latestRevisionId: string | null; updatedAt: Date | string }
interface Dependencies {
  hosts?: (companyId: string) => Promise<RegistryHost[]>;
  transport?: ProgressTransport;
  now?: () => number;
  breaker?: HostCircuitBreaker;
  draining?: () => boolean;
  trackWork?: <T>(work: Promise<T>) => Promise<T>;
  localHostname?: () => string;
}
function boundedSet<K, V>(map: Map<K, V>, key: K, value: V, limit = 1024) {
  map.delete(key); map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value!);
}

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1"]);
/**
 * Resolve a watch host among the company's registry hosts only. Exact ids win; otherwise a
 * unique case-insensitive id or SSH alias. Agents also name the Paperclip host as localhost
 * or its hostname: those mean the company's single local host (no SSH alias).
 */
export function resolveProgressHost(available: RegistryHost[], name: string, localHostname: string): RegistryHost | undefined {
  const exact = available.find(host => host.id === name);
  if (exact) return exact;
  const lower = name.toLowerCase();
  const named = available.filter(host => host.id.toLowerCase() === lower || host.sshAlias?.toLowerCase() === lower);
  if (named.length) return named.length === 1 ? named[0] : undefined;
  if (!LOOPBACK_NAMES.has(lower) && lower !== localHostname.toLowerCase()) return undefined;
  const local = available.filter(host => !host.sshAlias);
  return local.length === 1 ? local[0] : undefined;
}

/** Process-owned caches and admission; no background jobs or agent wakes. */
export function createIssueProgressService(deps: Dependencies = {}) {
  const now = deps.now ?? Date.now;
  const hosts = deps.hosts ?? listCompanyHosts;
  const breaker = deps.breaker ?? hostCircuitBreaker;
  const draining = deps.draining ?? isIdleTaskDrainActive;
  const trackWork = deps.trackWork ?? trackIdleWork;
  const localHostname = deps.localHostname ?? hostname;
  const cache = new Map<string, { expires: number; value: SourceObservation }>();
  const pending = new Map<string, Promise<SourceObservation>>();
  const rates = new Map<string, Rate>();
  const carried = new Map<string, Carried>();
  const perHost = new Map<string, number>();
  const waiting = new Set<() => void>();
  let active = 0;

  async function permit(hostId: string, signal: AbortSignal) {
    while (active >= 16 || (perHost.get(hostId) ?? 0) >= 4) {
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const wake = () => { cleanup(); resolve(); };
        const abort = () => { cleanup(); reject(new ProgressReadError("timeout")); };
        const cleanup = () => { waiting.delete(wake); signal.removeEventListener("abort", abort); };
        waiting.add(wake); signal.addEventListener("abort", abort, { once: true });
      });
    }
    signal.throwIfAborted();
    active++; perHost.set(hostId, (perHost.get(hostId) ?? 0) + 1);
    return () => {
      active--; const count = (perHost.get(hostId) ?? 1) - 1;
      if (count) perHost.set(hostId, count); else perHost.delete(hostId);
      for (const wake of [...waiting]) wake();
    };
  }
  function read(companyId: string, host: RegistryHost, path: string): Promise<SourceObservation> {
    if (!progressPathAllowed(path)) return Promise.reject(new ProgressReadError("path_rejected"));
    const key = JSON.stringify([companyId, host.id, host.sshAlias, path]);
    const cached = cache.get(key);
    if (cached && cached.expires > now()) {
      boundedSet(cache, key, cached);
      return Promise.resolve(cached.value);
    }
    const existing = pending.get(key);
    if (existing) return existing;
    if (draining()) return Promise.reject(new ProgressReadError("read_failed"));
    const operation = trackWork((async () => {
      const controller = new AbortController();
      let transportStarted = false;
      let release: (() => void) | undefined;
      let timer: ReturnType<typeof setTimeout>;
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new ProgressReadError("timeout", transportStarted)); }, 10000);
      });
      try {
        const value = await Promise.race([(async () => {
          release = await permit(host.id, controller.signal);
          if (draining()) throw new ProgressReadError("read_failed");
          if (breaker.openUntil(`progress:${host.id}`)) throw new ProgressReadError("circuit_open");
          transportStarted = true;
          const transport = deps.transport ?? (host.sshAlias ? readRemoteProgressSource : readLocalProgressSource);
          const source = await transport(host, path, controller.signal);
          // Injected/remote transports have the same post-resolution boundary.
          if (!progressPathAllowed(source.path)) throw new ProgressReadError("path_rejected");
          if (!Number.isFinite(source.mtimeMs) || !Number.isSafeInteger(source.size) || source.size < 0) throw new ProgressReadError("read_failed");
          return { source, observedAt: now() };
        })(), timedOut]);
        breaker.recordSuccess(`progress:${host.id}`);
        boundedSet(cache, key, { expires: now() + 10000, value });
        return value;
      } catch (error) {
        const failure = error instanceof ProgressReadError ? error : new ProgressReadError("read_failed");
        if (failure.connectionFailure) breaker.recordFailure(`progress:${host.id}`, "host_unavailable");
        throw failure;
      } finally { clearTimeout(timer!); release?.(); }
    })()).finally(() => pending.delete(key));
    pending.set(key, operation);
    return operation;
  }
  function live(track: ProgressTrack, at: number): ProgressLive {
    return { current: track.current, total: track.total, percent: null, etaAt: track.etaAt,
      etaSource: track.etaAt ? "declared" : null, observedAt: new Date(at).toISOString(), sourceUpdatedAt: track.updatedAt,
      stale: false, staleForMinutes: 0, state: track.state, next: track.next, note: track.note, error: null };
  }
  async function inspect(issue: { id: string; companyId: string }, document: Document | null): Promise<IssueProgressResponse> {
    const parsed = parseProgressDocument(document?.body);
    const response: IssueProgressResponse = { issueId: issue.id, exists: document !== null, revisionId: document?.latestRevisionId ?? null,
      title: parsed?.title ?? null, updatedAt: parsed?.updatedAt ?? (document ? new Date(document.updatedAt).toISOString() : null),
      invalidLines: parsed?.invalidLines ?? (document ? 1 : 0), tracks: [] };
    if (!parsed) return response;
    let available: RegistryHost[] = [];
    if (parsed.tracks.some(track => track.watch)) {
      try { available = await hosts(issue.companyId); } catch { /* Each watch explicitly surfaces host_not_available. */ }
    }
    response.tracks = await Promise.all(parsed.tracks.map(async track => {
      const value = live(track, now());
      if (track.watch) {
        const host = resolveProgressHost(available, track.watch.host, localHostname());
        try {
          if (!host) throw new ProgressReadError("host_not_available");
          const observation = await read(issue.companyId, host, track.watch.path);
          const { source, observedAt } = observation;
          let data = parseProgressSource(source.body, track.watch, source.mtimeMs, source.size);
          value.observedAt = new Date(observedAt).toISOString();
          value.sourceUpdatedAt = new Date(source.mtimeMs).toISOString();
          const rateKey = `${issue.id}:${track.id}`;
          const sourceKey = JSON.stringify([issue.companyId, host.id, host.sshAlias, source.path, track.watch]);
          const kept = carried.get(rateKey);
          const growing = kept?.source === sourceKey && source.size >= kept.size && source.mtimeMs >= kept.mtimeMs;
          if (!data.error) {
            // Parser ETA is anchored to the file time. When the matched line is unchanged and
            // only other bars wrote to the file, keep the anchor from when it was first seen.
            if (growing && kept!.data.current === data.current && kept!.data.total === data.total && kept!.data.etaAt != null && data.etaAt != null) data = { ...data, etaAt: kept!.data.etaAt };
            boundedSet(carried, rateKey, { source: sourceKey, size: source.size, mtimeMs: source.mtimeMs, data });
          } else if (data.error.code === "parse_no_match" && growing) {
            // A fast inner bar (evaluation inside training) can push the slow outer bar's
            // last line out of the bounded tail. While the same file keeps growing, its
            // last observation still describes the job; a shorter file starts over.
            boundedSet(carried, rateKey, { ...kept!, size: source.size, mtimeMs: source.mtimeMs });
            data = kept!.data;
          } else carried.delete(rateKey);
          if (data.error) value.error = data.error;
          else {
            for (const field of ["current", "total", "state", "next", "note"] as const) {
              if (data[field] !== undefined) Object.assign(value, { [field]: data[field] });
            }
            if (data.etaAt != null) { value.etaAt = data.etaAt; value.etaSource = "parser"; }
            let rate = rates.get(rateKey);
            if (value.current !== null) {
              const point = { current: value.current, at: observedAt, mtimeMs: source.mtimeMs };
              if (!rate || rate.source !== sourceKey || value.current < rate.latest.current || source.mtimeMs < rate.latest.mtimeMs) {
                rate = { source: sourceKey, latest: point };
              } else if (observedAt > rate.latest.at && value.current > rate.latest.current) {
                rate = { source: sourceKey, previous: rate.latest, latest: point };
              }
              boundedSet(rates, rateKey, rate);
              if (!value.etaAt && rate.previous && value.total !== null && value.total >= value.current) {
                const speed = (rate.latest.current - rate.previous.current) / (rate.latest.at - rate.previous.at);
                const etaMs = rate.latest.at + (value.total - rate.latest.current) / speed;
                if (speed > 0 && Number.isFinite(etaMs) && Math.abs(etaMs) <= 8.64e15) {
                  value.etaAt = new Date(etaMs).toISOString(); value.etaSource = "rate";
                }
              }
            } else rates.delete(rateKey);
          }
        } catch (error) { value.error = { code: error instanceof ProgressReadError ? error.code : "read_failed" as ProgressErrorCode }; }
      }
      if (value.current !== null && value.total !== null && value.total > 0) value.percent = Math.min(100, Math.max(0, value.current / value.total * 100));
      value.staleForMinutes = value.sourceUpdatedAt ? Math.max(0, Math.floor((now() - Date.parse(value.sourceUpdatedAt)) / 60000)) : 0;
      value.stale = value.state === "running" && value.sourceUpdatedAt !== null && now() - Date.parse(value.sourceUpdatedAt) > track.staleMinutes * 60000;
      return { ...track, live: value };
    }));
    return response;
  }
  return { inspect };
}
