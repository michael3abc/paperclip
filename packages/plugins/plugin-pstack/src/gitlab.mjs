import { openSync, fstatSync, constants, closeSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

function token(path) {
  requireThat(isAbsolute(path), "Missing GitLab credential reference");
  let fd;
  try {
    fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
    const meta = fstatSync(fd);
    requireThat(
      meta.isFile() && meta.uid === process.getuid() && !(meta.mode & 0o077) && meta.size <= 4096,
      "Unsafe GitLab credential",
    );
    const value = readFileSync(fd, "utf8").trim();
    requireThat(/^[!-~]+$/.test(value), "Invalid GitLab credential");
    return value;
  } catch {
    throw new Error("GitLab project credential unavailable");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function requireThat(value, reason) {
  if (!value) throw new Error(reason);
}
const enc = encodeURIComponent;
const id = (n) => {
  requireThat(Number.isSafeInteger(n) && n > 0, "Invalid GitLab identifier");
  return n;
};

export function client(target, signal, transport = fetch) {
  const root = new URL(target.gitlab);
  requireThat(
    root.protocol === "https:" && !root.search && !root.hash && !root.username && !root.password,
    "Expected a trusted GitLab HTTPS origin",
  );
  const prefix = root.href.replace(/\/$/, "") + "/api/v4/projects/" + enc(target.repository);
  return async (path, method = "GET", data, trace = false) => {
    const result = [];
    for (let page = 1; page <= 100; page++) {
      const suffix = page === 1 ? "" : "&page=" + page;
      const response = await transport(prefix + path + suffix, {
        method,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        headers: { "PRIVATE-TOKEN": token(target.tokenFile), "Content-Type": "application/json" },
        body: data ? JSON.stringify(data) : undefined,
      });
      requireThat(response.ok, "GitLab " + method + " failed (HTTP " + response.status + ")");
      if (trace) {
        let tail = "";
        for await (const part of response.body)
          tail = (tail + Buffer.from(part).toString("utf8")).slice(-12000);
        return tail;
      }
      const json = await response.json();
      if (!Array.isArray(json)) return json;
      result.push(...json);
      if (!response.headers.get("x-next-page") || method !== "GET" || path.includes("per_page=20&"))
        return result;
      requireThat(path.includes("per_page=100"), "Inconsistent GitLab pagination");
    }
    throw new Error("GitLab pagination exceeded limit");
  };
}

export async function baseline(api, target) {
  const recent = await api(
    "/merge_requests?state=merged&per_page=20&order_by=merged_at&sort=desc&target_branch=" +
      enc(target.branch),
  );
  const rows = [];
  for (const mr of recent.slice(0, 20)) {
    const pipelines = (await api("/merge_requests/" + id(mr.iid) + "/pipelines?per_page=100")).sort(
      (a, b) => a.id - b.id,
    );
    const detailed = [];
    for (const pipeline of pipelines) detailed.push(await api("/pipelines/" + id(pipeline.id)));
    const wait = detailed.map((p) => p.queued_duration).filter(Number.isFinite);
    rows.push({
      iid: mr.iid,
      first: pipelines[0]?.status ?? null,
      attempts: pipelines.length,
      waitSeconds: wait.length === pipelines.length && wait.length ? wait.reduce((a, b) => a + b, 0) : null,
      reverted: typeof mr.reverted === "boolean" ? mr.reverted : null,
    });
  }
  // A matching revert trailer is positive evidence. A complete reference list from
  // the deployment owner is needed before we can call an unmatched commit clean.
  if (target.revertEvidence && recent.length) {
    const records = await api(
      "/repository/commits?per_page=100&ref_name=" +
        enc(target.branch) +
        "&since=" +
        enc(recent.at(-1).merged_at),
    );
    for (const [i, row] of rows.entries()) {
      const sha = recent[i].merge_commit_sha ?? recent[i].squash_commit_sha;
      if (sha) row.reverted = records.some((c) => c.message?.includes("This reverts commit " + sha));
    }
  }
  const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
  return {
    rows,
    firstPass: mean(rows.filter((r) => r.first).map((r) => Number(r.first === "success"))),
    attempts: mean(rows.map((r) => r.attempts)),
    waitSeconds: mean(rows.map((r) => r.waitSeconds).filter(Number.isFinite)),
    revertRate: mean(rows.filter((r) => r.reverted !== null).map((r) => Number(r.reverted))),
  };
}

export async function findMR(api, branch, target) {
  const list = await api(
    "/merge_requests?scope=all&state=all&per_page=100&source_branch=" +
      enc(branch) +
      "&target_branch=" +
      enc(target.branch),
  );
  const own = list.filter(
    (m) =>
      m.source_project_id === m.target_project_id &&
      m.source_branch === branch &&
      m.target_branch === target.branch,
  );
  requireThat(own.length <= 1, "Multiple MRs for this delivery");
  return own[0];
}

export async function inspect(api, target, job, verifySynthetic) {
  const path = "/merge_requests/" + id(job.mr);
  const mr = await api(path);
  requireThat(
    mr.source_project_id === job.project &&
      mr.target_project_id === job.project &&
      mr.source_branch === job.branch &&
      mr.target_branch === target.branch &&
      mr.sha === job.sha,
    "MR identity or accepted commit changed",
  );
  if (mr.state === "merged") {
    const commit = mr.merge_commit_sha ?? mr.squash_commit_sha;
    requireThat(
      job.mergeIntent === job.sha && /^[a-f0-9]{40,64}$/.test(commit),
      "Unexpected merge or missing deployment revision",
    );
    return { state: "merged", commit };
  }
  requireThat(mr.state === "opened", "MR is no longer open");
  const head = mr.head_pipeline;
  if (!head || head.project_id !== job.project) return { state: "waiting" };
  const pipeline = await api("/pipelines/" + id(head.id));
  requireThat(
    pipeline.id === head.id &&
      pipeline.project_id === job.project &&
      pipeline.sha === head.sha &&
      pipeline.source === "merge_request_event",
    "Expected an MR pipeline for the configured project",
  );
  if (pipeline.sha !== job.sha && !(await verifySynthetic(pipeline, job))) return { state: "waiting" };
  const receipt = { pipeline: pipeline.id, pipelineSha: pipeline.sha, seconds: pipeline.duration ?? null };
  if (pipeline.status === "failed") {
    const failed = (await api("/pipelines/" + pipeline.id + "/jobs?per_page=100")).filter(
      (j) => j.status === "failed" && !j.allow_failure,
    );
    requireThat(failed.length > 0, "Pipeline failed without a visible failing job");
    const evidence = [];
    for (const j of failed.slice(0, 5)) {
      const log = await api("/jobs/" + id(j.id) + "/trace", "GET", undefined, true);
      // Raw traces stay on the trusted host. Only an operator-approved filter may expose excerpts.
      evidence.push({
        name: j.name,
        reason: j.failure_reason,
        lines: log
          .split("\n")
          .filter((line) => target.logPatterns?.some((p) => new RegExp(p).test(line)))
          .filter((line) => !/(key|password|token|auth|secret|https?:\/\/|[a-zA-Z0-9_+=/-]{32,})/i.test(line))
          .slice(-12)
          .map((line) => line.slice(0, 240)),
      });
    }
    return { state: "failed", ...receipt, evidence };
  }
  if (["skipped", "canceled"].includes(pipeline.status))
    throw new Error("Required pipeline canceled or skipped");
  if (pipeline.status !== "success") return { state: "waiting", ...receipt };
  const [jobs, approvals, rules, discussions, base] = await Promise.all([
    api("/pipelines/" + pipeline.id + "/jobs?per_page=100"),
    api(path + "/approvals"),
    api(path + "/approval_state"),
    api(path + "/discussions?per_page=100"),
    api("/repository/branches/" + enc(target.branch)),
  ]);
  requireThat(base.commit.id === job.base, "Target changed. A new candidate must be verified");
  const ready =
    mr.draft === false &&
    mr.has_conflicts === false &&
    mr.blocking_discussions_resolved === true &&
    mr.detailed_merge_status === "mergeable" &&
    approvals.approvals_left === 0 &&
    Array.isArray(rules.rules) &&
    rules.rules.every((r) => r.approvals_required === 0 || r.approved === true) &&
    discussions.every((d) => d.notes.every((n) => !n.resolvable || n.resolved === true)) &&
    target.requiredJobs.length > 0 &&
    target.requiredJobs.every((name) => jobs.some((j) => j.name === name && j.status === "success")) &&
    jobs.every(
      (j) =>
        j.allow_failure === true ||
        j.status === "success" ||
        (j.status === "skipped" && !target.requiredJobs.includes(j.name)),
    );
  return { state: ready ? "ready" : "waiting", ...receipt };
}

export async function merge(api, target, job, verifySynthetic, guard) {
  const checked = await inspect(api, target, job, verifySynthetic);
  requireThat(
    checked.state === "ready" &&
      checked.pipeline === job.pipeline &&
      checked.pipelineSha === job.pipelineSha &&
      job.sha === job.accepted &&
      job.sha === job.preflight &&
      job.mergeIntent === job.sha,
    "Merge evidence changed",
  );
  await guard();
  await api("/merge_requests/" + id(job.mr) + "/merge", "PUT", { sha: job.sha, auto_merge: true });
}

export async function deployment(api, target, commit) {
  requireThat(target.environment && commit, "Missing TP environment or delivery commit");
  const records = await api(
    "/deployments?per_page=100&order_by=id&sort=desc&environment=" + enc(target.environment),
  );
  const match = records.find((d) => d.sha === commit && d.environment?.name === target.environment);
  if (match?.status === "failed" || match?.status === "canceled")
    throw new Error("TP deployment failed or canceled");
  return match?.status === "success"
    ? { commit, deployment: id(match.id), environment: target.environment }
    : null;
}

// Never clear another author's queue entry or retry an uncertain cancellation.
export async function cancelOwnMerge(api, target, job) {
  if (!job.mergeIntent || job.merged) return "no-pending-merge";
  const path = "/merge_requests/" + id(job.mr);
  const mr = await api(path);
  requireThat(
    mr.sha === job.mergeIntent &&
      mr.source_branch === job.branch &&
      mr.source_project_id === job.project &&
      mr.target_project_id === job.project &&
      mr.target_branch === target.branch,
    "Merge changed before cancellation",
  );
  if (mr.state === "merged") return "already-merged";
  if (mr.state !== "opened" || mr.merge_when_pipeline_succeeds === false) return "not-queued";
  requireThat(
    mr.merge_when_pipeline_succeeds === true &&
      Number.isSafeInteger(target.mergeUser) &&
      mr.merge_user?.id === target.mergeUser &&
      job.mergeAcknowledged === true,
    "Queue owner or submission unconfirmed",
  );
  await api(path + "/cancel_auto_merge", "POST");
  const confirmed = await api(path);
  requireThat(
    confirmed.sha === job.sha &&
      confirmed.merge_when_pipeline_succeeds === false &&
      confirmed.state === "opened",
    "Cancellation unconfirmed",
  );
  return "canceled";
}
