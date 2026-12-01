/**
 * HOM-865: attention / attention-summary latency on an explicitly owned, restored database.
 * Mounts only the attention routes, injects a board actor, never boots schedulers.
 *
 *   ATTENTION_PROFILE_DB=postgres://user:pw@127.0.0.1:PORT/db \
 *   ATTENTION_PROFILE_OUT=/abs/new/dir node --import tsx server/scripts/profile-attention-latency.ts LABEL [COMPANY_ID]
 *
 * Reports sequential p50/p95 per endpoint, a navigation-burst scenario (the feed,
 * the summary and a second tab's pair started together, repeated), event-loop delay,
 * and an optional CPU profile (ATTENTION_PROFILE_CPU=1).
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { Session } from "node:inspector";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import express from "express";
import { createDb, withDatabaseOperation } from "@paperclipai/db";
import { attentionRoutes } from "../src/routes/attention.js";
import { authorizationReadScope } from "../src/services/authorization-read-scope.js";
import type { AuthorizationActor } from "../src/services/authorization.js";

const [label, companyArg] = process.argv.slice(2);
const url = process.env.ATTENTION_PROFILE_DB ?? "";
const out = process.env.ATTENTION_PROFILE_OUT ?? "";
assert(label && /^[a-z0-9-]+$/.test(label), "label required");
assert(["127.0.0.1", "localhost"].includes(new URL(url).hostname), "database must be loopback and owned");
assert(path.isAbsolute(out), "ATTENTION_PROFILE_OUT must be an absolute path");
await fs.mkdir(out, { recursive: true });
const sequentialRuns = Number(process.env.ATTENTION_PROFILE_RUNS ?? 30);
const burstRuns = Number(process.env.ATTENTION_PROFILE_BURSTS ?? 15);
const db = createDb(url, { maxConnections: Number(process.env.ATTENTION_PROFILE_POOL ?? 10), applicationName: "hom865-profile" });
const [company] = companyArg
  ? [{ id: companyArg }]
  : await db.$client`select id from companies order by created_at limit 1`;
assert(company);
const companyId = company.id as string;
const [member] = await db.$client`select principal_id as id from company_memberships where company_id=${companyId} and principal_type='user' and status='active' order by created_at limit 1`;
assert(member);
const actor: AuthorizationActor = { type: "board", source: "session", userId: member.id, companyIds: [companyId], isInstanceAdmin: true };
const app = express();
// A synthetic viewer number makes the reader key distinct without changing authorization,
// so several tabs/people can be simulated without the read coalescer merging them.
app.use((req, res, next) => {
  if (req.method !== "GET") { res.sendStatus(405); return; }
  const viewer = req.header("x-profile-viewer");
  req.actor = (viewer ? { ...actor, profileViewer: viewer } : { ...actor }) as AuthorizationActor; next();
});
app.use(authorizationReadScope);
app.use((req, _res, next) => withDatabaseOperation(req.path, next));
app.use("/api", attentionRoutes(db));
app.use((err: any, _req: any, res: any, _next: any) => { console.error(err.name, err.message?.slice(0, 120), err.cause?.message ?? err.cause); res.status(err.status ?? 500).json({ error: "failed" }); });
const server = app.listen(0, "127.0.0.1");
await new Promise<void>(resolve => server.once("listening", resolve));
const address = server.address(); assert(address && typeof address !== "string");
const base = `http://127.0.0.1:${address.port}/api`;
const paths = {
  attention: `/companies/${companyId}/attention?all=true&view=mine`,
  summary: `/companies/${companyId}/attention/summary`,
};
const get = async (endpoint: string, viewer?: number) => {
  const start = performance.now(); const response = await fetch(base + endpoint, viewer === undefined ? undefined : { headers: { "x-profile-viewer": String(viewer) } });
  assert.equal(response.status, 200, endpoint);
  await response.arrayBuffer();
  return performance.now() - start;
};
const pct = (values: number[], p: number) => { const a = [...values].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * p))]!; };
const stats = (values: number[]) => ({ n: values.length, p50: +pct(values, .5).toFixed(1), p95: +pct(values, .95).toFixed(1), max: +Math.max(...values).toFixed(1) });
const session = new Session(); session.connect();
const post = (method: string) => new Promise<any>((resolve, reject) => session.post(method as any, (err, result) => err ? reject(err) : resolve(result)));
const report: Record<string, unknown> = { label, companyId, sequential: {} as Record<string, unknown> };
try {
  const single = process.env.ATTENTION_PROFILE_SINGLE as keyof typeof paths | undefined;
  if (single) {
    // One request after a warm-up, for statement-log analysis.
    await get(paths[single]); await new Promise(resolve => setTimeout(resolve, 500));
    console.log("SINGLE_START");
    console.log(`SINGLE ${single} ${(await get(paths[single])).toFixed(1)} ms`);
    process.exitCode = 0; throw new Error("single-done");
  }
  for (const endpoint of Object.values(paths)) { await get(endpoint); await get(endpoint); }
  const cpu = process.env.ATTENTION_PROFILE_CPU === "1";
  if (cpu) await post("Profiler.enable");
  for (const name of ["attention", "summary"] as const) {
    if (cpu) await post("Profiler.start");
    const times: number[] = [];
    for (let i = 0; i < sequentialRuns; i++) times.push(await get(paths[name]));
    if (cpu) {
      const { profile } = await post("Profiler.stop");
      await fs.writeFile(path.join(out, `${label}-${name}.cpuprofile`), JSON.stringify(profile));
    }
    (report.sequential as Record<string, unknown>)[name] = stats(times);
  }
  // A navigation burst: two tabs (or one tab plus a live-event refetch) ask for the feed and the summary together.
  const burst: Record<string, number[]> = { attention: [], summary: [], loopMax: [] };
  for (let i = 0; i < burstRuns; i++) {
    const lag = monitorEventLoopDelay({ resolution: 10 }); lag.enable();
    // The second pair starts a little later, as a second tab or the next navigation would.
    const first = Promise.all([get(paths.attention), get(paths.summary)]);
    await new Promise(resolve => setTimeout(resolve, 60));
    const second = Promise.all([get(paths.attention), get(paths.summary)]);
    const [[a1, s1], [a2, s2]] = await Promise.all([first, second]);
    lag.disable();
    burst.attention!.push(a1, a2); burst.summary!.push(s1, s2); burst.loopMax!.push(lag.max / 1e6);
  }
  // Several tabs at once, each sending the summary first and the feed a few ms later (the order
  // that production shows for about half of the pairs).
  const viewers = Number(process.env.ATTENTION_PROFILE_VIEWERS ?? 4);
  const tabs: Record<string, number[]> = { summary: [], attention: [], pair: [] };
  for (let i = 0; i < burstRuns; i++) {
    const one = async (viewer: number) => {
      const started = performance.now();
      const summary = get(paths.summary, viewer);
      await new Promise(resolve => setTimeout(resolve, 8));
      const attention = get(paths.attention, viewer);
      const [s, a] = await Promise.all([summary, attention]);
      tabs.summary!.push(s); tabs.attention!.push(a); tabs.pair!.push(performance.now() - started);
    };
    await Promise.all(Array.from({ length: viewers }, (_, v) => one(i * viewers + v + 1)));
  }
  report.tabs = { viewers, summary: stats(tabs.summary!), attention: stats(tabs.attention!), pair: stats(tabs.pair!) };
  report.burst = { attention: stats(burst.attention!), summary: stats(burst.summary!), eventLoopMaxMs: stats(burst.loopMax!) };
  await fs.writeFile(path.join(out, `${label}-timings.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (error) { if ((error as Error).message !== "single-done") throw error; } finally { session.disconnect(); server.close(); await db.$client.end({ timeout: 1 }); }
