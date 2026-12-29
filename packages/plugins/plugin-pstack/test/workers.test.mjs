import test from "node:test";
import assert from "node:assert/strict";
import { controller } from "../src/control.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("snapshot tab requires project owner, pins revision and never starts native delivery", async () => {
  const root = mkdtempSync(join(tmpdir(), "pstack-config-"));
  const ctx = {
    projects: { get: async () => ({ id: "p", companyId: "co" }) },
    issues: {
      get: async () => ({ id: "ticket", projectId: "p", companyId: "co" }),
      documents: { get: async () => ({ latestRevisionId: "r1", latestRevisionNumber: 1 }) },
    },
  };
  const target = {
    owners: ["owner"],
    workerCommand: [
      process.execPath,
      "-e",
      'let b="";process.stdin.on("data",x=>b+=x).on("end",()=>console.log(JSON.stringify({workers:JSON.parse(b),menu:[]})))',
    ],
  };
  const c = controller(ctx, root, () => ({ "co/p": target }));
  const caller = { companyId: "co", actor: { type: "user", companyId: "co", userId: "owner" } };
  const params = { companyId: "co", projectId: "p", action: "read" };
  try {
    const value = await c.action(params, caller);
    assert.equal(value.snapshot, true);
    assert.equal(value.selection.workers.scope, "co/p");
    assert.equal(value.config.enabled, false);
    await assert.rejects(
      c.action(params, { ...caller, actor: { ...caller.actor, userId: "other" } }),
      /authorization/,
    );
    await assert.rejects(c.action({ ...params, action: "start", issueId: "ticket" }, caller), /Snapshot/);
    const change = { ...params, action: "save", issueId: "ticket", version: "old", workers: { slot: "one" } };
    await assert.rejects(c.action({ ...change, revision: "r0" }, caller), /規格/);
    const saved = await c.action({ ...change, revision: "r1" }, caller);
    assert.deepEqual(saved.selection.workers, {
      action: "save",
      scope: "co/p",
      revision: "r1",
      workers: { slot: "one" },
      version: "old",
    });
  } finally {
    await c.shutdown();
  }
});
