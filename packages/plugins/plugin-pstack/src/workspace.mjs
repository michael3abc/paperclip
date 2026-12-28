import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { requireThat } from "./gitlab.mjs";

export const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const identity = {
  GIT_AUTHOR_NAME: "Integration",
  GIT_COMMITTER_NAME: "Integration",
  GIT_AUTHOR_EMAIL: "integration@localhost",
  GIT_COMMITTER_EMAIL: "integration@localhost",
};
export async function command(cwd, argv, signal, input = "", extra = {}, timeout = 600000) {
  requireThat(
    Array.isArray(argv) && argv.every((a) => typeof a === "string") && isAbsolute(argv[0]),
    "Invalid operator command",
  );
  signal.throwIfAborted();
  const env = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME,
    LANG: "C.UTF-8",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    ...extra,
  };
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const abort = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
    };
    let out = "",
      err = "",
      limit = false;
    const timer = setTimeout(() => {
      limit = true;
      abort();
    }, timeout);
    signal.addEventListener("abort", abort, { once: true });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      out += chunk;
      if (out.length > 4e6) {
        limit = true;
        abort();
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      err = (err + chunk).slice(-4000);
    });
    child.once("error", () => reject(new Error("Cannot start configured executable")));
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (signal.aborted || limit)
        reject(new Error(signal.aborted ? "Canceled" : "Execution exceeded its limit"));
      else resolve({ code, out, err });
    });
  });
}

export function matches(path, roots) {
  return roots.some((root) => path === root || (root.endsWith("/") && path.startsWith(root)));
}
export function validateRoots(roots) {
  requireThat(
    Array.isArray(roots) &&
      roots.length &&
      roots.every(
        (r) =>
          typeof r === "string" &&
          r.length <= 512 &&
          r
            .replace(/\/$/, "")
            .split("/")
            .every((s) => /^[a-zA-Z0-9_@-][a-zA-Z0-9_.@-]*$/.test(s)),
      ),
    "Invalid workspace scope",
  );
}
export function workspace(dir, target, signal) {
  const root = join(dir, "control");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const exec = async (args, env = {}, input = "") => {
    const result = await command(
      env.GIT_WORK_TREE ?? dir,
      [
        "/usr/bin/git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "protocol.ext.allow=never",
        "--git-dir=" + join(root, ".git"),
        ...args,
      ],
      signal,
      input,
      { ...identity, ...env },
    );
    requireThat(result.code === 0, "Git " + args.find((a) => !a.startsWith("-")) + " failed");
    return result.out.trimEnd();
  };
  const internal = async (revision, name) => {
    const folder = mkdtempSync(join(dir, name + "-"));
    const work = join(folder, "work");
    mkdirSync(work, { mode: 0o700 });
    const env = { GIT_INDEX_FILE: join(folder, "index"), GIT_WORK_TREE: work };
    await exec(["read-tree", revision], env);
    await exec(["checkout-index", "--all", "--force"], env);
    return { work, env };
  };
  async function batch(work, args, input = "", readonly = false) {
    // Only an exported tree is mounted. No home, host network, repo metadata or CI credentials.
    const cmd = [
      "/usr/bin/prlimit",
      "--as=4294967296",
      "--cpu=120",
      "--fsize=268435456",
      "--",
      "/usr/bin/bwrap",
      "--unshare-all",
      "--new-session",
      "--die-with-parent",
      "--clearenv",
      "--ro-bind",
      "/usr",
      "/usr",
      "--symlink",
      "usr/bin",
      "/bin",
      "--symlink",
      "usr/lib",
      "/lib",
      "--symlink",
      "usr/lib64",
      "/lib64",
      "--tmpfs",
      "/tmp",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      readonly ? "--ro-bind" : "--bind",
      work,
      "/work",
      "--chdir",
      "/work",
      "--setenv",
      "PATH",
      "/usr/bin:/bin",
      "--setenv",
      "HOME",
      "/tmp",
      "--",
      ...args,
    ];
    const completed = await command(dir, cmd, signal, input, {}, target.testTimeout ?? 120000);
    requireThat(!/^(bwrap|prlimit):/m.test(completed.err), "Check sandbox unavailable");
    return completed;
  }
  async function measure(parent, sha, allowed) {
    const changed = (await exec(["diff", "--name-only", "--no-renames", "-z", parent, sha]))
      .split("\0")
      .filter(Boolean);
    requireThat(
      changed.length &&
        changed.every(
          (f) =>
            matches(f, allowed) &&
            matches(f, target.scope) &&
            !/(^|\/)(\.git[^/]*|\.env[^/]*|\.npmrc|\.ssh|CODEOWNERS|.*\.pem)(\/|$)/i.test(f),
        ),
      "Empty or out-of-scope candidate",
    );
    const records = (await exec(["ls-tree", "-r", "-z", sha, "--", ...changed])).split("\0").filter(Boolean);
    requireThat(
      records.every((r) => /^100(644|755) blob /.test(r)),
      "New symlinks and gitlinks are unsupported",
    );
    const stats = (await exec(["diff", "--numstat", "--no-renames", parent, sha])).split("\n");
    const size = stats.reduce((n, r) => {
      const [a, b] = r.split("\t");
      return n + Number(a) + Number(b);
    }, 0);
    requireThat(Number.isSafeInteger(size) && size <= (target.maxLines ?? 3000), "Binary or oversized diff");
    return {
      sha,
      changed,
      size,
      dependencies: changed.filter((f) => /(lock|package.json|requirements|go.mod|Cargo.toml)/.test(f))
        .length,
    };
  }
  return {
    async init() {
      const result = await command(
        dir,
        [
          "/usr/bin/git",
          "-c",
          "core.hooksPath=/dev/null",
          "clone",
          "--no-checkout",
          "--no-hardlinks",
          "--single-branch",
          "--branch",
          target.branch,
          "--",
          target.remote,
          root,
        ],
        signal,
      );
      requireThat(result.code === 0, "Unable to prepare repository");
      return exec(["rev-parse", "HEAD"]);
    },
    async snapshot(revision) {
      return (await internal(revision, "snapshot")).work;
    },
    async develop(parent, allowed, run) {
      const { work, env } = await internal(parent, "developer");
      await run(work);
      await exec(["add", "-A", "--", "."], env);
      const tree = await exec(["write-tree"], env);
      const sha = await exec(["commit-tree", tree, "-p", parent, "-m", "Implement approved specification"]);
      return measure(parent, sha, allowed);
    },
    async combine(parent, a, b, allowed) {
      requireThat(
        a.changed.every((f) => !b.changed.includes(f)),
        "Conflicting development scopes",
      );
      const tree = await exec(["merge-tree", "--write-tree", a.sha, b.sha]);
      const sha = await exec(["commit-tree", tree, "-p", parent, "-m", "Integrate verified changes"]);
      return measure(parent, sha, allowed);
    },
    diff: (parent, sha) => exec(["diff", "--no-ext-diff", "--no-textconv", parent, sha]),
    async checks(sha, checks) {
      const { work } = await internal(sha, "check");
      const results = [];
      for (const [name, argv] of Object.entries(checks)) {
        const r = await batch(work, argv);
        results.push({
          name,
          ok: r.code === 0,
          exit: r.code,
          log: digest([r.out, r.err]),
          detail: (r.err || r.out).slice(-1600),
        });
      }
      return results;
    },
    async independent(sha, program) {
      const { work } = await internal(sha, "blind");
      const result = await batch(work, ["/usr/bin/python3", "-I", "-B", "-"], program, true);
      return {
        ok: result.code === 0,
        exit: result.code,
        detail: (result.err || result.out).slice(-1600),
        log: digest([result.out, result.err]),
      };
    },
    async verifySynthetic(pipeline, job) {
      if (!["merge", "train"].some((kind) => pipeline.ref === "refs/merge-requests/" + job.mr + "/" + kind))
        return false;
      await exec(["fetch", "--no-tags", "origin", pipeline.ref]);
      const [commit, ...parents] = (await exec(["rev-list", "--parents", "-1", "FETCH_HEAD"])).split(" ");
      return commit === pipeline.sha && parents.includes(job.sha) && parents.includes(job.base);
    },
    async remote(branch) {
      return (await exec(["ls-remote", "--heads", "origin", "refs/heads/" + branch])).split(/\s/)[0];
    },
    async publish(sha, branch) {
      await exec(["push", "--porcelain", "origin", sha + ":refs/heads/" + branch]);
    },
  };
}
