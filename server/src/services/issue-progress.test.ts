import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIssueProgressService, resolveProgressHost } from "./issue-progress.js";
import { createHostCircuitBreaker } from "./host-circuit-breaker.js";
import { listCompanyHosts } from "./host-registry.js";
import { PROGRESS_REMOTE_SCRIPT, ProgressReadError, progressPathAllowed, readLocalProgressSource, type ProgressTransport } from "./issue-progress-source.js";

const issue = { id: "issue", companyId: "company" };
const host = { id: "local", label: "Local" };
const at = Date.parse("2026-11-30T11:00:00Z");
const baseTrack = { id: "train", label: "Training", state: "running", current: 1, total: 5, watch: { host: "local", path: "/tmp/train.log", parser: "tqdm" } };
const doc = (tracks: unknown[] = [baseTrack]) => ({ body: [{ type: "progress", v: 1 }, ...tracks].map(x => JSON.stringify(x)).join("\n"), latestRevisionId: "rev", updatedAt: new Date(at) });
const source = (body = "train 2/5 [00:02<00:03]", mtimeMs = at) => ({ path: "/tmp/train.log", body, mtimeMs, size: Buffer.byteLength(body) });
const service = (transport: ProgressTransport, extra = {}) => createIssueProgressService({ transport, hosts: async () => [host], now: () => at, draining: () => false, trackWork: work => work, breaker: createHostCircuitBreaker({ now: () => at }), ...extra });
const dirs: string[] = [];
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

describe("progress source boundaries", () => {
  it.each(["/tmp/monkey.log", "/home/user/.lmas/job/log.txt", "/home/user/.paperclip/job.log"])("allows %s", value => expect(progressPathAllowed(value)).toBe(true));
  it.each(["/tmp/.env", "/tmp/.env.local", "/tmp/test.pem", "/tmp/test.key", "/tmp/id_rsa", "/tmp/myTOKEN.log", "/tmp/secret.log", "/tmp/credentials.json", "/tmp/.hidden/log", "/tmp/a/../log", "/tmp/log x", "/tmp/log\n"])("rejects %s", value => expect(progressPathAllowed(value)).toBe(false));
  it("reads a bounded real file and rejects symlinks into secrets, FIFOs and directories", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "progress-test-")); dirs.push(dir);
    const log = path.join(dir, "monkey.log"); await writeFile(log, "x".repeat(70000));
    const read = await readLocalProgressSource(host, log, new AbortController().signal);
    expect(read.body).toHaveLength(65536); expect(read.size).toBe(70000);
    await writeFile(path.join(dir, ".env"), "NEVER_RETURN"); await symlink(path.join(dir, ".env"), path.join(dir, "safe.log"));
    await expect(readLocalProgressSource(host, path.join(dir, "safe.log"), new AbortController().signal)).rejects.toMatchObject({ code: "path_rejected" });
    execFileSync("mkfifo", [path.join(dir, "pipe")]);
    await expect(readLocalProgressSource(host, path.join(dir, "pipe"), new AbortController().signal)).rejects.toMatchObject({ code: "not_regular_file" });
    await expect(readLocalProgressSource(host, dir, new AbortController().signal)).rejects.toMatchObject({ code: "not_regular_file" });
    await expect(readLocalProgressSource(host, path.join(dir, "missing"), new AbortController().signal)).rejects.toMatchObject({ code: "not_found" });
  });
  it("executes the fixed remote script with stdin only and bounded output", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "progress-remote-")); dirs.push(dir);
    const log = path.join(dir, "remote.log"); await writeFile(log, "x".repeat(70000));
    const result = execFileSync("sh", ["-c", PROGRESS_REMOTE_SCRIPT], { input: `${log}\n` }).toString();
    const [resolved, mtime, size, body] = result.split("\0");
    expect(resolved).toBe(log); expect(Number(mtime)).toBeGreaterThan(0); expect(Number(size)).toBe(70000); expect(body).toHaveLength(65536);
    await mkdir(path.join(dir, "directory"));
    expect(execFileSync("sh", ["-c", PROGRESS_REMOTE_SCRIPT], { input: `${dir}/directory\n` }).toString()).toBe("ERROR:not_regular_file\0");
  });
  it("loads only company hosts, strips unrelated capabilities and rejects duplicate ids", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "progress-registry-")); dirs.push(dir);
    const file = path.join(dir, "hosts.json"); vi.stubEnv("PAPERCLIP_CCPOCKET_HOSTS_FILE", file);
    const hosts = [{ ...host, companyIds: ["company"], terminal: { enabled: false }, ignored: "private" }, { id: "foreign", label: "Foreign", companyIds: ["other"], sshAlias: "other" }];
    await writeFile(file, JSON.stringify({ version: 1, hosts }));
    expect(await listCompanyHosts("company")).toEqual([host]);
    await writeFile(file, JSON.stringify({ version: 1, hosts: [hosts[0], hosts[0]] }));
    await expect(listCompanyHosts("company")).rejects.toThrow("Invalid host configuration");
  });
});

describe("progress inspection", () => {
  it("returns exists:false for missing documents and isolates foreign hosts and invalid resolved paths", async () => {
    const transport = vi.fn(async () => ({ ...source(), path: "/tmp/.env", body: "NEVER_RETURN" }));
    const svc = service(transport);
    expect(await svc.inspect(issue, null)).toMatchObject({ exists: false, tracks: [] });
    const result = await svc.inspect(issue, doc([baseTrack, { ...baseTrack, id: "foreign", watch: { ...baseTrack.watch, host: "foreign" } }]));
    expect(result.tracks.map(x => x.live.error?.code)).toEqual(["path_rejected", "host_not_available"]);
    expect(JSON.stringify(result)).not.toContain("NEVER_RETURN"); expect(transport).toHaveBeenCalledTimes(1);
  });
  it("resolves localhost, the server hostname and SSH aliases only among company hosts", async () => {
    const remote = { id: "remote-a", label: "Remote A", sshAlias: "Remote-A" };
    expect(resolveProgressHost([host, remote], "localhost", "server-1")).toBe(host);
    expect(resolveProgressHost([host, remote], "127.0.0.1", "server-1")).toBe(host);
    expect(resolveProgressHost([host, remote], "Server-1", "server-1")).toBe(host);
    expect(resolveProgressHost([host, remote], "LOCAL", "server-1")).toBe(host);
    expect(resolveProgressHost([host, remote], "Remote-A", "server-1")).toBe(remote);
    expect(resolveProgressHost([host, remote], "elsewhere", "server-1")).toBeUndefined();
    expect(resolveProgressHost([remote], "localhost", "server-1")).toBeUndefined();
    expect(resolveProgressHost([host, { id: "local-2", label: "Second" }], "localhost", "server-1")).toBeUndefined();
    const transport = vi.fn(async () => source());
    const result = await service(transport, { localHostname: () => "server-1" })
      .inspect(issue, doc([{ ...baseTrack, watch: { ...baseTrack.watch, host: "localhost" } }]));
    expect(result.tracks[0]!.live).toMatchObject({ current: 2, total: 5, error: null });
    expect(transport).toHaveBeenCalledWith(host, "/tmp/train.log", expect.anything());
  });
  it("coalesces reads, caches 10 seconds, marks stale and prefers parser ETA", async () => {
    let now = at;
    const transport = vi.fn(async () => source(undefined, at - 16 * 60000));
    const svc = service(transport, { now: () => now });
    const [a, b] = await Promise.all([svc.inspect(issue, doc()), svc.inspect(issue, doc())]);
    expect(a).toEqual(b); expect(transport).toHaveBeenCalledTimes(1);
    expect(a.tracks[0]!.live).toMatchObject({ current: 2, total: 5, percent: 40, etaSource: "parser", stale: true, staleForMinutes: 16 });
    expect(a.tracks[0]!.live.etaAt).toBe(new Date(at - 16 * 60000 + 3000).toISOString());
    now += 9999; await svc.inspect(issue, doc()); expect(transport).toHaveBeenCalledTimes(1);
    now += 1; const refreshed = await svc.inspect(issue, doc()); expect(transport).toHaveBeenCalledTimes(2);
    expect(refreshed.tracks[0]!.live.etaAt).toBe(a.tracks[0]!.live.etaAt);
  });
  it("uses declared ETA before measured rate and resets the rate when source or progress resets", async () => {
    let now = at; let current = 1;
    const svc = service(async () => source(`train ${current}/5 [00:01<?]`, now), { now: () => now });
    expect((await svc.inspect(issue, doc())).tracks[0]!.live.etaSource).toBeNull();
    now += 10000; current = 2;
    const rate = (await svc.inspect(issue, doc())).tracks[0]!.live;
    expect(rate.etaSource).toBe("rate"); expect(rate.etaAt).toBe(new Date(at + 40000).toISOString());
    expect((await svc.inspect(issue, doc([{ ...baseTrack, etaAt: new Date(at + 100000).toISOString() }]))).tracks[0]!.live.etaSource).toBe("declared");
    now += 10000; current = 0;
    expect((await svc.inspect(issue, doc())).tracks[0]!.live.etaSource).toBeNull();
    now += 10000; current = 2;
    const changed = { ...baseTrack, watch: { ...baseTrack.watch, match: "train" } };
    expect((await svc.inspect(issue, doc([changed]))).tracks[0]!.live.etaSource).toBeNull();
  });
  it("keeps a slow outer bar's last observation while a fast inner bar pushes it out of the growing tail", async () => {
    let now = at; let file = { body: "train 2.00/3 ep:  67%|##| 2/3 [50:00:00<24:00:00, 9s/it]\neval:sel:  10%|#| 85/848 [08:00<70:00, 6s/it]", size: 1000, mtimeMs: at };
    const svc = service(async () => ({ path: "/tmp/train.log", ...file }), { now: () => now });
    const tracks = [{ ...baseTrack, watch: { ...baseTrack.watch, match: "train" } }, { ...baseTrack, id: "eval", watch: { ...baseTrack.watch, match: "eval" } }];
    const first = (await svc.inspect(issue, doc(tracks))).tracks.map(x => x.live);
    expect(first[0]).toMatchObject({ current: 2, total: 3, etaSource: "parser", error: null }); expect(first[1]).toMatchObject({ current: 85, total: 848 });
    // The unchanged outer line keeps the ETA from when it was seen; later inner-bar writes advance only the file time.
    now += 10001; file = { body: `${file.body}\neval:sel:  20%|#| 170/848 [16:00<62:00, 6s/it]`, size: 2000, mtimeMs: now };
    expect((await svc.inspect(issue, doc(tracks))).tracks[0]!.live).toMatchObject({ current: 2, etaAt: first[0]!.etaAt, error: null });
    now += 10001; file = { body: "eval:sel:  80%|#| 680/848 [68:00<17:00, 6s/it]", size: 90000, mtimeMs: now };
    const scrolled = (await svc.inspect(issue, doc(tracks))).tracks.map(x => x.live);
    expect(scrolled[0]).toMatchObject({ current: 2, total: 3, etaAt: first[0]!.etaAt, etaSource: "parser", error: null, stale: false });
    expect(scrolled[0]!.sourceUpdatedAt).toBe(new Date(now).toISOString()); expect(scrolled[1]).toMatchObject({ current: 680, total: 848 });
    // A shorter file is a rotation or restart: the old outer bar no longer describes it.
    now += 10001; file = { body: "eval:sel:   1%|#| 5/848 [00:30<70:00, 6s/it]", size: 500, mtimeMs: now };
    expect((await svc.inspect(issue, doc(tracks))).tracks[0]!.live.error?.code).toBe("parse_no_match");
    now += 10001; file = { body: "eval:sel:   2%|#| 9/848 [00:50<70:00, 6s/it]", size: 900, mtimeMs: now };
    expect((await svc.inspect(issue, doc(tracks))).tracks[0]!.live.error?.code).toBe("parse_no_match");
  });
  it("counts only connection failures in the progress-specific breaker and keeps failures isolated", async () => {
    const breaker = createHostCircuitBreaker({ now: () => at });
    const svc = service(async (_host, path) => { throw new ProgressReadError(path.endsWith("missing") ? "not_found" : "read_failed", !path.endsWith("missing")); }, { breaker });
    expect((await svc.inspect(issue, doc([{ ...baseTrack, watch: { ...baseTrack.watch, path: "/tmp/missing" } }]))).tracks[0]!.live.error?.code).toBe("not_found");
    expect(breaker.snapshot()).toHaveLength(0);
    await svc.inspect(issue, doc());
    expect(breaker.snapshot()[0]!.hostId).toBe("progress:local"); expect(breaker.openUntil("local")).toBeNull();
    expect((await svc.inspect(issue, doc())).tracks[0]!.live.error?.code).toBe("circuit_open");
  });
  it("times out an unresponsive source after 10s and respects drain without starting transport", async () => {
    vi.useFakeTimers();
    const transport = vi.fn<ProgressTransport>(() => new Promise(() => {}));
    const breaker = createHostCircuitBreaker({ now: () => at });
    const svc = service(transport, { breaker });
    const reading = svc.inspect(issue, doc()); await vi.advanceTimersByTimeAsync(10000);
    expect((await reading).tracks[0]!.live.error?.code).toBe("timeout"); expect(breaker.snapshot()[0]!.hostId).toBe("progress:local");
    const draining = service(transport, { draining: () => true });
    expect((await draining.inspect(issue, doc())).tracks[0]!.live.error?.code).toBe("read_failed"); expect(transport).toHaveBeenCalledTimes(1);
  });
  it("admits at most four per host and sixteen globally and lets other hosts progress", async () => {
    const resolvers: (() => void)[] = []; let active = 0; let max = 0; const counts = new Map<string, number>();
    const transport: ProgressTransport = async h => {
      active++; max = Math.max(max, active); counts.set(h.id, (counts.get(h.id) ?? 0) + 1);
      expect(counts.get(h.id)).toBeLessThanOrEqual(4);
      await new Promise<void>(resolve => resolvers.push(resolve));
      active--; counts.set(h.id, counts.get(h.id)! - 1); return source();
    };
    const svc = service(transport, { hosts: async () => Array.from({ length: 5 }, (_, i) => ({ id: `h${i}`, label: "Host" })) });
    const tracks = Array.from({ length: 20 }, (_, i) => ({ ...baseTrack, id: `x${i}`, watch: { ...baseTrack.watch, host: `h${i % 5}`, path: `/tmp/${i}.log` } }));
    const reading = svc.inspect(issue, doc(tracks));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(resolvers).toHaveLength(16); expect(max).toBe(16);
    while (resolvers.length) { resolvers.splice(0).forEach(resolve => resolve()); for (let i = 0; i < 10; i++) await Promise.resolve(); }
    expect((await reading).tracks).toHaveLength(20);
  });
});
