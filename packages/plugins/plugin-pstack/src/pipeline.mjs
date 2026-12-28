import { setTimeout as sleep } from "node:timers/promises";
import { baseline, client, deployment, findMR, inspect, merge, requireThat } from "./gitlab.mjs";
import { classify, develop } from "./develop.mjs";
import { digest, validateRoots, workspace } from "./workspace.mjs";

export const defaults = {
  enabled: false,
  mode: "adaptive",
  autoFix: true,
  autoMerge: false,
  maxFix: 2,
  maxCI: 3,
  maxConcurrent: 1,
};
export function policy(input) {
  const p = { ...defaults, ...input };
  requireThat(
    Object.keys(p).every((k) => k in defaults) &&
      ["adaptive", "arena", "swarm", "hybrid"].includes(p.mode) &&
      ["enabled", "autoFix", "autoMerge"].every((k) => typeof p[k] === "boolean") &&
      Number.isInteger(p.maxFix) &&
      p.maxFix >= 0 &&
      p.maxFix <= 2 &&
      Number.isInteger(p.maxCI) &&
      p.maxCI >= 1 &&
      p.maxCI <= 3 &&
      p.maxConcurrent === 1,
    "Invalid delivery policy",
  );
  return p;
}
export function validateTarget(t) {
  validateRoots(t.scope);
  requireThat(
    typeof t.repository === "string" &&
      t.repository.includes("/") &&
      t.branch &&
      t.remote &&
      t.environment &&
      Array.isArray(t.requiredJobs) &&
      t.requiredJobs.length &&
      ["gpt", "gemini", "claude"].every(
        (role) => t.agents?.[role]?.argv?.length && t.agents[role].models?.length,
      ) &&
      [t.authorChecks?.gpt, t.authorChecks?.gemini, t.preflight].every(
        (c) =>
          c &&
          Object.keys(c).length > 0 &&
          Object.values(c).every(
            (a) => Array.isArray(a) && a.length && a.every((v) => typeof v === "string"),
          ),
      ),
    "Missing target, required jobs, provider or preflight policy",
  );
}
export function makeJob(input, config, target) {
  validateTarget(target);
  const settings = policy(config);
  requireThat(
    settings.enabled &&
      input.spec?.trim() &&
      input.revision &&
      input.user &&
      target.owners.includes(input.user),
    "Spec not authorized",
  );
  const key = digest([input.company, input.projectId, input.issue, input.revision]);
  return {
    ...input,
    ...settings,
    key,
    authorization: digest([input, settings, target]),
    branch: "pstack/" + key.slice(0, 24),
    stage: "queued",
    steps: {},
    usage: [],
    reviews: {},
    history: [],
    pipelines: {},
    round: 0,
    attempts: 0,
    created: Date.now(),
  };
}
export async function execute(ctx) {
  const { job, target, signal, guard, save } = ctx;
  requireThat(job.targetHash === undefined || job.targetHash === digest(target), "Unexpected project target");
  const api = ctx.api ?? client(target, signal);
  const ws = ctx.workspace ?? workspace(ctx.dir, target, signal);
  const check = async () => {
    signal.throwIfAborted();
    await guard();
  };
  const record = (stage) => {
    if (job.stage !== stage) job.history.push({ stage, at: Date.now(), round: job.round, sha: job.sha });
    job.stage = stage;
    save();
  };
  const step = async (key, fn) => {
    if (job.steps[key]?.done) return job.steps[key].value;
    // A read or local verification is repeatable. A lost agent request is not.
    if (job.steps[key])
      requireThat(
        /^(project|baseline|preflight-\d+)$/.test(key),
        "Interrupted step with unknown outcome: " + key,
      );
    await check();
    job.steps[key] = { started: Date.now() };
    record(key);
    const result = await fn();
    await check();
    job.steps[key] = { ...job.steps[key], done: Date.now(), value: result };
    save();
    return result;
  };
  const runtime = { ...ctx, step, workspace: ws };
  const wait = async () => {
    requireThat(Date.now() - job.created < (target.deadlineMs ?? 86400000), "Delivery deadline exceeded");
    await (ctx.wait ?? (async () => sleep(30000, undefined, { signal })))();
  };
  const repair = (feedback) => {
    requireThat(
      job.autoFix && job.round < job.maxFix && job.attempts < job.maxCI,
      "Automatic repair limit reached",
    );
    job.round++;
    job.feedback = feedback;
    job.sha = null;
    job.accepted = null;
    job.preflight = null;
    job.pipeline = null;
    job.pipelineSha = null;
    job.mergeIntent = null;
    record("repair");
  };
  await check();
  const project = await step("project", async () => {
    const p = await api("");
    requireThat(
      p.path_with_namespace === target.repository &&
        Number.isSafeInteger(p.id) &&
        [p.ssh_url_to_repo, p.http_url_to_repo].includes(target.remote),
      "Remote does not match GitLab project",
    );
    return p.id;
  });
  job.project = project;
  job.baseline = await step("baseline", () => baseline(api, target));
  job.base = await step("base", () => ws.init());
  while (!job.merged) {
    await check();
    const round = job.round;
    if (!job.sha) {
      const result = await develop(runtime, job.published ?? job.base, round, job.feedback);
      if (!result.sha) {
        repair(result.feedback);
        continue;
      }
      job.sha = job.accepted = result.sha;
      record("accepted");
    }
    const tests = await step("preflight-" + round, () => ws.checks(job.sha, target.preflight));
    if (!tests.every((t) => t.ok)) {
      repair({ all: tests.filter((t) => !t.ok) });
      continue;
    }
    job.preflight = job.sha;
    requireThat(job.sha === job.accepted && job.sha === job.preflight, "Unverified commit");
    if (job.published !== job.sha) {
      requireThat(job.attempts < job.maxCI, "CI attempt limit reached");
      requireThat((await ws.remote(target.branch)) === job.base, "Base changed before publication");
      const current = await ws.remote(job.branch);
      if (current !== job.sha) {
        requireThat(
          current === (job.published ?? "") && job.pushIntent !== job.sha,
          "Remote diverged or prior push outcome is unknown",
        );
        await check();
        job.pushIntent = job.sha;
        record("push");
        await ws.publish(job.sha, job.branch);
        requireThat((await ws.remote(job.branch)) === job.sha, "Unconfirmed push");
      }
      job.published = job.sha;
      job.attempts++;
      record("published");
    }
    if (!job.mr) {
      let mr = await findMR(api, job.branch, target);
      if (!mr) {
        requireThat(!job.mrIntent, "Prior MR creation has unknown outcome");
        await check();
        job.mrIntent = true;
        record("create-mr");
        mr = await api("/merge_requests", "POST", {
          source_branch: job.branch,
          target_branch: target.branch,
          title: job.title.slice(0, 160),
          description: "Spec revision " + job.number + " · Verified candidate " + job.sha,
        });
      }
      requireThat(
        mr.sha === job.sha &&
          mr.source_project_id === project &&
          mr.target_project_id === project &&
          mr.state === "opened",
        "Unverified MR creation",
      );
      job.mr = mr.iid;
      job.url = mr.web_url;
      record("mr-open");
    }
    const status = await inspect(api, target, job, ws.verifySynthetic);
    await check();
    if (status.pipeline) {
      job.pipeline = status.pipeline;
      job.pipelineSha = status.pipelineSha;
      job.pipelines[status.pipeline] = { sha: job.sha, seconds: status.seconds, state: status.state };
    }
    if (status.state === "merged") {
      job.merged = status.commit;
      record("merged");
      break;
    }
    if (status.state === "failed") {
      requireThat(!job.mergeIntent, "CI changed during merge");
      const problem = await step("triage-" + status.pipeline, () => classify(runtime, status.evidence));
      requireThat(
        ["test", "code"].includes(problem.kind),
        "CI " + problem.kind + " failure. No code changes submitted",
      );
      repair({ all: { problem, evidence: status.evidence } });
      continue;
    }
    if (status.state === "ready" && !job.mergeIntent) {
      if (!job.autoMerge) {
        record("manual-merge");
        return;
      }
      await check();
      job.mergeIntent = job.sha;
      record("merge-requested");
      await merge(api, target, job, ws.verifySynthetic, check);
      job.mergeAcknowledged = true;
      record("merge-queued");
    }
    record(job.mergeIntent ? "wait-merge" : "wait-ci");
    await wait();
  }
  while (!job.tp) {
    await check();
    job.tp = await deployment(api, target, job.merged);
    if (!job.tp) {
      record("wait-tp");
      await wait();
    }
  }
  record("delivered");
}

export function summary(job) {
  const {
    stage,
    number,
    strategy,
    round,
    attempts,
    sha,
    mr,
    url,
    pipeline,
    merged,
    tp,
    usage,
    history,
    error,
  } = job;
  const baseline = job.baseline;
  return {
    stage,
    number,
    strategy,
    round,
    attempts,
    sha,
    mr,
    url,
    pipeline,
    merged,
    tp,
    usage,
    history,
    error,
    cancelResult: job.cancelResult,
    baseline: baseline && {
      count: baseline.rows.length,
      firstPass: baseline.firstPass,
      attempts: baseline.attempts,
      waitSeconds: baseline.waitSeconds,
      revertRate: baseline.revertRate,
    },
    reviews: Object.entries(job.reviews).map(([name, r]) => ({
      name,
      selected: r.selected,
      results: r.results.map(({ label, score, mandatory, accepted }) => ({
        label,
        score,
        pass: mandatory && accepted,
      })),
    })),
    ciSeconds: Object.values(job.pipelines).every((p) => Number.isFinite(p.seconds))
      ? Object.values(job.pipelines).reduce((s, p) => s + p.seconds, 0)
      : null,
    avoided: Math.max(0, Object.keys(job.reviews).length * 2 - attempts),
    knownCost: usage.reduce((s, u) => s + (u.costUsd ?? 0), 0),
    unpriced: usage.filter((u) => u.costUsd === null).length,
  };
}
