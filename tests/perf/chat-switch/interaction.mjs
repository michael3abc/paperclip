import { chromium } from "@playwright/test";
import { buildFixture, startMock, CO } from "./mock-api.mjs";
import path from "node:path";
// Run against a local Vite build only. See README for the comparison protocol.
const [dist, mode = "live", size = "1000"] = process.argv.slice(2);
const comparison = ["wide", "narrow", "fresh", "other"].includes(mode);
if (!dist || (!comparison && !["live", "idle", "single", "plain", "ws", "return", "panel"].includes(mode)))
  throw Error("Expected dist and a documented mode");
const fixture = buildFixture(mode === "single" ? { recent: 4, history: 0 } : { recent: 24, history: 40 });
const chat = fixture.chats.find((c) => c.key === "alpha" && c.slot === (mode === "other" ? 1 : 2));
for (const c of chat.comments)
  if (mode !== "single" && mode !== "other" && c.authorType === "agent")
    c.body +=
      "\n\n" +
      Array.from({ length: 60 }, (_, i) => "- **檢查項目 " + i + "** 已完成，保留原始紀錄和相關文件。").join(
        "\n",
      );
const para = "這是一段中文選取測試",
  cell = "背景更新保留選取";
chat.comments.at(-1).body =
  para +
  "\n\n|項目|結果|\n|---|---|\n" +
  Array.from({ length: 7 }, (_, i) => "|" + i + "|" + (i === 3 ? cell : "完成") + "|").join("\n") +
  "\n\n[文件](/HOM/issues/HOM-102#document-report)";
if (mode === "panel")
  chat.comments.at(-1).body = chat.comments.at(-1).body.replace("HOM-102", chat.issue.identifier);
if (mode === "plain") chat.comments.at(-1).body = para + "\n\n" + cell;
const content = Array.from(
  { length: +size },
  (_, i) =>
    JSON.stringify({
      seq: i + 1,
      ts: new Date(1700000000000 + i).toISOString(),
      stream: "stdout",
      chunk: "Synthetic verification step " + i + " details. ".repeat(10) + "\n",
    }) + "\n",
).join("");
for (const r of chat.runs)
  Object.assign(r, { adapterType: "ccpocket_bridge", runtimeMode: "legacy", logBytes: content.length });
const mock = await startMock({ dist: path.resolve(dist), fixture });
const browser = await chromium.launch({
  args: ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"],
});
let timer;
try {
  const ctx = await browser.newContext({
    viewport: { width: mode === "narrow" ? 390 : 1440, height: 1050 },
    serviceWorkers: "block",
  });
  const origin = "http://127.0.0.1:" + mock.port;
  let logs = 0;
  await ctx.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    if (
      mode === "panel" &&
      [`/api/issues/${chat.issue.id}/documents`, `/api/issues/${chat.issue.id}/documents/report`].includes(
        u.pathname,
      )
    ) {
      const doc = {
        id: chat.issue.id,
        issueId: chat.issue.id,
        companyId: CO,
        key: "report",
        title: "Report",
        format: "markdown",
        body: "Synthetic panel evidence",
        latestRevisionNumber: 1,
        updatedAt: chat.issue.updatedAt,
      };
      return route.fulfill({ json: u.pathname.endsWith("/documents") ? [doc] : doc });
    }
    if (u.pathname.endsWith("/log")) {
      logs++;
      return route.fulfill({
        json: {
          content: +u.searchParams.get("offset") ? "" : content,
          nextOffset: content.length,
          store: "local_file",
          logRef: "synthetic",
          runId: u.pathname.split("/").at(-2),
        },
      });
    }
    return route.continue();
  });
  const sockets = [];
  await ctx.routeWebSocket(/.*/, (ws) => sockets.push(ws));
  const target = origin + "/HOM/chats/alpha" + (chat.slot === 2 ? "/2" : "");
  async function openTarget() {
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(target);
    await page.getByText(para, { exact: true }).first().waitFor();
    await page.waitForTimeout(2200);
    return page;
  }
  if (mode !== "single" && !comparison) await (await ctx.newPage()).goto(origin + "/HOM/chats/alpha");
  const original = await openTarget();
  const fresh = comparison ? await openTarget() : null;
  const p = mode === "fresh" ? fresh : original;
  if (comparison) await p.bringToFront();
  if (mode === "panel") {
    const close = p.getByRole("button", { name: "Close side panel", exact: true }).first();
    if (await close.isVisible()) await close.click();
    await p.getByText("文件", { exact: true }).first().click();
    await close.waitFor();
    await p.getByText("Synthetic panel evidence", { exact: true }).first().waitFor();
    await close.click();
    await close.waitFor({ state: "hidden" });
    console.log(JSON.stringify({ mode, openedAndClosed: true }));
  } else {
    const cdp = await ctx.newCDPSession(p);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 3 });
    await cdp.send("Profiler.enable");
    await cdp.send("Performance.enable");
    await p.evaluate(() => {
      const m = (window.m = {
        scrolls: 0,
        byEvent: {},
        frame: 0,
        long: [],
        queue: 0,
        paint: 0,
        changes: 0,
        focus: [],
        batches: 0,
      });
      document.addEventListener("scroll", () => m.scrolls++, true);
      let last = performance.now();
      function frame(t) {
        m.frame = Math.max(m.frame, t - last);
        last = t;
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
      new PerformanceObserver((l) =>
        m.long.push(...l.getEntries().map((e) => [e.startTime, e.duration])),
      ).observe({ type: "longtask" });
      new MutationObserver(() => m.batches++).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      document.addEventListener("selectionchange", () => m.changes++);
      document.addEventListener("focusin", (e) => m.focus.push(e.target.tagName));
      for (const k of ["mousedown", "mousemove", "keydown", "input", "wheel"])
        document.addEventListener(
          k,
          (e) => {
            const timing = (m.byEvent[k] ??= { queue: 0, paint: 0 });
            timing.queue = Math.max(timing.queue, performance.now() - e.timeStamp);
            m.queue = Math.max(m.queue, performance.now() - e.timeStamp);
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                timing.paint = Math.max(timing.paint, performance.now() - e.timeStamp);
                m.paint = Math.max(m.paint, timing.paint);
              }),
            );
          },
          { capture: true, passive: true },
        );
    });
    const start = await p.evaluate(() => performance.now());
    await cdp.send("Profiler.start");
    await p.evaluate(() => {
      m.frame = 0;
      m.long = [];
    });
    let id = 0;
    let ticks = 0;
    const tick = () => {
      if (comparison && ++ticks === 30) clearInterval(timer);
      for (const ws of sockets)
        ws.send(
          JSON.stringify({
            id: ++id,
            companyId: CO,
            type: "activity.logged",
            createdAt: new Date().toISOString(),
            payload: {
              entityType: "issue",
              entityId: chat.issue.id,
              action: "issue.document_updated",
              actorType: "user",
              actorId: "u1",
              details: { key: "report" },
            },
          }),
        );
    };
    const firstRequest = mock.state.log.length;
    mock.state.delays = new Proxy({}, { get: () => 600 });
    timer = comparison || ["live", "plain", "ws"].includes(mode) ? setInterval(tick, 150) : null;

    const selections = [];
    for (const s of [cell, para]) {
      const loc = p.getByText(s, { exact: true }).first();
      await loc.scrollIntoViewIfNeeded();
      const { x, y, width } = await loc.evaluate((el) => {
        const r = new Range();
        r.selectNodeContents(el);
        const b = r.getBoundingClientRect();
        return { x: b.x, y: b.y + b.height / 2, width: b.width };
      });
      await p.mouse.move(x + 1, y);
      await p.mouse.down();
      await p.mouse.move(x + width - 1, y, { steps: 8 });
      await p.mouse.up();
      const before = await p.evaluate(() => {
        window.a = getSelection().anchorNode;
        return String(getSelection());
      });
      if (s === cell && !["idle", "ws"].includes(mode))
        await p.evaluate(async () => {
          for (const v of ["hidden", "visible"]) {
            Object.defineProperty(document, "visibilityState", { configurable: true, value: v });
            document.dispatchEvent(new Event("visibilitychange"));
            await new Promise((r) => setTimeout(r, 600));
          }
        });
      await p.waitForTimeout(750);
      selections.push(
        await p.evaluate(
          ({ s, before }) => ({
            correct: s === before && String(getSelection()) === s,
            length: String(getSelection()).length,
            same: a?.isConnected && a === getSelection().anchorNode,
            active: document.activeElement.tagName,
          }),
          { s, before },
        ),
      );
    }
    const input = p.locator("[contenteditable=true]:visible,textarea:visible").last();
    await input.click();
    await p.evaluate(() => {
      window.m.inputLengths = [];
      document.addEventListener(
        "input",
        (e) => m.inputLengths.push((e.target.value ?? e.target.textContent).length),
        true,
      );
    });
    await p.mouse.move(mode === "narrow" ? 195 : 700, 500);
    for (const ch of "abcdefghijklmno") {
      await p.keyboard.type(ch);
      await p.mouse.wheel(0, -80);
      await p.waitForTimeout(45);
    }
    clearInterval(timer);
    await p.waitForTimeout(500);
    const typed = await input.evaluateAll((els) => els.at(-1)?.value ?? els.at(-1)?.textContent ?? "");
    const { profile } = await cdp.send("Profiler.stop");
    const metrics = await cdp.send("Performance.getMetrics");
    const m = await p.evaluate(() => window.m);
    const [t, d] = m.long.sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
    let at = start;
    const stacks = new Map();
    const counts = Object.create(null),
      nodes = new Map(profile.nodes.map((n) => [n.id, n]));
    for (const n of profile.nodes) for (const child of n.children ?? []) nodes.get(child).parent = n;
    for (const [i, key] of profile.samples.entries()) {
      at += profile.timeDeltas[i] / 1000;
      if (at < t || at > t + d) continue;
      const seen = new Set();
      const stack = [];
      for (let n = nodes.get(key); n; n = n.parent) {
        const f = n.callFrame.functionName;
        if (f && !seen.has(f)) {
          stack.push(f);
          seen.add(f);
          counts[f] = (counts[f] ?? 0) + 1;
        }
      }
      const signature = stack.reverse().join(" > ");
      stacks.set(signature, (stacks.get(signature) ?? 0) + 1);
    }
    console.log(
      JSON.stringify({
        chromium: browser.version(),
        viewport: p.viewportSize(),
        ticks,
        stacks: [...stacks].sort((a, b) => b[1] - a[1]).slice(0, 3),
        metrics: metrics.metrics.filter((x) =>
          ["JSHeapUsedSize", "TaskDuration", "LayoutDuration"].includes(x.name),
        ),
        requests: mock.state.log.length - firstRequest,
        blocking: m.long.reduce((sum, [, ms]) => sum + ms - 50, 0),
        dist,
        mode,
        size,
        logs,
        id,
        selections,
        typed: typed === "abcdefghijklmno",
        ...m,
        long: m.long.slice(0, 5),
        hot: Object.entries(counts)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 22),
      }),
    );
    if (
      !selections.every((s) => s.correct && s.same) ||
      typed !== "abcdefghijklmno" ||
      (mode !== "single" && !m.scrolls) ||
      (timer && !id) ||
      (comparison && ticks !== 30)
    )
      process.exitCode = 1;
  }
} finally {
  clearInterval(timer);
  await browser.close();
  await mock.close();
}
