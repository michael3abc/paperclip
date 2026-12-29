import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { command, digest } from "./workspace.mjs";
import { requireThat, client, cancelOwnMerge } from "./gitlab.mjs";
import { policy, defaults, execute, makeJob, summary } from "./pipeline.mjs";

export function readTargets() {
  const path = join(homedir(), ".config", "paperclip-pstack", "targets.json");
  let stat;
  try {
    stat = lstatSync(path);
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw e;
  }
  requireThat(
    stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077),
    "Unsafe operator configuration",
  );
  return JSON.parse(readFileSync(path, "utf8"));
}

export function store(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = lstatSync(root);
  requireThat(
    file.isDirectory() && file.uid === process.getuid() && !(file.mode & 0o077),
    "Unsafe state directory",
  );
  const db = new DatabaseSync(join(root, "pstack.sqlite"));
  db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
  db.exec(
    "CREATE TABLE IF NOT EXISTS config (scope TEXT PRIMARY KEY, value TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS job (id TEXT PRIMARY KEY,scope TEXT,issue TEXT,owner INTEGER,active INTEGER,value TEXT);" +
      "CREATE UNIQUE INDEX IF NOT EXISTS one_running ON job(scope) WHERE active=1;",
  );
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  return {
    config: (scope) =>
      JSON.parse(get("SELECT value FROM config WHERE scope=?", scope)?.value ?? "null") ?? defaults,
    set: (scope, p) =>
      run(
        "INSERT INTO config VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET value=excluded.value",
        scope,
        JSON.stringify(policy(p)),
      ),
    latest: (scope, issue) =>
      JSON.parse(
        get("SELECT value FROM job WHERE scope=? AND issue=? ORDER BY rowid DESC LIMIT 1", scope, issue)
          ?.value ?? "null",
      ),
    add(scope, j) {
      const found = get("SELECT value FROM job WHERE id=?", j.key);
      if (found) return JSON.parse(found.value);
      const inserted = run(
        "INSERT OR IGNORE INTO job VALUES(?,?,?,?,1,?)",
        j.key,
        scope,
        j.issue,
        process.pid,
        JSON.stringify(j),
      );
      requireThat(inserted.changes === 1, "An active spec already occupies this project");
      return null;
    },
    save(j, active = true) {
      const changed = run(
        "UPDATE job SET active=?,value=? WHERE id=? AND owner=? AND active=1",
        Number(active),
        JSON.stringify(j),
        j.key,
        process.pid,
      );
      requireThat(changed.changes === 1, "Job ownership changed");
    },
    recover() {
      const result = [];
      for (const { id, owner, value } of db.prepare("SELECT * FROM job WHERE active=1").all()) {
        try {
          if (owner > 0) {
            process.kill(owner, 0);
            continue;
          }
        } catch (e) {
          if (e.code !== "ESRCH") continue;
        }
        if (run("UPDATE job SET owner=? WHERE id=? AND owner=? AND active=1", process.pid, id, owner).changes)
          result.push(JSON.parse(value));
      }
      return result;
    },
    release: (j) => run("UPDATE job SET owner=0 WHERE id=? AND active=1 AND owner=?", j.key, process.pid),
    close: () => db.close(),
  };
}

export function controller(
  ctx,
  root = join(homedir(), ".local", "state", "paperclip-pstack"),
  targets = readTargets,
  dispatch = execute,
) {
  const db = store(root),
    runs = new Map();
  let shutdown = false;
  async function lookup(company, projectId, issue) {
    requireThat(company && (projectId || issue), "Missing project");
    let task;
    if (issue) {
      task = await ctx.issues.get(issue, company);
      requireThat(
        task && task.companyId === company && task.projectId && (!projectId || task.projectId === projectId),
        "Issue outside project",
      );
      projectId = task.projectId;
    }
    const project = await ctx.projects.get(projectId, company);
    requireThat(project?.companyId === company && project.id === projectId, "Project outside company");
    const scope = company + "/" + projectId;
    return { scope, task, projectId, target: targets()[scope] };
  }
  function start(job) {
    const abort = new AbortController();
    const save = () => db.save(job);
    const guard = async () => {
      abort.signal.throwIfAborted();
      const { target, task, scope } = await lookup(job.company, job.projectId, job.issue);
      const doc = await ctx.issues.documents.get(job.issue, "spec", job.company);
      requireThat(
        task &&
          !["cancelled", "done", "in_review", "blocked"].includes(task.status) &&
          !task.archivedAt &&
          !task.pausedAt &&
          !task.cancelledAt &&
          !task.executionBlocker &&
          !task.blockedBy?.some((b) => b.status !== "done") &&
          doc?.latestRevisionId === job.revision &&
          doc.body === job.spec &&
          db.config(scope).enabled &&
          target?.owners.includes(job.user) &&
          digest(target) === job.targetHash,
        "Authorization, task, target or spec changed",
      );
      abort.signal.throwIfAborted();
    };
    const promise = (async () => {
      try {
        await guard();
        const target = targets()[job.company + "/" + job.projectId];
        requireThat(digest(target) === job.targetHash, "Project binding changed");
        await dispatch({ job, target, dir: join(root, job.key), save, guard, signal: abort.signal });
      } catch (e) {
        if (shutdown) return;
        job.stage = abort.signal.aborted ? "stopped" : "blocked";
        if (job.mergeIntent && !job.merged) {
          try {
            const current = targets()[job.company + "/" + job.projectId];
            requireThat(digest(current) === job.targetHash, "Binding changed");
            const api = client(current, AbortSignal.timeout(30000));
            job.cancelResult = await cancelOwnMerge(api, current, job);
          } catch {
            job.cancelResult = "unconfirmed";
            job.stage = "blocked";
          }
        }
        job.error = abort.signal.aborted
          ? "Stopped by operator"
          : (e instanceof Error ? e.message : "Unknown failure").slice(0, 300);
      } finally {
        if (!shutdown) {
          job.history.push({ stage: job.stage, at: Date.now(), round: job.round, sha: job.sha });
          db.save(job, false);
        } else db.release(job);
        runs.delete(job.key);
      }
    })();
    runs.set(job.key, { abort, promise, job });
  }
  for (const job of db.recover()) start(job);
  return {
    async action(params, context) {
      const { actor, companyId } = context;
      requireThat(
        actor.type === "user" &&
          actor.userId &&
          companyId &&
          actor.companyId === companyId &&
          params.companyId === companyId,
        "Authenticated project owner required",
      );
      const { scope, task, target, projectId } = await lookup(companyId, params.projectId, params.issueId);
      requireThat(target?.owners.includes(actor.userId), "Project binding or owner authorization missing");
      // The local snapshot runner has no publication gate. Never pass its actions to GitLab.
      if (target.workerCommand) {
        const action = params.action;
        requireThat(
          ["read", "save", "reset"].includes(action),
          "Snapshot only. Start from the project main.",
        );
        const doc = task && (await ctx.issues.documents.get(task.id, "spec", companyId));
        if (task && action !== "read")
          requireThat(
            doc?.latestRevisionId && doc.latestRevisionId === params.revision,
            "規格已更新，請重新讀取",
          );
        const request = {
          action,
          scope,
          revision: doc?.latestRevisionId,
          workers: params.workers,
          version: params.version,
        };
        const response = await command(
          root,
          target.workerCommand,
          AbortSignal.timeout(25000),
          JSON.stringify(request),
          {},
          24000,
        );
        let result;
        try {
          result = JSON.parse(response.out);
        } catch {
          throw Error("無法連線至 Worker 設定服務");
        }
        requireThat(
          response.code === 0 && result?.workers && Array.isArray(result.menu),
          result?.error || "無法確認 Worker 設定，請重新讀取",
        );
        return {
          snapshot: true,
          config: defaults,
          repository: target.repository,
          branch: target.branch,
          revision: doc?.latestRevisionId,
          number: doc?.latestRevisionNumber,
          selection: result,
        };
      }
      const config = db.config(scope);
      if (params.action === "save") {
        requireThat(!task, "Configure from project only");
        const next = policy(params.config);
        requireThat(!next.autoMerge || target.allowMerge === true, "Merge disabled by project operator");
        db.set(scope, next);
        if (!next.enabled)
          for (const { job, abort } of runs.values())
            if (job.company === companyId && job.projectId === projectId) abort.abort();
        return { config: next };
      }
      if (!task)
        return {
          config,
          repository: target.repository,
          branch: target.branch,
          models: Object.values(target.agents).map((a) => a.models.join(" / ")),
        };
      const doc = await ctx.issues.documents.get(task.id, "spec", companyId);
      const current = db.latest(scope, task.id);
      if (params.action === "start") {
        requireThat(
          params.policyHash === digest([target, config]),
          "Policy changed. Refresh before authorizing",
        );
        requireThat(
          doc?.latestRevisionId &&
            params.revision === doc.latestRevisionId &&
            (!config.autoMerge || target.allowMerge === true),
          "Spec or merge policy changed. Refresh before authorizing",
        );
        const job = makeJob(
          {
            company: companyId,
            projectId,
            issue: task.id,
            user: actor.userId,
            title: task.title,
            revision: doc.latestRevisionId,
            number: doc.latestRevisionNumber,
            spec: doc.body,
            targetHash: digest(target),
          },
          config,
          target,
        );
        const old = db.add(scope, job);
        if (!old) start(job);
        return { job: summary(old ?? job) };
      }
      if (params.action === "stop") {
        requireThat(current && current.number === params.number, "No matching execution");
        const run = runs.get(current.key);
        requireThat(run, "Execution no longer active");
        run.abort.abort();
        await run.promise;
      }
      const latest = db.latest(scope, task.id);
      return {
        config,
        policyHash: digest([target, config]),
        number: doc?.latestRevisionNumber,
        revision: doc?.latestRevisionId,
        job: latest ? summary(latest) : null,
      };
    },
    async shutdown() {
      shutdown = true;
      const pending = [...runs.values()];
      for (const r of pending) r.abort.abort();
      await Promise.allSettled(pending.map((r) => r.promise));
      db.close();
    },
  };
}
