#!/usr/bin/env node
// HOM-1531: click -> "latest message readable" study for Agent Chat tab / agent switches.
// Fully isolated: loopback mock API (mock-api.mjs), synthetic fixture, production UI bundle served
// statically, dedicated headless Chromium with every non-loopback request blocked, no WebSocket upstream.
//
//   node tests/perf/chat-switch/run.mjs --exp a1|a2|a3|smoke --dist <ui dist> --out <dir> [options]
//
// Options: --repeats N  --warm N  --delay-ms 800  --quiet-ms 1500  --cond name[,name]  --viewport 1440x1000
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startMock, buildFixture, CO } from "./mock-api.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
const exp = opt("exp", "smoke");
const dist = path.resolve(opt("dist", path.join(here, "ui-dist")));
const outDir = path.resolve(opt("out", path.join(here, "out", exp)));
const repeats = Number(opt("repeats", exp === "a2" ? 3 : 5));
const warmCount = Number(opt("warm", 5));
const delayMs = Number(opt("delay-ms", 800));
const quietMs = Number(opt("quiet-ms", 1500));
const [vw, vh] = opt("viewport", "1440x1000").split("x").map(Number);
const onlyConds = opt("cond", "")?.split(",").filter(Boolean);
const dwellMs = Number(opt("dwell-ms", 600));
const rapidGapMs = Number(opt("rapid-gap-ms", 0)); // >0: after "readable" wait only this long, not for quiet (exp rapid)
let rapidMode = false;

function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_ROOT, path.join(here, "../../../"), "/home/michael/runtimes/playwright-mcp/0.0.83/"].filter(Boolean);
  for (const root of candidates) {
    try { return createRequire(path.join(path.resolve(root), "/")) ("playwright-core"); } catch { /* try next */ }
  }
  throw new Error("playwright-core not found; set PLAYWRIGHT_ROOT to a directory that can resolve it");
}
const { chromium } = loadPlaywright();

// ---------------------------------------------------------------- in-page instrumentation
const INIT_SCRIPT = `(() => {
  const P = window.__perf = { longTasks: [], armed: false, clickAt: null, pointerAt: null, routeAt: null, firstVisibleAt: null, readableAt: null, target: null, prevId: null, loopId: 0, pathAtReady: null, prevStillVisible: null, visibleComments: null };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.longTasks.push({ start: e.startTime, dur: e.duration }); }).observe({ type: "longtask", buffered: true }); } catch {}
  document.addEventListener("pointerdown", () => { if (P.armed && P.pointerAt == null) P.pointerAt = performance.now(); }, true);
  document.addEventListener("click", () => { if (P.armed && P.clickAt == null) P.clickAt = performance.now(); }, true);
  for (const k of ["pushState", "replaceState"]) { const o = history[k]; history[k] = function (...a) { if (P.armed && P.clickAt != null && P.routeAt == null) P.routeAt = performance.now(); return o.apply(this, a); }; }
  const vis = (id) => {
    const el = document.getElementById("comment-" + id);
    if (!el) return false;
    const sc = el.closest('[data-testid="task-chat-scroller"]');
    if (!sc) return false;
    try { if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true })) return false; } catch { return false; }
    for (let a = el; a; a = a.parentElement) if (a.hasAttribute("inert") || a.getAttribute("aria-hidden") === "true" || a.hidden) return false;
    const r = el.getBoundingClientRect(), s = sc.getBoundingClientRect();
    if (r.height <= 0 || s.height <= 0) return false;
    return r.bottom > s.top + 1 && r.top < s.bottom - 1;
  };
  window.__perfArm = (id, prevId, fromNavStart) => {
    Object.assign(P, { armed: true, clickAt: fromNavStart ? 0 : null, pointerAt: null, routeAt: null, firstVisibleAt: null, readableAt: null, target: id, prevId, pathAtReady: null, prevStillVisible: null });
    const my = ++P.loopId; let ok = 0;
    const tick = () => {
      if (P.loopId !== my || P.readableAt != null) return;
      if (P.clickAt != null && vis(id)) {
        ok += 1;
        if (ok === 1) P.firstVisibleAt = performance.now();
        if (ok >= 3) { // visible on three consecutive frames == first frame + two paint frames
          P.readableAt = performance.now(); P.pathAtReady = location.pathname;
          P.prevStillVisible = prevId ? vis(prevId) : false;
          P.visibleComments = [...document.querySelectorAll('[id^="comment-"]')].filter((e) => e.checkVisibility()).length;
          return;
        }
      } else { ok = 0; P.firstVisibleAt = null; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
})();`;

// ---------------------------------------------------------------- helpers
const median = (xs) => { const v = xs.filter((x) => x != null).sort((a, b) => a - b); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const round = (x, d = 1) => (x == null ? null : Number(x.toFixed(d)));
const stats = (xs) => { const v = xs.filter((x) => x != null); return v.length ? { n: v.length, median: round(median(v)), min: round(Math.min(...v)), max: round(Math.max(...v)) } : { n: 0, median: null, min: null, max: null }; };
const short = (s) => s.replace(/[0-9a-f]{8}-0000-4000-8000-0*([0-9a-f]+)/g, (_, n) => `#${n}`).replace(/c0000000-0000-4000-8000-000000000001/g, "CO");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fixture = buildFixture();
const chatOf = (key, slot = 1) => fixture.chats.find((c) => c.key === key && c.slot === slot);
const lastId = (chat) => chat.comments.at(-1).id;
const label = (chat) => `${chat.key}/${chat.slot}`;

const mock = await startMock({ dist, fixture });
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"] });
const blocked = [];
const base = `http://127.0.0.1:${mock.port}`;

async function newSession(delays = {}) {
  mock.state.delays = { ...delays };
  const ctx = await browser.newContext({ viewport: { width: vw, height: vh } });
  await ctx.route("**/*", (r) => { const u = r.request().url(); if (u.startsWith(base) || u.startsWith("data:") || u.startsWith("blob:")) return r.continue(); blocked.push(short(u)); return r.abort(); });
  const page = await ctx.newPage();
  const sockets = [];
  await page.routeWebSocket(/events\/ws/, (ws) => { sockets.push(ws); });
  await page.addInitScript(INIT_SCRIPT);
  return { ctx, page, sockets, lastSlot: { alpha: 1, beta: 1 }, visited: new Set() };
}

async function waitQuiet(maxMs = 15000) {
  const t0 = Date.now(); let timedOut = false;
  for (;;) {
    const log = mock.state.log; const now = mock.nowMs();
    const inflight = log.some((e) => e.end == null);
    const lastActivity = log.reduce((m, e) => Math.max(m, e.end ?? e.start, e.start), 0);
    if (!inflight && now - lastActivity >= quietMs) break;
    if (Date.now() - t0 > maxMs) { timedOut = true; break; }
    await sleep(50);
  }
  return timedOut;
}

async function clockOffset(page) {
  const a = mock.nowMs(); const pn = await page.evaluate(() => performance.now()); const b = mock.nowMs();
  return (a + b) / 2 - pn; // server ms = page ms + offset
}

function summarize(entries, clickSrv, readableSrv) {
  const byCat = {};
  for (const e of entries) {
    const c = (byCat[e.category] ??= { count: 0, delayedHits: 0, firstStartMs: null, lastEndMs: null, beforeReadable: 0 });
    c.count += 1; if (e.delay > 0) c.delayedHits += 1;
    const s = e.start - clickSrv, en = (e.end ?? e.start) - clickSrv;
    c.firstStartMs = c.firstStartMs == null ? round(s) : Math.min(c.firstStartMs, round(s));
    c.lastEndMs = c.lastEndMs == null ? round(en) : Math.max(c.lastEndMs, round(en));
    if (e.start < readableSrv) c.beforeReadable += 1;
  }
  return byCat;
}

/**
 * Perform one real click and measure it.
 * @param s session  @param spec {name, kind, locator, target(chat), prev(chat), inject?:(session)=>Promise}
 */
async function measureClick(s, spec) {
  const { page } = s;
  await page.evaluate(([id, prev]) => window.__perfArm(id, prev, false), [lastId(spec.target), spec.prev ? lastId(spec.prev) : null]);
  const off = await clockOffset(page);
  const logStart = mock.state.log.length;
  const carryStart = mock.nowMs();
  const inflightAtArm = mock.state.log.filter((e) => e.end == null).length;
  const targetPath = spec.target.slot === 1 ? `/HOM/chats/${spec.target.key}` : `/HOM/chats/${spec.target.key}/${spec.target.slot}`;
  await spec.locator.click({ timeout: 10000 });
  if (spec.inject) setTimeout(() => { spec.inject(s).catch(() => {}); }, spec.injectAfterMs ?? 100);
  await page.waitForFunction(() => window.__perf.readableAt != null, null, { timeout: 30000, polling: 20 });
  const perf = await page.evaluate(() => JSON.parse(JSON.stringify(window.__perf)));
  const timedOut = rapidMode ? (await new Promise((r) => setTimeout(r, rapidGapMs)), false) : await waitQuiet();
  const clickSrv = perf.clickAt + off, readableSrv = perf.readableAt + off;
  const entries = mock.state.log.slice(logStart);
  const prevInflight = mock.state.log.slice(0, logStart).filter((e) => e.end == null || e.end > clickSrv).length;
  const endMax = entries.reduce((m, e) => Math.max(m, e.end ?? e.start), clickSrv);
  const seen = new Map(); const dups = [];
  for (const e of entries) { if (e.method !== "GET") continue; const k = e.path; if (seen.has(k)) dups.push(short(k)); else seen.set(k, 1); }
  const lt = perf.longTasks.map((t) => ({ start: t.start - perf.clickAt, dur: t.dur })).filter((t) => t.start + t.dur > 0);
  const toReady = lt.filter((t) => t.start < perf.readableAt - perf.clickAt);
  const toBg = lt.filter((t) => t.start < endMax - clickSrv);
  const record = {
    name: spec.name, kind: spec.kind, visit: spec.visit, target: label(spec.target), prev: spec.prev ? label(spec.prev) : null,
    urlAfter: await page.evaluate(() => location.pathname), expectedPath: targetPath,
    targetMatches: perf.pathAtReady === targetPath,
    prevStillVisibleAtReadable: perf.prevStillVisible,
    clickToRouteMs: perf.routeAt != null ? round(perf.routeAt - perf.clickAt) : null,
    clickToFirstVisibleMs: round(perf.firstVisibleAt - perf.clickAt),
    clickToReadableMs: round(perf.readableAt - perf.clickAt),
    clickToBackgroundCompleteMs: round(endMax - clickSrv),
    quiescenceTimedOut: timedOut,
    requestCount: entries.length,
    requestsStartedBeforeReadable: entries.filter((e) => e.start < readableSrv).length,
    requests: summarize(entries, clickSrv, readableSrv),
    inflightFromPreviousChatAtClick: prevInflight, inflightAtArm,
    duplicateGetCount: dups.length, duplicateGets: dups.slice(0, 20),
    longTasks: { toReadableCount: toReady.length, toReadableTotalMs: round(toReady.reduce((a, t) => a + t.dur, 0)), toReadableMaxMs: round(Math.max(0, ...toReady.map((t) => t.dur))), toBackgroundCount: toBg.length, toBackgroundTotalMs: round(toBg.reduce((a, t) => a + t.dur, 0)) },
    readableBeforeMetaDoneMs: (() => { const d = entries.filter((e) => e.delay > 0 && e.category.startsWith("meta-")); return d.length ? round(Math.min(...d.map((e) => e.end ?? Infinity)) - readableSrv) : null; })(),
    timeline: entries.map((e) => ({ cat: e.category, m: e.method, path: short(e.path).slice(0, 110), startMs: round(e.start - clickSrv), endMs: round((e.end ?? e.start) - clickSrv), delay: e.delay })),
  };
  s.visited.add(label(spec.target));
  return record;
}

async function initialLoad(s, chat) {
  const { page } = s;
  await page.addInitScript(([id]) => { window.__perfArm(id, null, true); }, [lastId(chat)]);
  const logStart = mock.state.log.length;
  const t0 = mock.nowMs();
  await page.goto(`${base}/HOM/chats/${chat.key}${chat.slot === 1 ? "" : "/" + chat.slot}`, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__perf && window.__perf.readableAt != null, null, { timeout: 40000, polling: 20 });
  const perf = await page.evaluate(() => JSON.parse(JSON.stringify(window.__perf)));
  const timedOut = await waitQuiet();
  const entries = mock.state.log.slice(logStart);
  const endMax = entries.reduce((m, e) => Math.max(m, e.end ?? e.start), t0);
  // clickAt=0 means navigation start of the page; readableAt is relative to it.
  s.visited.add(label(chat));
  return { name: "initial-load", kind: "load", visit: "cold", target: label(chat), clickToReadableMs: round(perf.readableAt), clickToFirstVisibleMs: round(perf.firstVisibleAt), clickToBackgroundCompleteMs: round(endMax - t0), quiescenceTimedOut: timedOut, requestCount: entries.length, requests: summarize(entries, t0, t0 + perf.readableAt), targetMatches: perf.pathAtReady === (chat.slot === 1 ? `/HOM/chats/${chat.key}` : `/HOM/chats/${chat.key}/${chat.slot}`), longTasks: { toReadableCount: perf.longTasks.filter((t) => t.start < perf.readableAt).length, toReadableTotalMs: round(perf.longTasks.filter((t) => t.start < perf.readableAt).reduce((a, t) => a + t.dur, 0)) } };
}

const tab = (page, slot) => page.locator('nav[aria-label="Chat 分頁"]').getByRole("link", { name: `Chat ${slot}`, exact: true });
const contact = (page, key) => page.locator('nav[aria-label="Workspace navigation"]').locator(`a[href^="/HOM/chats/${key}"]`).first();

/** Click spec builders; `cur` is the currently shown chat. */
function toTab(s, cur, slot) { const target = chatOf("alpha", slot); return { name: `tab:alpha/${slot}`, kind: "same-agent", target, prev: cur, locator: tab(s.page, slot) }; }
function toAgent(s, cur, key) { const target = chatOf(key, s.lastSlot[key]); return { name: `contact:${key}`, kind: "cross-agent", target, prev: cur, locator: contact(s.page, key) }; }

async function runClick(s, spec, bag, ctxInfo, cur) {
  spec.visit = s.visited.has(label(spec.target)) ? "warm" : "first";
  const rec = await measureClick(s, spec);
  rec.ctx = ctxInfo; rec.loadavg = round(os.loadavg()[0], 2);
  bag.push(rec);
  s.lastSlot[spec.target.key] = spec.target.slot;
  return spec.target;
}

// ---------------------------------------------------------------- experiments
async function a1() {
  const rows = [];
  for (const scenario of ["same-agent", "cross-agent"]) {
    for (let rep = 1; rep <= repeats; rep++) {
      const s = await newSession({});
      const info = { exp: "a1", scenario, cond: "control", repeat: rep };
      let cur = chatOf("alpha", 1);
      const load = await initialLoad(s, cur); load.ctx = info; rows.push(load);
      // 1 first visit + `warm` warm visits to the second chat; round trips make the first chat warm too.
      for (let i = 0; i < (warmCount + 1) * 2 - 1 + 1; i++) {
        const toSecond = i % 2 === 0;
        const spec = scenario === "same-agent" ? toTab(s, cur, toSecond ? 2 : 1) : toAgent(s, cur, toSecond ? "beta" : "alpha");
        cur = await runClick(s, spec, rows, info, cur);
      }
      await s.ctx.close();
      console.log(`a1 ${scenario} rep ${rep}/${repeats} done`);
    }
  }
  return rows;
}

const GROUPS = {
  control: {},
  "initial-data": { lookup: delayMs, bootstrap: delayMs },
  "related-runs": { "related-runs": delayMs },
  "questions-handoffs": { interactions: delayMs },
  "detail+list": { detail: delayMs, list: delayMs },
  "completed-history": { history: delayMs },
  // Follow-up split of detail+list (only run on request via --cond; not part of the default A2 set).
  "detail-only": { detail: delayMs },
  "list-only": { list: delayMs },
  "detail-documents-only": { "detail:documents": delayMs },
  "detail-other-only": { "detail:other": delayMs },
  // Not a single-factor group: every category at the latency the issue plan lists as verified (bootstrap 503 ms median,
  // list 1802 ms, full detail ~2800 ms); the rest are ASSUMED round numbers (lookup/related-runs/interactions 150, history 300).
  "prod-like": { lookup: 150, bootstrap: 500, "related-runs": 150, interactions: 150, history: 300, detail: 2800, list: 1800 },
};
async function a2() {
  const rows = [];
  const conds = onlyConds.length ? onlyConds : Object.keys(GROUPS).filter((c) => !c.endsWith("-only"));
  for (let rep = 1; rep <= repeats; rep++) {
    for (const cond of conds) { // interleave conditions across repeats to spread host noise
      const s = await newSession(GROUPS[cond]);
      const info = { exp: "a2", cond, repeat: rep, delays: GROUPS[cond] };
      let cur = chatOf("alpha", 1);
      const load = await initialLoad(s, cur); load.ctx = info; rows.push(load);
      cur = await runClick(s, toTab(s, cur, 2), rows, info, cur);          // same-agent, first
      cur = await runClick(s, toAgent(s, cur, "beta"), rows, info, cur);   // cross-agent, first
      cur = await runClick(s, toAgent(s, cur, "alpha"), rows, info, cur);  // cross-agent, warm (alpha/2 remembered)
      cur = await runClick(s, toTab(s, cur, 1), rows, info, cur);          // same-agent, warm
      await s.ctx.close();
      console.log(`a2 ${cond} rep ${rep}/${repeats} done`);
    }
  }
  return rows;
}

// HOM-1534: the four supplementary reads (pending-questions, decision-receipts, chat-handoffs and the
// comment-run summaries) are delayed ONLY after the first page has settled, so the delay hits the target
// chats' first visit. "control" has no delay. Each endpoint's hit count is reported per click
// (requests[cat].delayedHits) and `readableBeforeMetaDoneMs` is positive when the latest message was
// readable before the earliest delayed endpoint finished.
const META_CATS = ["meta-pending-questions", "meta-decision-receipts", "meta-chat-handoffs", "meta-comment-runs"];
const HOM1534_GROUPS = { control: {}, "slow-four": Object.fromEntries(META_CATS.map((c) => [c, delayMs])) };
async function hom1534() {
  const rows = [];
  const conds = onlyConds.length ? onlyConds : Object.keys(HOM1534_GROUPS);
  for (let rep = 1; rep <= repeats; rep++) {
    for (const cond of conds) {
      const s = await newSession({});
      const info = { exp: "hom1534", cond, repeat: rep, delays: HOM1534_GROUPS[cond] };
      let cur = chatOf("alpha", 1);
      const load = await initialLoad(s, cur); load.ctx = info; rows.push(load);
      mock.state.delays = { ...HOM1534_GROUPS[cond] }; // armed after the home page is stable
      cur = await runClick(s, toTab(s, cur, 2), rows, info, cur);          // same-agent, first
      cur = await runClick(s, toAgent(s, cur, "beta"), rows, info, cur);   // cross-agent, first
      cur = await runClick(s, toAgent(s, cur, "alpha"), rows, info, cur);  // cross-agent, warm (alpha/2 remembered)
      cur = await runClick(s, toTab(s, cur, 1), rows, info, cur);          // same-agent, warm
      await s.ctx.close();
      console.log(`hom1534 ${cond} rep ${rep}/${repeats} done`);
    }
  }
  return rows;
}

// HOM-1534 A3: non-empty late cards (decision receipts + task handoffs) arriving after the saved messages are
// already readable. "pinned": reader at the bottom must stay at the bottom. "scrolled-up": the reader's first
// fully visible message must not move on screen (insertions above or below the viewport are both exercised).
async function hom1534Anchor() {
  const rows = [];
  const target = chatOf("alpha", 2);
  const total = target.comments.length;
  const at = (i) => new Date(target.comments[i].createdAt).getTime();
  const cardAfter = (i) => new Date(at(i) + 60_000).toISOString();
  const receipt = (n, i) => ({ id: `rcpt-${n}`, sourceKind: "issue_thread_interaction", sourceId: `src-${n}`, issueId: target.issue.id, issueIdentifier: target.issue.identifier, issueTitle: "Synthetic chat", agentId: null, agentName: null, projectId: null, projectName: null, title: `Synthetic decision ${n}`, outcome: "accepted", label: `Synthetic receipt ${n}`, resolvedAt: cardAfter(i), resolvedByUserId: "u1", resolvedByAgentId: null, href: `/issues/${target.issue.id}#rcpt-${n}`, target: null });
  const handoff = (n, i) => ({ id: `hand-${n}`, issueId: `task-${n}`, identifier: `HOM-9${n}`, title: `Synthetic task ${n}`, status: "todo", displayStatus: "todo", createdAt: cardAfter(i), sourceRunId: null, suggestionInteractionId: null });
  // two above a scrolled-up reader, one near the bottom
  const cards = { receipts: [receipt(1, total - 14), receipt(3, total - 2)], handoffs: [handoff(2, total - 8)] };
  for (const mode of ["pinned", "scrolled-up"]) {
    for (let rep = 1; rep <= repeats; rep++) {
      const s = await newSession({});
      const info = { exp: "hom1534-anchor", cond: mode, repeat: rep };
      mock.state.cards.set(target.issue.id, cards);
      const cur = chatOf("alpha", 1);
      await initialLoad(s, cur);
      mock.state.delays = Object.fromEntries(META_CATS.map((c) => [c, delayMs]));
      const spec = toTab(s, cur, 2); spec.visit = "first";
      const click = measureClick(s, spec);
      // Position the reader while the delayed reads are still outstanding.
      await s.page.waitForFunction(() => window.__perf && window.__perf.readableAt != null, null, { timeout: 20000, polling: 10 });
      const before = await s.page.evaluate(async (m) => {
        const sc = document.querySelector('[data-testid="task-chat-scroller"]');
        if (m === "scrolled-up") { sc.scrollTop = Math.max(0, sc.scrollTop - 700); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }
        const top = sc.getBoundingClientRect().top;
        const first = [...sc.querySelectorAll('[id^="comment-"]')].find((e) => e.getBoundingClientRect().top >= top);
        return { gap: sc.scrollHeight - sc.scrollTop - sc.clientHeight, scrollTop: sc.scrollTop, anchorId: first?.id ?? null, anchorOffset: first ? first.getBoundingClientRect().top - top : null, cards: document.querySelectorAll('[data-thread-anchor^="decision-receipt:"], [data-thread-anchor^="hand-"]').length };
      }, mode);
      const rec = await click; rec.ctx = info; rows.push(rec);
      await s.page.waitForFunction(() => document.querySelectorAll('[data-thread-anchor^="decision-receipt:"]').length >= 2 && document.querySelectorAll('[data-thread-anchor^="hand-"]').length >= 1, null, { timeout: 20000, polling: 20 });
      await sleep(700); // let scroll compensation and pinned re-pinning settle
      const after = await s.page.evaluate((anchorId) => {
        const sc = document.querySelector('[data-testid="task-chat-scroller"]');
        const top = sc.getBoundingClientRect().top;
        const el = anchorId ? document.getElementById(anchorId) : null;
        const order = [...sc.querySelectorAll('[id^="comment-"], [data-thread-anchor^="decision-receipt:"], [data-thread-anchor^="hand-"]')].map((e) => e.id || e.getAttribute("data-thread-anchor"));
        return { gap: sc.scrollHeight - sc.scrollTop - sc.clientHeight, anchorOffset: el ? el.getBoundingClientRect().top - top : null,
          receipts: [...document.querySelectorAll('[data-thread-anchor^="decision-receipt:"]')].map((e) => e.getAttribute("data-thread-anchor")),
          handoffs: [...document.querySelectorAll('[data-thread-anchor^="hand-"]')].map((e) => e.getAttribute("data-thread-anchor")),
          order };
      }, before.anchorId);
      const ids = target.comments.map((c) => "comment-" + c.id);
      const posOf = (key) => after.order.indexOf(key);
      const placed = [["decision-receipt:rcpt-1", total - 14], ["hand-2", total - 8], ["decision-receipt:rcpt-3", total - 2]].map(([key, i]) => {
        const p = posOf(key), a = posOf(ids[i]), b = ids[i + 1] ? posOf(ids[i + 1]) : Infinity;
        return { key, between: p > a && p < b };
      });
      rows.push({ ...info, name: "late-cards", kind: "anchor", visit: "first", target: label(target), pinnedGapBeforePx: round(before.gap), pinnedGapAfterPx: round(after.gap), anchorOffsetBeforePx: round(before.anchorOffset), anchorOffsetAfterPx: round(after.anchorOffset), anchorShiftPx: before.anchorOffset == null || after.anchorOffset == null ? null : round(after.anchorOffset - before.anchorOffset), cardsBefore: before.cards, receiptsAfter: after.receipts.length, handoffsAfter: after.handoffs.length, duplicateCards: after.receipts.length + after.handoffs.length - new Set([...after.receipts, ...after.handoffs]).size, orderedCorrectly: placed.every((x) => x.between), placed, targetMatches: true, ctx: info });
      await s.ctx.close();
      console.log(`hom1534-anchor ${mode} rep ${rep}/${repeats} done`);
    }
  }
  return rows;
}

// Rapid switching: the next click happens `--rapid-gap-ms` after the previous one became readable, while that
// click's background reads may still be in flight. Only the first rapid click per run has no predecessor.
async function rapid() {
  const rows = [];
  const conds = onlyConds.length ? onlyConds : ["control", "completed-history", "detail+list", "prod-like"];
  const clicks = Number(opt("switches", 10));
  for (let rep = 1; rep <= repeats; rep++) {
    for (const cond of conds) {
      const s = await newSession(GROUPS[cond]);
      const info = { exp: "rapid", cond, repeat: rep, delays: GROUPS[cond] };
      let cur = chatOf("alpha", 1);
      const load = await initialLoad(s, cur); load.ctx = info; rows.push(load);
      // warm the second tab first (quiet), then switch rapidly between the two warm chats.
      cur = await runClick(s, toTab(s, cur, 2), rows, { ...info, phase: "prime" }, cur);
      cur = await runClick(s, toTab(s, cur, 1), rows, { ...info, phase: "prime" }, cur);
      rapidMode = true;
      for (let i = 0; i < clicks; i++) cur = await runClick(s, toTab(s, cur, i % 2 === 0 ? 2 : 1), rows, { ...info, phase: "rapid", i }, cur);
      rapidMode = false;
      await waitQuiet();
      await s.ctx.close();
      console.log(`rapid ${cond} rep ${rep}/${repeats} done`);
    }
  }
  return rows;
}

const eventFor = (type, chat, id) => ({ id, companyId: CO, type: "activity.logged", createdAt: new Date().toISOString(), toastEligible: false,
  payload: { entityType: "issue", entityId: chat.issue.id, action: type, actorType: "user", actorId: "u1", details: { userId: "u1", identifier: chat.issue.identifier, key: "plan" } } });
const A3_CONDS = {
  control: null,
  "mark-read": { action: "issue.read_marked" },
  "document-update": { action: "issue.document_updated" },
};
async function a3() {
  const rows = [];
  const conds = onlyConds.length ? onlyConds : Object.keys(A3_CONDS);
  const switches = Number(opt("switches", 10));
  for (let rep = 1; rep <= repeats; rep++) {
    for (const cond of conds) {
      const s = await newSession({});
      const info = { exp: "a3", cond, repeat: rep };
      let cur = chatOf("alpha", 1);
      const load = await initialLoad(s, cur); load.ctx = info; rows.push(load);
      let evId = 1000 * rep;
      for (let i = 0; i < switches; i++) {
        const spec = toAgent(s, cur, i % 2 === 0 ? "beta" : "alpha");
        const ev = A3_CONDS[cond];
        if (ev) spec.inject = async (sess) => { for (const ws of sess.sockets) { try { ws.send(JSON.stringify(eventFor(ev.action, spec.target, ++evId))); } catch { /* socket closed */ } } };
        spec.injectAfterMs = 100;
        // Rapid back-and-forth: dwell briefly after readable instead of waiting for full quiescence.
        spec.rapid = true;
        cur = await runClick(s, spec, rows, info, cur);
        await sleep(dwellMs);
      }
      await s.ctx.close();
      console.log(`a3 ${cond} rep ${rep}/${repeats} done`);
    }
  }
  return rows;
}

async function smoke() {
  const rows = [];
  const s = await newSession({});
  const info = { exp: "smoke" };
  let cur = chatOf("alpha", 1);
  const load = await initialLoad(s, cur); load.ctx = info; rows.push(load);
  cur = await runClick(s, toTab(s, cur, 2), rows, info, cur);
  cur = await runClick(s, toAgent(s, cur, "beta"), rows, info, cur);
  cur = await runClick(s, toAgent(s, cur, "alpha"), rows, info, cur);
  await s.ctx.close();
  return rows;
}

// ---------------------------------------------------------------- reporting
function groupStats(rows, keyFn, metrics = ["clickToReadableMs", "clickToBackgroundCompleteMs", "requestCount"]) {
  const g = new Map();
  for (const r of rows) { const k = keyFn(r); if (k == null) continue; (g.get(k) ?? g.set(k, []).get(k)).push(r); }
  const out = {};
  for (const [k, rs] of g) { out[k] = { n: rs.length }; for (const m of metrics) out[k][m] = stats(rs.map((r) => r[m])); }
  return out;
}
function csv(rows) {
  const cols = ["exp", "scenario", "cond", "repeat", "name", "kind", "visit", "target", "clickToRouteMs", "clickToFirstVisibleMs", "clickToReadableMs", "clickToBackgroundCompleteMs", "readableBeforeMetaDoneMs", "requestCount", "requestsStartedBeforeReadable", "inflightFromPreviousChatAtClick", "duplicateGetCount", "longToReadableCount", "longToReadableTotalMs", "longToBgTotalMs", "targetMatches", "prevStillVisibleAtReadable", "quiescenceTimedOut"];
  const cats = ["lookup", "bootstrap", "comments", "related-runs", "interactions", "history", "detail", "list", ...META_CATS, "other"];
  const head = [...cols, ...cats.map((c) => `n_${c}`), ...cats.map((c) => `delayed_${c}`)];
  const lines = [head.join(",")];
  for (const r of rows) {
    const v = { ...r.ctx, ...r, longToReadableCount: r.longTasks?.toReadableCount, longToReadableTotalMs: r.longTasks?.toReadableTotalMs, longToBgTotalMs: r.longTasks?.toBackgroundTotalMs };
    lines.push([...cols.map((c) => v[c] ?? ""), ...cats.map((c) => r.requests?.[c]?.count ?? 0), ...cats.map((c) => r.requests?.[c]?.delayedHits ?? 0)].join(","));
  }
  return lines.join("\n") + "\n";
}

const t0 = Date.now();
const rows = await ({ a1, a2, a3, rapid, smoke, hom1534, "hom1534-anchor": hom1534Anchor }[exp])();
const clicks = rows.filter((r) => r.kind !== "load");
const summary = {
  experiment: exp, generatedAt: new Date().toISOString(), uiBundle: path.basename(fs.readdirSync(path.join(dist, "assets")).find((f) => /^index-.*\.js$/.test(f)) ?? ""),
  viewport: `${vw}x${vh}`, quietMs, delayMs, repeats, warmCount, host: { cpus: os.cpus().length, loadavgStart: round(os.loadavg()[0], 2), loadavgEnd: round(os.loadavg()[0], 2) },
  blockedNonLoopbackRequests: blocked.length, unhandledMockRequests: [...new Set(mock.state.unhandled.map(short))],
  mismatchedTargets: clicks.filter((r) => !r.targetMatches).length, quiescenceTimeouts: rows.filter((r) => r.quiescenceTimedOut).length,
  elapsedSec: round((Date.now() - t0) / 1000),
  byScenarioVisit: groupStats(rows, (r) => `${r.ctx.scenario ?? ""}${r.ctx.cond && r.ctx.cond !== "control" ? "|" + r.ctx.cond : ""}|${r.kind}|${r.visit}`),
  byCondKindVisit: groupStats(rows, (r) => `${r.ctx.cond ?? ""}|${r.kind}|${r.visit}`),
  byTargetVisit: groupStats(rows, (r) => (r.kind === "load" ? null : `${r.ctx.scenario ?? ""}|${r.target}|${r.visit}`)),
};
fs.writeFileSync(path.join(outDir, `${exp}-raw.json`), JSON.stringify({ summary, rows }, null, 1));
fs.writeFileSync(path.join(outDir, `${exp}.csv`), csv(rows));
fs.writeFileSync(path.join(outDir, `${exp}-summary.json`), JSON.stringify(summary, null, 1));
console.log(JSON.stringify({ exp, rows: rows.length, mismatched: summary.mismatchedTargets, timeouts: summary.quiescenceTimeouts, blocked: summary.blockedNonLoopbackRequests, unhandled: summary.unhandledMockRequests, elapsedSec: summary.elapsedSec }));
await browser.close(); await mock.close();
