import { retention } from "./retention.mjs";
import { chromium } from "@playwright/test";
import { buildFixture, startMock, CO } from "./mock-api.mjs";
import path from "node:path";
// Run against a local Vite build only. See README for the comparison protocol.
import { readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
const mode = process.argv.find(arg => arg.startsWith("--retention="))?.split("=")[1];
const probe = readFileSync(new URL("./probe.js", import.meta.url), "utf8");
const quiet = process.argv.includes("--quiet");
const switching = process.argv.includes("--between");
if (quiet && switching) throw Error("Choose either --quiet or --between");
const heap = process.argv.find((arg) => arg.startsWith("--heap="))?.slice(7);
const dist = "ui/dist",
  size = 1000;
const fixture = buildFixture({ recent: 24, history: 60 });
const [short, chat] = [1, 2].map((slot) =>
  fixture.chats.find((c) => c.key === "alpha" && c.slot === slot),
);
short.comments.at(-1).body = "對照中文選取測試";
for (const c of chat.comments)
  if (c.authorType === "agent")
    c.body +=
      "\n\n" +
      Array.from(
        { length: 60 },
        (_, i) => "- **檢查項目 " + i + "** 已完成，保留原始紀錄和相關文件。",
      ).join("\n");
const para = "這是一段中文選取測試",
  cell = "背景更新保留選取";
chat.comments.at(-1).body =
  para +
  "\n\n|項目|結果|\n|---|---|\n" +
  Array.from(
    { length: 7 },
    (_, i) => "|" + i + "|" + (i === 3 ? cell : "完成") + "|",
  ).join("\n") +
  "\n\n[文件](/HOM/issues/HOM-102#document-report)";
const content = Array.from(
  { length: +size },
  (_, i) =>
    JSON.stringify({
      seq: i + 1,
      ts: new Date(1700000000000 + i).toISOString(),
      stream: "stdout",
      chunk:
        "Synthetic verification step " + i + " details. ".repeat(10) + "\n",
    }) + "\n",
).join("");
for (const r of chat.runs)
  Object.assign(r, {
    adapterType: "ccpocket_bridge",
    runtimeMode: "legacy",
    logBytes: content.length,
  });
const mock = await startMock({ dist: path.resolve(dist), fixture });
const browser = await chromium.launch({
  args: [
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
  ],
});
let timer;
try {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1050 },
    serviceWorkers: "block",
  });
  const origin = "http://127.0.0.1:" + mock.port;
  let logs = 0;
  const experiment = mode && retention(ctx, mode, CO);
  await ctx.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    const response = experiment?.respond(route, u);
    if (response) return response;
    if (u.pathname.endsWith("/comments") && u.searchParams.has("after")) {
      const rows = chat.comments;
      const end = rows.findIndex((c) => c.id === u.searchParams.get("after"));
      if (end < 1) throw Error("unexpected history cursor");
      const batch = rows.slice(Math.max(0, end - 50), end).reverse();
      console.error("batch", end, batch.length);
      return route.fulfill({ json: batch });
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

  const sockets = new Set();
  await ctx.routeWebSocket(/.*/, (ws) => {
    sockets.add(ws);
    ws.onClose(() => sockets.delete(ws));
  });
  let id = 0;
  const tick = () => {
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

  const label = (p, t) => p.getByText(t, { exact: true }).first();
  const sc = (p) => p.getByTestId("task-chat-scroller").last();
  async function open() {
    const p = await ctx.newPage();
    p.setDefaultTimeout(12000);
    if (!experiment) await p.addInitScript("window.measure=" + probe);
    await p.goto(origin + "/HOM/chats/alpha/2");
    await label(p, para).waitFor();
    const c = await ctx.newCDPSession(p);
    await c.send("Performance.enable");
    p.cdp = c;
    await p.waitForTimeout(1000);
    return p;
  }
  async function switchTo(p, slot) {
    await p
      .locator('nav[aria-label="Chat 分頁"]')
      .getByRole("link", { name: "Chat " + slot, exact: true })
      .click();
    await p.waitForURL(origin + "/HOM/chats/alpha" + (slot === 2 ? "/2" : ""));
    await label(p, slot === 2 ? para : short.comments.at(-1).body).waitFor();
  }
  async function history(p) {
    for (const index of [10, 2]) {
      const marker = label(p, chat.comments[index].body);
      await sc(p).hover();
      await p.waitForTimeout(500);
      for (let k = 0; k < 6; k++) {
        await p.mouse.wheel(0, -100000);
        await p.waitForTimeout(450);
        if (await marker.isVisible()) break;
      }
      console.error(
        await sc(p).evaluate((el) => [
          el.scrollTop,
          el.scrollHeight,
          el.innerText.match(/request [0-9]+/g)?.slice(0, 4),
        ]),
      );
      await marker.waitFor();
      console.error("history", index);
    }
    await sc(p).evaluate((el) => (el.scrollTop = el.scrollHeight));
    await label(p, para).waitFor();
  }
  async function sample(p, n, role, live) {
    await p.bringToFront();
    await p.waitForTimeout(400);
    const start = id,
      requests = mock.state.log.length;
    const t = await p.evaluate(() => performance.now());
    const selections = [];
    for (const s of role === "short"
      ? [short.comments.at(-1).body]
      : [cell, para]) {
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

      await p.waitForTimeout(350);
      selections.push(
        await p.evaluate(
          ({ s, before }) => ({
            expected: s.length,
            length: String(getSelection()).length,
            ok: s === before && String(getSelection()) === s,
            same: a === getSelection().anchorNode,
          }),
          { s, before },
        ),
      );
      await p.evaluate(() => delete window.a);
    }
    const input = p
      .locator("[contenteditable=true]:visible,textarea:visible")
      .last();
    await input.click();
    await p.keyboard.type("abcdefghijklmno", { delay: 30 });
    await sc(p).hover();
    await p.waitForTimeout(500);
    await p.mouse.wheel(0, -460);
    await p.waitForTimeout(350);
    const typed = await input.evaluate((el) => ({
      focus: el === document.activeElement,
      length: (el.value ?? el.textContent).length,
      correct: (el.value ?? el.textContent) === "abcdefghijklmno",
    }));
    const data = await p.evaluate((t) => {
      const { events, long, timing, scroll, hidden } = measure.stats;
      return {
        events: events.filter((e) => e[1] >= t),
        long: long.filter((e) => e[0] >= t),
        timing: timing.filter((e) => e[1] >= t),
        scroll,
        hidden,
        visible: !document.hidden,
        dom: document.getElementsByTagName("*").length,
        chars: document.querySelector('[data-testid="task-chat-scroller"]')
          .textContent.length,
      };
    }, t);
    await p.keyboard.press("Control+a");
    await p.keyboard.press("Backspace");
    await sc(p).evaluate((el) => (el.scrollTop = el.scrollHeight));
    await p.cdp.send("HeapProfiler.collectGarbage");
    const counts = await p.cdp.send("Memory.getDOMCounters");
    const metrics = Object.fromEntries(
      (await p.cdp.send("Performance.getMetrics")).metrics
        .filter((m) =>
          ["JSHeapUsedSize", "TaskDuration", "ScriptDuration"].includes(m.name),
        )
        .map((m) => [m.name, m.value]),
    );
    console.log(
      JSON.stringify({
        n,
        role,
        live,
        start,
        end: id,
        requests: mock.state.log.length - requests,
        logs,
        load: loadavg()[0],
        typed,
        selections,
        ...data,
        ...counts,
        ...metrics,
      }),
    );
  }
  const p = await open();
  if (experiment && process.argv.includes("--interact")) {
    await history(p);
    const loaded = await p.evaluate(() => Array.from(
      document.querySelectorAll('[data-testid="task-chat-agent-avatar"] img'),
    ).filter(img => img.naturalWidth && img.srcset.includes("2x")).length);
    if (!loaded) throw Error("No loaded responsive Chat avatar");
    console.error("loaded responsive avatars", loaded);
    await p.evaluate("window.measure=" + probe);
    timer = setInterval(tick, 150);
    await sample(p, 0, "original", true);
  } else if (experiment) {
    await experiment.run(p, switchTo, () => { tick(); return id; });
  } else {
    let fresh = await open();
    if (!quiet) timer = setInterval(tick, 150);
    for (let n = 0; n <= (quiet || switching ? 10 : 50); n++) {
      if (n) {
        await switchTo(p, 1);
        await switchTo(p, 2);
      }
      if (![0, 10, 50].includes(n)) continue;
      if (n) {
        await fresh.close();
        fresh = await open();
      }
      for (const page of [p, fresh]) {
        await page.bringToFront();
        await history(page);
        if (!quiet && !switching)
          await sample(page, n, page === p ? "original" : "fresh", true);
        clearInterval(timer);
        await sample(page, n, page === p ? "original" : "fresh", false);
        if (!quiet) timer = setInterval(tick, 150);
      }
      await p.bringToFront();
      await switchTo(p, 1);
      if (switching) clearInterval(timer);
      await sample(p, n, "short", !quiet && !switching);
      if (switching) timer = setInterval(tick, 150);
      await switchTo(p, 2);
      console.error(
        "checkpoint",
        n,
        await p.evaluate(() =>
          Math.max(0, ...measure.stats.long.map((e) => e[1])),
        ),
      );
    }
  }
  if (heap) {
    const chunks = [];
    p.cdp.on("HeapProfiler.addHeapSnapshotChunk", (e) => chunks.push(e.chunk));
    await p.cdp.send("HeapProfiler.takeHeapSnapshot", {
      reportProgress: false,
    });
    writeFileSync(heap, chunks.join(""), { flag: "wx", mode: 0o600 });
  }
} finally {
  clearInterval(timer);
  await browser.close();
  await mock.close();
}
