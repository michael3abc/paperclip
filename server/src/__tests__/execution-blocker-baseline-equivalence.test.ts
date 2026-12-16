import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { agents, issueRecoveryActions, issues } from "@paperclipai/db";
import * as current from "../services/execution-blocker.js";
import { CONVERSATION_CONTINUATION_POLICY } from "../services/conversation-continuation.js";
import { seedBoardRouteFixture } from "./helpers/route-census-fixture.js";
import { describeEmbeddedPostgres, useEmbeddedPostgres } from "./helpers/route-test-harness.js";
import { SMALL_SHAPE, seedBlockerHistory } from "./helpers/blocker-history-fixture.js";
import { loadBaselineBlocker } from "./helpers/blocker-baseline.js";

/**
 * HOM-1560 counter-example matrix. Opt-in: `PAPERCLIP_BLOCKER_BASELINE=<commit>`.
 *
 * The same database is read by the baseline module and by the current module.
 * Every verdict (including a thrown error's database code and text) must be
 * byte-identical, and so must the per-row value of each changed SQL predicate.
 * The seeded history gives the skewed company; the crafted scenarios below
 * cover the branches that the changed comparisons decide.
 * `PAPERCLIP_BLOCKER_EQUIVALENCE_OUT` writes the full comparison as JSON.
 */
const BASELINE = process.env.PAPERCLIP_BLOCKER_BASELINE;
const OUT = process.env.PAPERCLIP_BLOCKER_EQUIVALENCE_OUT;

const RESTORE_SCHEMA = "paperclip.workspace-restore-recovery.v1";
const T0 = Date.parse("2026-11-01T00:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const json = (value: unknown) => JSON.stringify(value);

type Scenario = { name: string; companyId: string; issueId: string };

describeEmbeddedPostgres("execution blocker equivalence with the baseline commit", () => {
  const ctx = useEmbeddedPostgres("blocker-equivalence-");
  let baseline: Awaited<ReturnType<typeof loadBaselineBlocker>> | null = null;
  afterAll(() => baseline?.dispose());

  it.skipIf(!BASELINE)("returns identical verdicts and predicate rows for every scenario", async () => {
    const db = ctx.db;
    const home = await seedBoardRouteFixture(db, "Equivalence", 0);
    const foreign = await seedBoardRouteFixture(db, "EquivalenceForeign", 0);
    const companyId = home.companyId;
    const agentA = home.agent.id;
    const [agentB] = await db.insert(agents).values({
      companyId, name: "Second owner", role: "engineer", adapterType: "process", status: "idle",
    }).returning();
    const seeded = await seedBlockerHistory(db, SMALL_SHAPE, {
      companyId, agentId: agentA, userId: home.userId, foreignCompanyId: foreign.companyId, foreignIssueId: foreign.issue.id,
    });

    const scenarios: Scenario[] = [];

    async function newIssue(name: string, o: { assignee?: string | null; assigneeUser?: string | null; chatAgent?: string } = {}) {
      const assignee = o.assignee === undefined ? agentB!.id : o.assignee;
      const [row] = await db.insert(issues).values({
        companyId, title: name, status: "in_progress", assigneeAgentId: assignee, assigneeUserId: o.assigneeUser ?? null,
        createdByUserId: home.userId,
        ...(o.chatAgent ? {
          scope: "chat" as const, conversationAgentId: o.chatAgent, conversationUserId: home.userId, conversationSlot: 9 + scenarios.length,
          conversationState: "waiting" as const,
        } : {}),
      }).returning();
      scenarios.push({ name, companyId, issueId: row!.id });
      return row!.id;
    }

    async function newRun(o: {
      company?: string; agent?: string; issueId: string; status?: string; runtime?: "legacy" | "native"; finished?: boolean;
      result?: unknown; profile?: unknown; stage?: string | null; pid?: number | null; minutes?: number; errorCode?: string;
    }) {
      const id = randomUUID();
      const finished = o.finished ?? true;
      await db.execute(sql`
        insert into heartbeat_runs (id, company_id, agent_id, status, runtime_mode, scope_kind, issue_id, native_issue_id,
          context_snapshot, result_json, runner_profile_json, execution_stage, process_pid, finished_at, created_at, updated_at, error_code)
        values (${id}::uuid, ${o.company ?? companyId}::uuid, ${o.agent ?? agentA}::uuid, ${o.status ?? "failed"}, ${o.runtime ?? "legacy"}, 'issue',
          ${(o.runtime ?? "legacy") === "legacy" ? o.issueId : null}::uuid, ${o.runtime === "native" ? o.issueId : null}::uuid,
          ${json({ issueId: o.issueId })}::jsonb, ${json(o.result ?? {})}::jsonb, ${json(o.profile ?? {})}::jsonb,
          ${o.stage ?? null}, ${o.pid ?? null}, ${finished ? at(o.minutes ?? 1) : null}::timestamptz,
          ${at(o.minutes ?? 1)}::timestamptz, ${at(o.minutes ?? 1)}::timestamptz, ${o.errorCode ?? "adapter_failed"})`);
      return id;
    }

    async function newOp(o: { issueId: string; runId: string | null; phase: string; metadata: unknown; company?: string; status?: string }) {
      const id = randomUUID();
      await db.execute(sql`
        insert into workspace_operations (id, company_id, heartbeat_run_id, issue_id, phase, status, metadata, created_at, updated_at)
        values (${id}::uuid, ${o.company ?? companyId}::uuid, ${o.runId}::uuid, ${o.issueId}::uuid, ${o.phase}, ${o.status ?? "succeeded"},
          ${json(o.metadata)}::jsonb, ${at(2)}::timestamptz, ${at(2)}::timestamptz)`);
      return id;
    }

    async function newAction(o: {
      id?: string; issueId: string; cause?: string; status?: string; ownerType?: string; evidence: unknown;
      created?: number; updated?: number; company?: string;
    }) {
      const id = o.id ?? randomUUID();
      await db.execute(sql`
        insert into issue_recovery_actions (id, company_id, source_issue_id, kind, status, owner_type, cause, fingerprint, evidence,
          next_action, created_at, updated_at)
        values (${id}::uuid, ${o.company ?? companyId}::uuid, ${o.issueId}::uuid, 'active_run_watchdog', ${o.status ?? "active"},
          ${o.ownerType ?? "board"}, ${o.cause ?? "legacy_execution_requires_reconciliation"}, ${"fp-" + id}, ${json(o.evidence)}::jsonb,
          'Inspect saved work.', ${at(o.created ?? 3)}::timestamptz, ${at(o.updated ?? o.created ?? 3)}::timestamptz)`);
      return id;
    }

    type Released = {
      key?: "runId" | "sourceRunId" | "none"; runText?: (id: string) => string; finalize?: boolean; opRun?: "other" | "none";
      runCompany?: "foreign"; runStatus?: string; runFinished?: boolean; sameAgent?: boolean; runResult?: unknown;
      runtime?: "legacy" | "native"; profile?: unknown; stage?: string | null; humanHandoff?: boolean; unsafe?: boolean;
      withRestoreSchema?: boolean; nonexistentRun?: boolean; recoveryStatus?: string;
      /** A board-owned native export hold: its verdict is the one the release receipt flips. */
      nativeExport?: boolean;
    };
    /** One stopped run whose saved files were recovered, with every receipt the release check reads. */
    async function released(name: string, o: Released = {}) {
      if (o.nativeExport) {
        o = { runtime: "native", profile: { nativeWorkspaceSync: { state: "prepared" } }, ...o };
      }
      const issueId = await newIssue(name, o.humanHandoff
        ? { assignee: null, assigneeUser: home.userId } : { assignee: o.sameAgent ? agentA : agentB!.id });
      const result = o.humanHandoff ? { humanSelfHandoff: { issueId, assigneeUserId: home.userId } } : o.runResult;
      const foreignRun = o.runCompany === "foreign";
      const noRunRow = foreignRun || o.nonexistentRun; // the operation cannot reference a run row that is not in this company
      const runId = o.nonexistentRun ? randomUUID() : await newRun({
        company: foreignRun ? foreign.companyId : undefined, agent: foreignRun ? foreign.agent.id : agentA, issueId,
        status: o.runStatus, finished: o.runFinished, result, runtime: o.runtime, profile: o.profile, stage: o.stage,
      });
      const actionId = randomUUID();
      const text = (o.runText ?? ((id: string) => id))(runId);
      const recoveryOp = await newOp({
        issueId, runId: o.opRun === "other" ? await newRun({ issueId }) : o.opRun === "none" ? null : noRunRow ? null : runId,
        phase: "workspace_recovery", metadata: { recoveryActionId: actionId },
      });
      if (o.finalize !== false) {
        await newOp({
          issueId, runId: noRunRow ? null : runId, phase: "workspace_finalize",
          metadata: { owningService: "workspace_recovery", preservationOperationIds: [recoveryOp] },
        });
      }
      const key = o.key ?? "runId";
      await newAction({
        id: actionId, issueId, status: o.recoveryStatus,
        ...(o.nativeExport ? { cause: "native_workspace_sync_out_unrecoverable" } : {}),
        evidence: {
          ...(key === "none" ? {} : { [key]: text }),
          ...(o.unsafe ? { workspaceRestoreFailure: "restore_unsafe_archive" } : {}),
          ...(o.withRestoreSchema === false ? {} : { workspaceRestoreRecovery: { schema: RESTORE_SCHEMA } }),
          systemRecovery: { schema: "paperclip.system-recovery.v1", policyVersion: 1, sourceRunId: text, state: "complete", preservationOperationIds: [recoveryOp] },
          workspaceRecovery: { schema: "paperclip.workspace-recovery.v1", runId: text, status: "recovered" },
        },
      });
      return { issueId, runId, actionId };
    }

    // Release receipts: the changed lookup decides whether the hold is released.
    await released("released valid (runId)");
    await released("released valid (sourceRunId only)", { key: "sourceRunId" });
    await released("released: no run id in evidence", { key: "none" });
    await released("released: uppercase run id", { runText: (id) => id.toUpperCase() });
    await released("released: run id with braces", { runText: (id) => `{${id}}` });
    await released("released: run id without hyphens", { runText: (id) => id.replaceAll("-", "") });
    await released("released: padded run id", { runText: (id) => ` ${id}` });
    await released("released: invalid run id", { runText: () => "NOT-A-UUID" });
    await released("released: empty run id", { runText: () => "" });
    await released("released: nonexistent run", { nonexistentRun: true });
    await released("released: run of another company", { runCompany: "foreign" });
    await released("released: missing finalize receipt", { finalize: false });
    await released("released: recovery op bound to another run", { opRun: "other" });
    await released("released: recovery op without run", { opRun: "none" });
    await released("released: run still running", { runStatus: "running", runFinished: false });
    await released("released: stopped run without finish time", { runFinished: false });
    await released("released: succeeded run", { runStatus: "succeeded" });
    await released("released: same agent keeps hold", { sameAgent: true });
    await released("released: unsafe archive keeps hold", { unsafe: true });
    await released("released: no restore schema", { withRestoreSchema: false });
    await released("released: resolved action", { recoveryStatus: "resolved" });
    await released("released: human self hand-off", { humanHandoff: true, sameAgent: true });
    await released("released: native run, no pre-provider proof, same agent", { sameAgent: true, runtime: "native" });
    await released("released: stopped before provider turn (native cancel proof)", {
      sameAgent: true, runtime: "native", runStatus: "cancelled",
      runResult: undefined, // the proof needs the run id, written below
    });
    await released("released: interrupted preparation, same agent", {
      sameAgent: true, runStatus: "interrupted", stage: "preparing", profile: { adapterDispatch: { adapterType: "paperclip_runner" } },
    });

    // Native export hold: released only with the completed-recovery receipts and a different current owner.
    await released("export hold released valid", { nativeExport: true });
    await released("export hold released (sourceRunId only)", { nativeExport: true, key: "sourceRunId" });
    await released("export hold: missing finalize receipt", { nativeExport: true, finalize: false });
    await released("export hold: same agent", { nativeExport: true, sameAgent: true });
    await released("export hold: uppercase run id", { nativeExport: true, runText: (id) => id.toUpperCase() });
    await released("export hold: recovery op bound to another run", { nativeExport: true, opRun: "other" });
    await released("export hold: no restore schema", { nativeExport: true, withRestoreSchema: false });
    await released("export hold: human self hand-off", { nativeExport: true, humanHandoff: true, sameAgent: true });

    // The cancelled native proof binds the run's own id, so write it afterwards.
    await db.execute(sql`
      update heartbeat_runs set result_json = jsonb_build_object('nativeCancellation', jsonb_build_object(
        'schema', 'paperclip.native-cancellation.v1', 'runId', id::text, 'scope', 'run', 'dispatchState', 'acknowledged',
        'beforeProviderTurn', true), 'cancellation', jsonb_build_object('initiator', jsonb_build_object('type', 'system'), 'source', 'shutdown'))
      where id in (select heartbeat_run_id from workspace_operations where issue_id = ${scenarios.find((s) => s.name.startsWith("released: stopped before"))!.issueId}::uuid and heartbeat_run_id is not null)`);

    // Native-run exception to the conversation boundary: the changed lookup is
    // read for each action created before the boundary.
    async function boundaryScenario(name: string, o: {
      runtime: "legacy" | "native"; key?: "runId" | "sourceRunId"; text?: (id: string) => string; foreignRun?: boolean;
      createdBeforeBoundary?: boolean; noRun?: boolean;
    }) {
      const issueId = await newIssue(name, { assignee: agentA, chatAgent: agentA });
      const boundaryAt = 50;
      const [comment] = await db.execute(sql`
        insert into issue_comments (company_id, issue_id, author_user_id, author_type, body, created_at, updated_at)
        values (${companyId}::uuid, ${issueId}::uuid, ${home.userId}, 'user', '/new', ${at(boundaryAt)}::timestamptz, ${at(boundaryAt)}::timestamptz)
        returning id`);
      await db.update(issues).set({ conversationBoundaryCommentId: comment!.id as string }).where(eq(issues.id, issueId));
      const runId = o.noRun ? randomUUID() : await newRun({
        company: o.foreignRun ? foreign.companyId : undefined, agent: o.foreignRun ? foreign.agent.id : agentA,
        issueId, runtime: o.runtime, minutes: 10,
      });
      const key = o.key ?? "runId";
      await newAction({
        issueId, cause: "native_provider_terminal_failed", ownerType: "agent",
        evidence: { [key]: (o.text ?? ((id: string) => id))(runId) },
        created: o.createdBeforeBoundary === false ? boundaryAt + 5 : 20, updated: o.createdBeforeBoundary === false ? boundaryAt + 5 : 20,
      });
    }
    await boundaryScenario("boundary: native run before reset", { runtime: "native" });
    await boundaryScenario("boundary: legacy run before reset", { runtime: "legacy" });
    await boundaryScenario("boundary: native run after reset", { runtime: "native", createdBeforeBoundary: false });
    await boundaryScenario("boundary: native sourceRunId only", { runtime: "native", key: "sourceRunId" });
    await boundaryScenario("boundary: native uppercase run id", { runtime: "native", text: (id) => id.toUpperCase() });
    await boundaryScenario("boundary: native invalid run id", { runtime: "native", text: () => "garbage" });
    await boundaryScenario("boundary: native run of another company", { runtime: "native", foreignRun: true });
    await boundaryScenario("boundary: nonexistent run", { runtime: "native", noRun: true });

    // Identical timestamps: ordering must fall back to the id.
    {
      const issueId = await newIssue("identical timestamps", { assignee: agentA });
      const run = await newRun({ issueId });
      for (let i = 0; i < 4; i += 1) {
        // One active action per task is a database rule; the others are resolved.
        await newAction({ issueId, status: i === 3 ? "active" : "resolved", cause: "legacy_execution_requires_reconciliation", ownerType: "board", evidence: { runId: run }, created: 30, updated: 30 });
      }
    }
    // Several protections on one task: an unsafe archive hold and a newer ordinary one.
    {
      const issueId = await newIssue("unsafe hold plus newer action", { assignee: agentB!.id });
      const run = await newRun({ issueId });
      await newAction({ issueId, evidence: { runId: run, workspaceRestoreFailure: "restore_unsafe_archive" }, created: 10 });
      await newAction({ issueId, status: "resolved", cause: "adapter_failed", ownerType: "agent", evidence: { runId: run }, created: 20 });
    }
    // Ownership blocker: a conversation run whose provider process is alive.
    {
      const issueId = await newIssue("ownership: live process", { assignee: agentA, chatAgent: agentA });
      await newRun({ issueId, status: "failed", pid: process.pid, result: { conversationContinuation: CONVERSATION_CONTINUATION_POLICY } });
      await newAction({ issueId, cause: "adapter_failed", ownerType: "agent", evidence: { runId: randomUUID() }, created: 5 });
    }
    {
      const issueId = await newIssue("ownership: dead process", { assignee: agentA, chatAgent: agentA });
      await newRun({ issueId, status: "failed", pid: 2_000_000_000, result: { conversationContinuation: CONVERSATION_CONTINUATION_POLICY } });
    }

    for (const [name, issueId] of [
      ["seeded long history", seeded.longIssueId], ["seeded short history", seeded.shortIssueId], ["seeded plain", seeded.plainIssueId],
      ["seeded no records", seeded.noRecordIssueId],
    ] as const) scenarios.push({ name, companyId, issueId });
    scenarios.push({ name: "foreign company issue", companyId: foreign.companyId, issueId: foreign.issue.id });
    scenarios.push({ name: "cross-company: foreign issue read as home company", companyId, issueId: foreign.issue.id });
    scenarios.push({ name: "cross-company: home issue read as foreign company", companyId: foreign.companyId, issueId: seeded.longIssueId });
    scenarios.push({ name: "missing issue", companyId, issueId: randomUUID() });
    scenarios.push({ name: "missing company", companyId: randomUUID(), issueId: seeded.longIssueId });
    scenarios.push({ name: "invalid issue id", companyId, issueId: "not-a-uuid" });
    scenarios.push({ name: "uppercase issue id", companyId, issueId: seeded.longIssueId.toUpperCase() });
    // Every other task of the seeded company.
    const others = await db.select({ id: issues.id, title: issues.title }).from(issues).where(eq(issues.companyId, companyId));
    for (const row of others) if (row.title.startsWith("Other ")) scenarios.push({ name: `seeded ${row.title}`, companyId, issueId: row.id });

    baseline = await loadBaselineBlocker(BASELINE!);
    const versions = { baseline: baseline.module, current } as const;

    // ---- verdicts
    const settle = async (run: () => Promise<unknown>) => {
      try {
        return { value: await run() ?? null };
      } catch (error) {
        const e = error as { code?: string; cause?: { code?: string; message?: string }; message?: string; name?: string };
        // The text of the failing statement differs by design; the database's code and message must not.
        return { error: { name: e.name, code: e.cause?.code ?? e.code ?? null, message: e.cause?.message ?? e.message?.split("\n")[0]?.replace(/^Failed query:.*$/, "") ?? null } };
      }
    };
    // An invalid or uppercase id has no row to hand to the detail option; the id-only read still runs.
    const rowFor = async (issueId: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(issueId)
      ? (await db.select().from(issues).where(eq(issues.id, issueId)))[0] : undefined;
    type Mode = { name: string; options: (row: Awaited<ReturnType<typeof rowFor>>) => Record<string, unknown> | undefined };
    const modes: Mode[] = [
      { name: "detail", options: (row) => row ? { issue: row } : undefined },
      { name: "general", options: () => undefined },
      { name: "recoveryHoldOnly", options: (row) => ({ ...(row ? { issue: row } : {}), recoveryHoldOnly: true }) },
      { name: "resetComment", options: (row) => ({ ...(row ? { issue: row } : {}), conversationResetCommentId: row?.conversationBoundaryCommentId ?? randomUUID() }) },
      { name: "resumingNativeRun", options: (row) => ({ ...(row ? { issue: row } : {}), resumingNativeRunId: randomUUID() }) },
    ];
    const rows: Array<Record<string, unknown>> = [];
    let differences = 0;
    for (const scenario of scenarios) {
      const row = await rowFor(scenario.issueId);
      for (const mode of modes) {
        const options = mode.options(row?.companyId === scenario.companyId ? row : undefined);
        const results: Record<string, unknown> = {};
        for (const [version, module] of Object.entries(versions)) {
          results[version] = await settle(() => module.getExecutionBlocker(db, scenario.companyId, scenario.issueId, options as never));
        }
        const same = json(results.baseline) === json(results.current);
        if (!same) differences += 1;
        rows.push({ scenario: scenario.name, mode: mode.name, same, baseline: results.baseline, current: results.current });
      }
      const ownership: Record<string, unknown> = {};
      for (const [version, module] of Object.entries(versions)) {
        ownership[version] = await settle(() => module.getExecutionOwnershipBlocker(db, scenario.companyId, scenario.issueId));
      }
      const same = json(ownership.baseline) === json(ownership.current);
      if (!same) differences += 1;
      rows.push({ scenario: scenario.name, mode: "ownership", same, baseline: ownership.baseline, current: ownership.current });
    }

    // ---- per-row SQL predicates over every recovery row of every company
    const predicateRows: Record<string, unknown[]> = {};
    for (const [version, module] of Object.entries(versions)) {
      predicateRows[version] = await db.execute(sql`
        select ${issueRecoveryActions.id} as id, ${issueRecoveryActions.sourceIssueId} as issue_id,
          (${module.restoreHoldReleasedForCurrentOwnerPredicate()})::text as released,
          (${module.nativeExecutionRecoveryActionPredicate()})::text as native,
          (${module.restoreHoldPredicate()})::text as hold,
          (${module.executionBlockerPredicate()})::text as blocker,
          (${module.executionReconciliationPredicate()})::text as reconciliation
        from ${issueRecoveryActions} order by ${issueRecoveryActions.id}`) as unknown as unknown[];
    }
    const predicateDifferences = (predicateRows.baseline as Array<Record<string, string>>).filter(
      (row, i) => json(row) !== json((predicateRows.current as Array<Record<string, string>>)[i]));
    const count = (key: string, value: string) => (predicateRows.current as Array<Record<string, string>>).filter((row) => row[key] === value).length;

    const nameByIssue = new Map(scenarios.map((s) => [s.issueId, s.name]));
    const perScenario = (predicateRows.current as Array<Record<string, string>>)
      .filter((row) => nameByIssue.has(row.issue_id!) && !nameByIssue.get(row.issue_id!)!.startsWith("seeded Other"))
      .map((row) => ({ scenario: nameByIssue.get(row.issue_id!), released: row.released, native: row.native, hold: row.hold, blocker: row.blocker, reconciliation: row.reconciliation }));

    const verdictCodes: Record<string, number> = {};
    for (const row of rows) {
      const current = row.current as { value?: { cause?: string; reason?: string } | null; error?: unknown };
      const label = current.error ? "error" : current.value ? `blocked:${current.value.cause}` : "none";
      verdictCodes[label] = (verdictCodes[label] ?? 0) + 1;
    }
    const summary = {
      scenarios: scenarios.length, comparisons: rows.length, verdictDifferences: differences,
      predicateRows: predicateRows.current!.length, predicateRowDifferences: predicateDifferences.length,
      predicateTrueCounts: { released: count("released", "true"), native: count("native", "true"), hold: count("hold", "true"), blocker: count("blocker", "true"), reconciliation: count("reconciliation", "true") },
      verdictCodes, baseline: BASELINE,
    };
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, "equivalence.json"), JSON.stringify({ summary, perScenario, rows, predicateDifferences }, null, 2));
      writeFileSync(join(OUT, "equivalence-summary.json"), JSON.stringify(summary, null, 2));
    }
    console.log(JSON.stringify(summary, null, 2));

    // Not vacuous: the matrix must reach both outcomes of each changed predicate and real blockers.
    expect(summary.predicateTrueCounts.released).toBeGreaterThan(0);
    expect(summary.predicateTrueCounts.native).toBeGreaterThan(0);
    expect((predicateRows.current as Array<Record<string, string>>).some((row) => row.released === "false")).toBe(true);
    expect(Object.keys(verdictCodes).some((code) => code.startsWith("blocked:"))).toBe(true);
    // Identical answers.
    expect(predicateDifferences).toEqual([]);
    expect(rows.filter((row) => !row.same)).toEqual([]);
  }, 30 * 60_000);
});
