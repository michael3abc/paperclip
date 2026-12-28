import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execute, makeJob, summary } from "../src/pipeline.mjs";
import { controller, store } from "../src/control.mjs";
import { choose, grade, normalize } from "../src/develop.mjs";
import { inspect, merge, deployment, cancelOwnMerge } from "../src/gitlab.mjs";
import { workspace } from "../src/workspace.mjs";

const root = () => mkdtempSync(join(tmpdir(), "pstack-test-"));
const config = { enabled: true, autoMerge: true };
function binding(remote) {
  const runtime = fileURLToPath(new URL("./", import.meta.url));
  const check = { unit: ["/usr/bin/test", "-e", "server/a"] };
  return {
    owners: ["owner"],
    remote,
    gitlab: "https://gitlab.invalid",
    repository: "local/sample",
    branch: "main",
    environment: "TP",
    scope: ["server/", "client/"],
    allowMerge: true,
    requiredJobs: ["related"],
    authorChecks: { gpt: check, gemini: check },
    preflight: { ...check, lint: ["/usr/bin/grep", "-q", "hello", "server/a"] },
    agents: Object.fromEntries(
      ["claude", "gpt", "gemini"].map((r) => [
        r,
        { runtime, argv: ["/usr/bin/node", "/runtime/agent.mjs", r], models: [r] },
      ]),
    ),
  };
}
const input = {
  company: "co",
  projectId: "pr",
  issue: "issue",
  title: "Test",
  user: "owner",
  revision: "r1",
  number: 1,
  spec: "arena",
};
const signal = new AbortController().signal;
function fixture(mode, failOnce = false) {
  const dir = root(),
    remote = join(dir, "repo");
  mkdirSync(remote);
  const git = (...args) => execFileSync("git", args, { cwd: remote, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  for (const path of ["server/a", "client/b"]) {
    mkdirSync(join(remote, path.split("/")[0]));
    writeFileSync(join(remote, path), "initial");
  }
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  const target = binding(remote);
  const job = makeJob({ ...input, spec: mode }, config, target);
  const base = git("rev-parse", "main");
  let opened = 0,
    merged = 0,
    tp = 0,
    waits = 0;
  const receipt = () => ({ opened, merged, tp, waits });
  const api = async (path, method = "GET", data) => {
    const sha = job.sha;
    const head = { id: 20 + job.attempts, sha, project_id: 1 };
    const mr = {
      iid: 3,
      source_project_id: 1,
      target_project_id: 1,
      source_branch: job.branch,
      target_branch: "main",
      sha,
      state: merged ? "merged" : "opened",
      merge_commit_sha: merged ? sha : null,
      head_pipeline: head,
      has_conflicts: false,
      blocking_discussions_resolved: true,
      draft: false,
      detailed_merge_status: "mergeable",
    };
    if (path === "") return { id: 1, path_with_namespace: target.repository, ssh_url_to_repo: remote };
    if (path.startsWith("/merge_requests?")) return [];
    if (path === "/merge_requests" && method === "POST") {
      opened++;
      assert.equal(data.source_branch, job.branch);
      return mr;
    }
    if (path === "/merge_requests/3") return mr;
    if (path.startsWith("/repository/branches/")) return { commit: { id: base } };
    if (path === "/merge_requests/3/approvals") return { approvals_left: 0 };
    if (path === "/merge_requests/3/approval_state")
      return { rules: [{ approvals_required: 1, approved: true }] };
    if (path.includes("/discussions?")) return [];
    if (path.startsWith("/pipelines/")) {
      const status = failOnce && job.attempts === 1 ? "failed" : "success";
      if (path.includes("/jobs?")) return [{ id: 5, name: "related", status }];
      return { ...head, status, duration: 10, source: "merge_request_event" };
    }
    if (path === "/jobs/5/trace") return "secret should never be sent";
    if (path === "/merge_requests/3/merge") {
      assert.equal(method, "PUT");
      assert.deepEqual(data, { sha, auto_merge: true });
      assert.equal(git("rev-parse", job.branch), job.preflight);
      merged++;
      return mr;
    }
    if (path.startsWith("/deployments?")) {
      tp++;
      return [{ id: 42, sha: tp === 1 ? base : sha, environment: { name: "TP" }, status: "success" }];
    }
    throw new Error(path);
  };
  const run = {
    dir: join(dir, "work"),
    job,
    target,
    signal,
    guard: async () => {},
    save: () => {},
    api,
    wait: async () => {
      assert.ok(++waits < 10);
    },
  };
  return { run, receipt, git };
}

for (const mode of ["swarm", "arena"])
  test(mode + " uses real isolated git + preflight, one MR, SHA-bound merge and separate TP", async () => {
    const { run, receipt, git } = fixture(mode, mode === "arena");
    await execute(run);
    const { job } = run;
    assert.equal(job.stage, "delivered");
    assert.equal(job.merged, job.tp.commit);
    assert.deepEqual(receipt(), { opened: 1, merged: 1, tp: 2, waits: 2 });
    const a = job.steps["delivery-0-gpt"],
      b = job.steps["delivery-0-gemini"];
    assert.ok(a.started < b.done && b.started < a.done);
    assert.equal(job.attempts, mode === "arena" ? 2 : 1);
    if (mode === "arena") {
      assert.equal(job.reviews["delivery-0"].selected, "gemini");
      assert.equal(git("show", job.branch + ":server/a"), "hello corrected");
    } else assert.equal(git("show", job.branch + ":client/b"), "hello efficient");
    await execute(run);
    assert.equal(receipt().opened, 1);
    assert.equal(receipt().merged, 1);
    assert.equal(summary(job).ciSeconds, 10 * job.attempts);
  });

test("mandatory evidence beats score, ties prefer smaller changes, scopes cannot overlap", () => {
  assert.equal(grade([100, 0, 0, 0, 0]), 40);
  const a = { mandatory: true, accepted: true, score: 80, size: 30, dependencies: 1, label: "A" };
  assert.equal(choose([a, { ...a, mandatory: false, score: 100 }]), a);
  assert.equal(choose([a, { ...a, label: "B", size: 20 }]).label, "B");
  assert.throws(() =>
    normalize({ mode: "swarm", contract: "x", gpt: ["server/"], gemini: ["server/a"] }, ["server/"]),
  );
});
test("stale head, stale acceptance and unresolved approvals cannot be merged", async () => {
  const { run, receipt } = fixture("arena");
  const { job, api, target } = run;
  Object.assign(job, {
    project: 1,
    mr: 3,
    sha: "a".repeat(40),
    base: await api("/repository/branches/main").then((r) => r.commit.id),
    pipeline: 20,
    pipelineSha: "a".repeat(40),
  });
  const override =
    (patch) =>
    async (...args) =>
      args[0] === "/merge_requests/3" ? { ...(await api(...args)), ...patch } : api(...args);
  await assert.rejects(inspect(override({ sha: "b" }), target, job), /identity/);
  assert.equal(
    (await inspect(override({ blocking_discussions_resolved: false }), target, job)).state,
    "waiting",
  );
  const denied = async (...args) => (args[0].endsWith("/approvals") ? { approvals_left: 1 } : api(...args));
  assert.equal((await inspect(denied, target, job)).state, "waiting");
  await assert.rejects(
    merge(
      api,
      target,
      job,
      () => false,
      async () => {},
    ),
    /evidence/,
  );
  assert.equal(receipt().merged, 0);
  assert.equal(await deployment(async () => [], target, job.sha), null);
});
test("project lock survives independent database handles and duplicate start", () => {
  const dir = root(),
    db = store(dir),
    peer = store(dir),
    job = makeJob(input, config, binding("x"));
  try {
    assert.equal(db.add("scope", job), null);
    assert.equal(peer.add("scope", job).key, job.key);
    assert.throws(() => peer.add("scope", { ...job, key: "other" }));
    assert.deepEqual(peer.recover(), []);
    db.save(job, false);
    assert.equal(peer.add("scope", { ...job, key: "other" }), null);
  } finally {
    peer.close();
    db.close();
  }
});
test("actor is authenticated, stop aborts active execution and duplicate authorization does not restart", async () => {
  let count = 0;
  const ctx = {
    issues: {
      get: async () => ({ id: "issue", companyId: "co", projectId: "pr", status: "todo" }),
      documents: { get: async () => ({ latestRevisionId: "r1", body: "test", latestRevisionNumber: 1 }) },
    },
    projects: { get: async () => ({ companyId: "co", id: "pr" }) },
  };
  const service = controller(
    ctx,
    root(),
    () => ({ "co/pr": binding("fixture") }),
    async ({ signal }) => {
      count++;
      await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("abort"))));
    },
  );
  const actor = { companyId: "co", actor: { type: "user", userId: "owner", companyId: "co" } };
  let policyHash;
  const call = (action, extra = {}) =>
    service.action(
      { policyHash, companyId: "co", issueId: "issue", revision: "r1", number: 1, action, ...extra },
      actor,
    );
  try {
    await assert.rejects(service.action({ companyId: "co" }, { ...actor, actor: { type: "agent" } }));
    await call("save", { issueId: null, projectId: "pr", config });
    await assert.rejects(call("start", { policyHash: "other" }), /Policy changed/);
    policyHash = (await call("read")).policyHash;
    await assert.rejects(call("start", { revision: "old" }));
    await call("start");
    await call("start");
    await new Promise((ok) => setImmediate(ok));
    assert.equal((await call("stop")).job.stage, "stopped");
    await call("start");
    assert.equal(count, 1);
  } finally {
    await service.shutdown();
  }
});
test("out-of-scope paths fail before publication", async () => {
  const { run } = fixture("arena");
  const ws = workspace(run.dir, run.target, signal);
  const base = await ws.init();
  await assert.rejects(
    ws.develop(base, ["server/"], async (work) => writeFileSync(join(work, "client/b"), "oops")),
    /scope/,
  );
});

test("hybrid competes first, then accepts a fresh integrated commit", async () => {
  const { run, receipt } = fixture("hybrid");
  await execute(run);
  assert.equal(run.job.reviews["core-0"].results.length, 2);
  assert.equal(run.job.reviews["delivery-0"].results.length, 1);
  assert.ok(run.job.reviews["core-0"].results.every((r) => r.sha !== run.job.accepted));
  assert.equal(receipt().opened, 1);
});

test("recover an acknowledged MR from the server after losing the response, with no second write", async () => {
  const { run, receipt } = fixture("swarm");
  const original = run.api;
  let created;
  run.api = async (...args) => {
    if (args[1] === "POST" && args[0] === "/merge_requests") {
      created = await original(...args);
      throw new Error("lost reply");
    }
    if (created && args[0].startsWith("/merge_requests?scope=")) return [created];
    return original(...args);
  };
  await assert.rejects(execute(run), /lost reply/);
  const recovered = structuredClone(run.job);
  await execute({
    ...run,
    job: recovered,
    api: async (...args) => {
      if (args[0].startsWith("/merge_requests?scope=")) return [created];
      Object.assign(run.job, recovered);
      return original(...args);
    },
  });
  assert.equal(recovered.stage, "delivered");
  assert.equal(receipt().opened, 1);
  assert.equal(receipt().merged, 1);
});

test("a changed spec between preflight and merge revokes the action", async () => {
  const { run, receipt } = fixture("swarm");
  run.guard = async () => {
    if (run.job.mergeIntent) throw new Error("revised spec");
  };
  await assert.rejects(execute(run), /revised spec/);
  assert.equal(receipt().merged, 0);
});

test("only cancel our acknowledged queue entry at the approved SHA", async () => {
  const job = {
    mergeIntent: "accepted",
    sha: "accepted",
    mr: 3,
    branch: "topic",
    project: 1,
    mergeAcknowledged: true,
  };
  const target = { mergeUser: 99, branch: "main" };
  let queued = true;
  const api = async (path, method) => {
    if (method === "POST") {
      assert.ok(path.endsWith("/cancel_auto_merge"));
      queued = false;
      return {};
    }
    return {
      source_project_id: 1,
      target_project_id: 1,
      source_branch: "topic",
      target_branch: "main",
      sha: "accepted",
      merge_when_pipeline_succeeds: queued,
      merge_user: { id: 99 },
      state: "opened",
    };
  };
  await assert.rejects(cancelOwnMerge(api, { ...target, mergeUser: 1 }, job));
  assert.equal(queued, true);
  assert.equal(await cancelOwnMerge(api, target, job), "canceled");
  assert.equal(await cancelOwnMerge(api, target, job), "not-queued");
});
