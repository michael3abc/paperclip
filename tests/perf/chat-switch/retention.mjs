import assert from "node:assert/strict";

export function retention(ctx, mode, companyId) {
  assert.ok(["mixed", "switch", "update"].includes(mode));
  const pending = new Set();
  const errors = [];
  let cancelled = 0, requests = 0, avatars = 0, documents = 0, events = 0;
  ctx.on("request", r => { requests++; pending.add(r); });
  ctx.on("requestfinished", r => pending.delete(r));
  ctx.on("requestfailed", r => {
    pending.delete(r);
    if (r.failure().errorText === "net::ERR_ABORTED") { cancelled++; return; }
    errors.push([new URL(r.url()).pathname, r.failure().errorText]);
  });
  ctx.on("response", r => {
    if (r.status() >= 400) errors.push([new URL(r.url()).pathname, r.status()]);
  });

  function respond(route, u) {
    if (u.pathname.startsWith("/api/agent-avatars/")) {
      avatars++;
      return route.fulfill({path: "ui/dist/favicon-32x32.png"});
    }
    const match = u.pathname.match(/^\/api\/issues\/([^/]+)\/documents(?:\/(report|todo|plan))?$/);
    if (match) {
      documents++;
      const [, issueId, key] = match;
      const docs = ["report", "todo", "plan"].map((name, i) => ({
        id: String(i + 1) + issueId.slice(1), issueId, companyId, key: name,
        title: name, format: "markdown", body: "Synthetic " + name + (i ? "" : events),
        latestRevisionNumber: i ? 1 : events + 1,
        updatedAt: new Date(1700000000000 + (i ? 0 : events)).toISOString(),
      }));
      return route.fulfill({json: key ? docs.find(d => d.key === key) : docs});
    }
  }

  async function run(p, switchTo, tick) {
    const times = [];
    let initialNodes;
    async function drain() {
      const deadline = Date.now() + 5000;
      while (pending.size && Date.now() < deadline) await p.waitForTimeout(25);
      assert.equal(pending.size, 0, "requests did not drain");
    }
    async function sample(seconds, delay = seconds) {
      await p.waitForTimeout(seconds ? seconds * 1000 : 1100);
      await p.waitForLoadState("networkidle");
      await drain();
      await p.cdp.send("Runtime.discardConsoleEntries");
      await p.cdp.send("HeapProfiler.collectGarbage");
      const dom = await p.evaluate(() => ({
        elements: document.querySelectorAll("*").length,
        chars: document.body.innerText.length,
        loaded: [...document.images].filter(i => i.naturalWidth).length,
      }));
      const {usedSize} = await p.cdp.send("Runtime.getHeapUsage");
      const counts = await p.cdp.send("Memory.getDOMCounters");
      initialNodes ??= counts.nodes;
      await drain();
      console.log(JSON.stringify({mode, rounds: times.length / 2, events, requests,
        avatars, documentReads: documents, cancelled, errors: errors.length, examples: errors.slice(0,3),
        pending: pending.size, ...dom, ...counts,
        usedSize, delay, times}));
      if (delay === 60) assert.ok(counts.nodes - initialNodes < 1000, "retained at least 1,000 extra nodes");
    }
    await sample(0);
    function send() {
      if (mode !== "switch") events = tick();
    }
    const rounds = process.argv.includes("--long") ? 30 : 10;
    for (let i = 0; i < rounds; i++) {
      for (const slot of [1,2]) {
        const start = Date.now();
        const done = mode === "update" ? p.waitForTimeout(slot === 1 ? 550 : 1150) : switchTo(p,slot);
        send();
        await done;
        times.push(Date.now() - start);
        send();
        await p.waitForTimeout(95);
      }
    }
    await sample(0);
    await sample(10);
    await sample(50, 60);
    assert.equal(events, mode === "switch" ? 0 : rounds * 4);
    assert.ok(avatars && documents);
    assert.deepEqual(errors, []);
  }
  return {respond,run};
}
