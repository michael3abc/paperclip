import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { issues } from "@paperclipai/db";
import { getExecutionBlocker } from "../services/execution-blocker.js";
import { seedBoardRouteFixture } from "./helpers/route-census-fixture.js";
import { describeEmbeddedPostgres, useEmbeddedPostgres } from "./helpers/route-test-harness.js";
import { PRODUCTION_LIKE_SHAPE, SMALL_SHAPE, seedBlockerHistory, type SeededBlockerHistory } from "./helpers/blocker-history-fixture.js";
import { loadBaselineBlocker } from "./helpers/blocker-baseline.js";
import { probeStatements, type ProbedStatement } from "./helpers/blocker-latency-probe.js";

/**
 * HOM-1560: the Chat task detail read ran `getExecutionBlocker` for a task with
 * a long recovery history. Its restore-hold release check compared
 * `heartbeat_runs.id::text` with the saved run id, which cannot use the primary
 * key: every candidate recovery row scanned all runs of the company.
 *
 * - The plan guard always runs. It plans the real selection statement with
 *   sequential scans disabled, so a predicate that has no index path shows its
 *   `Seq Scan on heartbeat_runs stopped` at any table size.
 * - The measurement is opt-in (`PAPERCLIP_BLOCKER_BASELINE=<commit>`). It reads
 *   one skewed company with the baseline and the current module alternately,
 *   one reader and two concurrent readers, and writes every sample and plan to
 *   `PAPERCLIP_BLOCKER_LATENCY_OUT`. `PAPERCLIP_BLOCKER_LATENCY_SHAPE=production`
 *   selects the ~25k run / ~11k recovery row company (default: small).
 *   See doc/test-infrastructure.md "Execution blocker detail latency".
 */
const BASELINE = process.env.PAPERCLIP_BLOCKER_BASELINE;
const OUT = process.env.PAPERCLIP_BLOCKER_LATENCY_OUT;
const shape = process.env.PAPERCLIP_BLOCKER_LATENCY_SHAPE === "production" ? PRODUCTION_LIKE_SHAPE : SMALL_SHAPE;
const WARMUPS = 2;
const SAMPLES = 5;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

describeEmbeddedPostgres("execution blocker detail read on a long recovery history", () => {
  const ctx = useEmbeddedPostgres("blocker-latency-");
  let seeded: SeededBlockerHistory | null = null;
  let companyId = "";

  async function seed() {
    if (seeded) return seeded;
    const home = await seedBoardRouteFixture(ctx.db, "Latency", 0);
    const foreign = await seedBoardRouteFixture(ctx.db, "Foreign", 0);
    companyId = home.companyId;
    seeded = await seedBlockerHistory(ctx.db, shape, {
      companyId, agentId: home.agent.id, userId: home.userId,
      foreignCompanyId: foreign.companyId, foreignIssueId: foreign.issue.id,
    });
    return seeded;
  }

  const readIssue = async (issueId: string) => (await ctx.db.select().from(issues).where(eq(issues.id, issueId)))[0]!;

  /** Plans one captured statement with the given session settings, inside one transaction. */
  async function plan(statement: ProbedStatement, settings: string[], options = "costs off") {
    const client = ctx.db.$client as unknown as {
      begin: <T>(run: (tx: { unsafe: (query: string, params?: unknown[]) => Promise<Array<Record<string, string>>> }) => Promise<T>) => Promise<T>;
    };
    return client.begin(async (tx) => {
      for (const setting of settings) await tx.unsafe(`set local ${setting}`);
      const rows = await tx.unsafe(`explain (${options}) ${statement.sql}`, statement.params);
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
  }

  it("keeps the restore-hold release lookup on the heartbeat run primary key", async () => {
    const data = await seed();
    const issue = await readIssue(data.longIssueId);
    const probe = probeStatements(ctx.db);
    try {
      const { statements } = await probe.record(() => getExecutionBlocker(ctx.db, companyId, data.longIssueId, { issue }));
      const selection = statements.find((statement) => statement.sql.includes("blocker_candidates"));
      expect(selection, "the detail read sends one candidate selection statement").toBeDefined();
      // With sequential scans disabled the planner takes an index path whenever
      // one exists, so a lookup that can only scan shows up at any table size.
      const text = await plan(selection!, ["enable_seqscan = off"]);
      expect(text).toContain("heartbeat_runs_pkey");
      // `stopped` is the restore-hold release lookup; the unaliased and
      // numbered scans are the native-run check and the other run lookups.
      expect(text).not.toMatch(/Seq Scan on heartbeat_runs/);
    } finally {
      probe.restore();
    }
  }, 120_000);

  it("compiles the candidate selection without JIT, in its own transaction only", async () => {
    const data = await seed();
    const issue = await readIssue(data.longIssueId);
    const probe = probeStatements(ctx.db);
    try {
      const { statements } = await probe.record(() => getExecutionBlocker(ctx.db, companyId, data.longIssueId, { issue }));
      const index = statements.findIndex((statement) => statement.sql.includes("blocker_candidates"));
      expect(index).toBeGreaterThan(0);
      expect(statements[index]!.inTransaction).toBe(true);
      expect(statements[index - 1]!.sql).toContain("set_config('jit', 'off', true)");
      expect(statements[index - 1]!.inTransaction).toBe(true);
      // Nothing else is changed: later statements and other connections keep the server setting.
      expect(statements.filter((statement) => statement.sql.includes("set_config"))).toHaveLength(1);
      const [setting] = await ctx.db.execute(sql`select current_setting('jit') as jit`);
      expect(setting!.jit).toBe("on");
    } finally {
      probe.restore();
    }
  }, 120_000);

  describe.skipIf(!BASELINE)("against the baseline commit", () => {
    let baseline: Awaited<ReturnType<typeof loadBaselineBlocker>> | null = null;
    afterAll(() => baseline?.dispose());

    it("measures old and new alternately", async () => {
      const data = await seed();
      baseline = await loadBaselineBlocker(BASELINE!);
      const probe = probeStatements(ctx.db);
      const versions = { baseline: baseline.module.getExecutionBlocker, fixed: getExecutionBlocker } as const;
      type Version = keyof typeof versions;
      const issuesById = {
        long: await readIssue(data.longIssueId), short: await readIssue(data.shortIssueId), plain: await readIssue(data.plainIssueId),
      };
      const [settings] = await ctx.db.execute(sql`select current_setting('jit') as jit, current_setting('jit_above_cost') as jit_above_cost,
        pg_jit_available() as jit_available, version() as version`);
      const counts = (await ctx.db.execute(sql`select
        (select count(*) from heartbeat_runs where company_id = ${companyId})::int as runs,
        (select count(*) from issue_recovery_actions where company_id = ${companyId})::int as recovery_rows,
        (select count(*) from workspace_operations where company_id = ${companyId})::int as operations`))[0];

      type Sample = { case: string; version: Version; round: number; warmup: boolean; ms: number; verdict: unknown; statements?: Array<{ ms: number; rows: number; head: string }> };
      const samples: Sample[] = [];
      const run = (version: Version, issueId: string, key: keyof typeof issuesById) =>
        versions[version](ctx.db, companyId, issueId, { issue: issuesById[key] });
      const cases = [
        { name: "long", issue: data.longIssueId, key: "long" as const },
        { name: "short", issue: data.shortIssueId, key: "short" as const },
        { name: "plain", issue: data.plainIssueId, key: "plain" as const },
      ];
      const slowest: Record<string, ProbedStatement> = {};

      for (let round = 0; round < WARMUPS + SAMPLES; round += 1) {
        const warmup = round < WARMUPS;
        // Alternate which version goes first, so cache warmth favors neither.
        const order: Version[] = round % 2 === 0 ? ["baseline", "fixed"] : ["fixed", "baseline"];
        for (const c of cases) {
          for (const version of order) {
            const result = await probe.record(() => run(version, c.issue, c.key));
            samples.push({ case: c.name, version, round, warmup, ms: result.ms, verdict: result.value,
              statements: result.statements.map((s) => ({ ms: Math.round(s.ms * 10) / 10, rows: s.rows, head: s.sql.slice(0, 60) })) });
            const top = [...result.statements].sort((a, b) => b.ms - a.ms)[0];
            const keyName = `${c.name}-${version}`;
            if (top && (!slowest[keyName] || top.ms > slowest[keyName]!.ms)) slowest[keyName] = top;
          }
        }
        // Two simultaneous detail reads of the same long task, then of the
        // long and short tasks, each sent together as two browser tabs would.
        for (const [name, pair] of [["concurrent2-long-long", [cases[0]!, cases[0]!]], ["concurrent2-long-short", [cases[0]!, cases[1]!]]] as const) {
          for (const version of order) {
            const started = performance.now();
            const times: number[] = [];
            const verdicts = await Promise.all(pair.map(async (c) => {
              const t = performance.now();
              const v = await run(version, c.issue, c.key);
              times.push(performance.now() - t);
              return v;
            }));
            samples.push({ case: name, version, round, warmup, ms: Math.max(...times), verdict: verdicts });
            void started;
          }
        }
      }

      const summary: Record<string, Record<string, unknown>> = {};
      for (const caseName of new Set(samples.map((s) => s.case))) {
        summary[caseName] = {};
        for (const version of ["baseline", "fixed"] as const) {
          const measured = samples.filter((s) => s.case === caseName && s.version === version && !s.warmup).map((s) => s.ms);
          summary[caseName]![version] = { median: Math.round(median(measured)), min: Math.round(Math.min(...measured)), max: Math.round(Math.max(...measured)), samples: measured.map(Math.round) };
        }
      }

      if (OUT) {
        mkdirSync(OUT, { recursive: true });
        for (const [name, statement] of Object.entries(slowest)) {
          writeFileSync(join(OUT, `${name}.sql`), `${statement.sql}\n-- params: ${JSON.stringify(statement.params)}\n`);
          // JIT on (server default) and off, so the plan files separate the two.
          writeFileSync(join(OUT, `${name}.plan.jit-default.txt`), await plan(statement, [], "analyze, buffers, settings"));
          writeFileSync(join(OUT, `${name}.plan.jit-off.txt`), await plan(statement, ["jit = off"], "analyze, buffers, settings"));
        }
      }
      const report = { settings, counts, shape, warmups: WARMUPS, measured: SAMPLES, summary, samples };
      if (OUT) writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ settings, counts, summary }, null, 2));

      // Same data, same answers: the fix only changes how the rows are found.
      for (const c of cases) {
        const a = samples.find((s) => s.case === c.name && s.version === "baseline" && !s.warmup)!;
        const b = samples.find((s) => s.case === c.name && s.version === "fixed" && !s.warmup)!;
        expect(JSON.stringify(b.verdict), c.name).toBe(JSON.stringify(a.verdict));
      }
      probe.restore();
    }, 60 * 60_000);
  });
});
