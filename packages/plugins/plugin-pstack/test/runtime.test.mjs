import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import manifest from "../dist/manifest.js";
import { pluginManifestV1Schema } from "../../../shared/dist/validators/plugin.js";
import { store } from "../src/control.mjs";
import { baseline } from "../src/gitlab.mjs";

test(
  "native worker initializes, rejects a spoofed action and shuts down via SDK RPC",
  { timeout: 10000 },
  async (t) => {
    assert.equal(pluginManifestV1Schema.parse(manifest).id, "paperclip.pstack");
    const home = mkdtempSync(join(tmpdir(), "pstack-sdk-"));
    const worker = spawn(process.execPath, ["dist/worker.js"], {
      env: { HOME: home, PATH: "/usr/bin:/bin" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    t.after(() => worker.kill());
    const lines = createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
    async function request(id, method, params) {
      worker.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      for (;;) {
        const { done, value } = await lines.next();
        assert.ok(!done);
        const received = JSON.parse(value);
        if (received.id === id) return received;
      }
    }
    const init = await request(1, "initialize", {
      manifest,
      config: {},
      instanceInfo: { instanceId: "fixture", hostVersion: "1.0.0" },
      apiVersion: 1,
    });
    assert.equal(init.result?.ok, true, JSON.stringify(init.error));
    const action = await request(2, "performAction", {
      key: "delivery",
      companyId: "co",
      params: { companyId: "co", action: "start", userId: "owner" },
      actorContext: { type: "agent", companyId: "co", userId: null, agentId: "fake" },
    });
    assert.ok(action.error);
    const exited = once(worker, "exit");
    const stopped = await request(3, "shutdown", {});
    assert.ok(!stopped.error);
    assert.equal((await exited)[0], 0);
  },
);

test("a clean handoff restores the last checkpoint once", () => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-db-"));
  const job = { key: "one", issue: "issue", mr: 12, stage: "wait-ci", pipeline: 7 };
  const a = store(dir);
  a.add("scope", job);
  a.release(job);
  a.close();
  const b = store(dir);
  assert.deepEqual(b.recover(), [job]);
  assert.deepEqual(b.recover(), []);
  b.close();
});
test("baseline measures 20 merge requests and marks missing revert evidence unknown", async () => {
  const result = await baseline(
    async (path) => {
      if (path.startsWith("/merge_requests?")) return Array.from({ length: 20 }, (_, i) => ({ iid: i + 1 }));
      if (path.startsWith("/merge_requests/"))
        return [
          { id: 4, status: "success" },
          { id: 2, status: "failed" },
        ];
      return { queued_duration: 10 };
    },
    { branch: "main" },
  );
  assert.equal(result.rows.length, 20);
  assert.equal(result.attempts, 2);
  assert.equal(result.firstPass, 0);
  assert.equal(result.waitSeconds, 20);
  assert.equal(result.revertRate, null);
});
