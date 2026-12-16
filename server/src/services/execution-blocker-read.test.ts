import { randomBytes, randomUUID } from "node:crypto";
import { agents, companies, createDb, heartbeatRuns, issueComments, issueRecoveryActions, issues, type Db } from "@paperclipai/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "../__tests__/helpers/embedded-postgres.js";
import { EXECUTION_BLOCKER_PERSON_RETRY_ACTION, getExecutionBlocker, isRestoreHoldCandidateRecoveryAction } from "./execution-blocker.js";
import { loadBatchedRecoveryActions } from "./task-interruption-loaders.js";
import { EXECUTION_FINALIZATION_DEADLINE_MESSAGE } from "./execution-control-deadline.js";
import { createStatementCensus } from "../__tests__/helpers/statement-census.js";

const support = await getEmbeddedPostgresTestSupport();
describe.skipIf(!support.supported)("execution blocker PostgreSQL read projection", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  beforeAll(async () => {
    database = await startEmbeddedPostgresTestDatabase("execution-blocker-read-");
    db = createDb(database.connectionString);
  }, 60_000);
  afterAll(async () => { await db?.$client.end(); await database?.cleanup(); });

  async function fixture(patch: Partial<typeof heartbeatRuns.$inferInsert> = {}, extraEvidence: Record<string, unknown> = {}) {
    const companyId = randomUUID(), agentId = randomUUID(), issueId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Blocker fixture", issuePrefix: companyId.slice(0, 8) });
    await db.insert(agents).values({ id: agentId, companyId, name: "Blocker agent", adapterType: "process", status: "active" });
    await db.insert(issues).values({ id: issueId, companyId, title: "Blocker task", status: "blocked", assigneeAgentId: agentId });
    const payload = randomBytes(128 * 1024).toString("base64");
    const [run] = await db.insert(heartbeatRuns).values({ companyId, agentId, status: "failed", runtimeMode: "legacy",
      startedAt: new Date("2020-01-01T00:00:00Z"), finishedAt: new Date("2020-01-01T00:01:00Z"),
      errorCode: "adapter_failed", error: "Fixture failure", contextSnapshot: { issueId, prompt: payload },
      runnerProfileJson: { adapterDispatch: { adapterType: "paperclip_runner", adapterConfig: { instructions: payload } }, instructions: payload },
      stdoutExcerpt: payload, ...patch,
    }).returning();
    await db.insert(issueRecoveryActions).values({ companyId, sourceIssueId: issueId, kind: "active_run_watchdog",
      cause: "legacy_execution_requires_reconciliation", fingerprint: run.id, status: "active", nextAction: "Inspect the source run.",
      // A pure file-cleanup obligation never blocks (liveness-first). These
      // hold fixtures also carry an uncertain effect so they exercise repair.
      evidence: { runId: run.id, ...(extraEvidence.workspaceRestoreFailure ? { actionOutcome: "unknown" } : {}), ...extraEvidence } });
    return { companyId, agentId, issueId, run };
  }

  function recordRunReads(fullRows = false) {
    const reads: unknown[][] = [];
    const recorded = new Proxy(db, { get(target, key) {
      if (key !== "select") return Reflect.get(target, key);
      return (...fields: Parameters<Db["select"]>) => {
        const builder = target.select(...fields), from = builder.from.bind(builder);
        builder.from = ((...args: Parameters<typeof from>) => {
          const query = args[0] === heartbeatRuns && fullRows ? target.select().from(heartbeatRuns) : from(...args);
          if (args[0] === heartbeatRuns) {
            const execute = query.execute.bind(query);
            query.execute = async (...executeArgs: Parameters<typeof execute>) => {
              const rows = await execute(...executeArgs); reads.push(rows); return rows;
            };
          }
          return query;
        }) as typeof builder.from;
        return builder;
      };
    }});
    return { recorded, reads };
  }

  async function compare(f: Awaited<ReturnType<typeof fixture>>) {
    const baseline = recordRunReads(true), projected = recordRunReads();
    const expected = await getExecutionBlocker(baseline.recorded, f.companyId, f.issueId);
    const result = await getExecutionBlocker(projected.recorded, f.companyId, f.issueId);
    expect(expected).not.toBeNull();
    expect(result).toEqual(expected);
    expect(projected.reads).toHaveLength(baseline.reads.length);
    expect(projected.reads.flat()).toHaveLength(1);
    expect(Buffer.byteLength(JSON.stringify(projected.reads))).toBeLessThan(4096);
    expect(Buffer.byteLength(JSON.stringify(baseline.reads))).toBeGreaterThan(128 * 1024);
    return result;
  }

  it("reads a detail blocker in one action query plus ownership, including a saved Chat boundary", async () => {
    const f = await fixture();
    await db.delete(issueRecoveryActions).where(eq(issueRecoveryActions.sourceIssueId, f.issueId));
    const [comment] = await db.insert(issueComments).values({ companyId: f.companyId, issueId: f.issueId,
      authorType: "user", authorUserId: "fixture-person", body: "Boundary" }).returning();
    await db.update(issues).set({ conversationAgentId: f.agentId, conversationUserId: "fixture-person", conversationState: "waiting", conversationBoundaryCommentId: comment.id })
      .where(eq(issues.id, f.issueId));
    const [issue] = await db.select().from(issues).where(eq(issues.id, f.issueId));
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
    const census = createStatementCensus(db);
    try {
      const measured = await census.measure(async () => {
        expect(await getExecutionBlocker(db, f.companyId, f.issueId, { issue })).toBeNull();
      });
      // HOM-1560: the candidate selection runs in one short transaction that turns
      // JIT off for that statement only, so the count is the two queries plus
      // BEGIN, set_config and COMMIT. Nothing else may be added.
      expect(measured.statements).toBe(5);
      expect(measured.transactions).toBe(1);
    } finally { census.uninstall(); }
  });

  it("keeps restore priority and the native boundary exception when detail candidates are combined", async () => {
    const f = await fixture({}, { actionOutcome: "unknown", workspaceRestoreFailure: "restore_unsafe_archive" });
    const [hold] = await db.select().from(issueRecoveryActions).where(eq(issueRecoveryActions.sourceIssueId, f.issueId));
    // A resolved unsafe-file hold survives alongside the one active action.
    await db.update(issueRecoveryActions).set({ status: "resolved" }).where(eq(issueRecoveryActions.id, hold.id));
    const [comment] = await db.insert(issueComments).values({ companyId: f.companyId, issueId: f.issueId,
      authorType: "user", authorUserId: "fixture-person", body: "Boundary", createdAt: new Date("2030-01-01") }).returning();
    await db.update(issues).set({ conversationAgentId: f.agentId, conversationUserId: "fixture-person", conversationState: "waiting",
      conversationBoundaryCommentId: comment.id }).where(eq(issues.id, f.issueId));
    const [issue] = await db.select().from(issues).where(eq(issues.id, f.issueId));
    const [newer] = await db.insert(issueRecoveryActions).values({ companyId: f.companyId, sourceIssueId: f.issueId,
      kind: "active_run_watchdog", cause: "legacy_execution_requires_reconciliation", status: "active", fingerprint: randomUUID(),
      evidence: { runId: f.run.id }, nextAction: "Newer ordinary action", updatedAt: new Date("2031-01-01") }).returning();
    const compareProjection = async () => {
      const expected = await getExecutionBlocker(db, f.companyId, f.issueId);
      expect(await getExecutionBlocker(db, f.companyId, f.issueId, { issue })).toEqual(expected);
      return expected;
    };
    expect(await compareProjection()).toMatchObject({ recoveryActionId: hold.id, workspaceRepairRequired: true });
    await db.delete(issueRecoveryActions).where(eq(issueRecoveryActions.id, hold.id));
    expect(await compareProjection()).toBeNull();
    await db.update(heartbeatRuns).set({ runtimeMode: "native" }).where(eq(heartbeatRuns.id, f.run.id));
    expect(await compareProjection()).toMatchObject({ recoveryActionId: newer.id });
    await db.update(issues).set({ conversationBoundaryCommentId: randomUUID() }).where(eq(issues.id, f.issueId));
    const [missingBoundary] = await db.select().from(issues).where(eq(issues.id, f.issueId));
    expect(await getExecutionBlocker(db, f.companyId, f.issueId, { issue: missingBoundary }))
      .toEqual(await getExecutionBlocker(db, f.companyId, f.issueId));
  });

  it("does not block on an active agent-owned export action with a resume wake policy", async () => {
    const f = await fixture({ runtimeMode: "native", errorCode: "native_workspace_sync_out_unrecoverable" });
    await db.update(heartbeatRuns).set({ nativeIssueId: f.issueId,
      runnerProfileJson: { nativeWorkspaceSync: { state: "prepared" } },
    }).where(eq(heartbeatRuns.id, f.run.id));
    await db.update(issueRecoveryActions).set({ cause: "native_workspace_sync_out_unrecoverable", ownerType: "agent",
      wakePolicy: { kind: "resume_native_run", runId: f.run.id },
    }).where(eq(issueRecoveryActions.sourceIssueId, f.issueId));

    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
  });

  it.each(["cause_only", "own_unsafe_source", "foreign_unsafe_source"])(
    "requires scoped file evidence for a restore candidate: %s", async kind => {
      const f = await fixture(kind === "cause_only" ? {} : {
        resultJson: { workspaceRestoreFailure: "restore_unsafe_archive" },
      });
      if (kind === "foreign_unsafe_source") {
        const other = await fixture({ resultJson: { workspaceRestoreFailure: "restore_unsafe_archive" } });
        await db.update(issueRecoveryActions).set({ evidence: { runId: other.run.id } })
          .where(eq(issueRecoveryActions.sourceIssueId, f.issueId));
      }
      const [row] = await loadBatchedRecoveryActions(db, f.companyId, [f.issueId]);
      expect(row.hasScopedFileHold).toBe(kind === "own_unsafe_source");
      expect(isRestoreHoldCandidateRecoveryAction(row)).toBe(kind === "own_unsafe_source");
    },
  );

  it("starts independent hold and issue reads together", async () => {
    const f = await fixture();
    let release!: () => void, issueStarted!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { issueStarted = resolve; });
    let holdStarted = false;
    const recorded = new Proxy(db, { get(target, key) {
      if (key !== "select") return Reflect.get(target, key);
      return (...fields: Parameters<Db["select"]>) => {
        const builder = target.select(...fields), from = builder.from.bind(builder);
        builder.from = ((...args: Parameters<typeof from>) => {
          const query = from(...args), execute = query.execute.bind(query);
          query.execute = async (...executeArgs: Parameters<typeof execute>) => {
            if (args[0] === issues) { issueStarted(); await gate; }
            if (args[0] === issueRecoveryActions) holdStarted = true;
            return execute(...executeArgs);
          };
          return query;
        }) as typeof builder.from;
        return builder;
      };
    }});
    const pending = getExecutionBlocker(recorded, f.companyId, f.issueId);
    try {
      await started;
      await Promise.resolve();
      expect(holdStarted).toBe(true);
    } finally { release(); await pending; }
  });

  it.each(["recovery", "hold", "ownership", "continuation", "boundary", "reset"])(
    "preserves the blocker projection and scoped issue reuse (%s)", async kind => {
      const f = await fixture(kind === "ownership" || kind === "continuation" ? {
        status: "interrupted", errorCode: "process_lost", processPid: kind === "ownership" ? process.pid : null,
        runnerProfileJson: { adapterDispatch: { adapterType: "codex_local" } },
      } : {}, kind === "hold" ? { workspaceRestoreFailure: "restore_unsafe_archive" } : {});
      let resetId: string | undefined;
      if (["boundary", "reset"].includes(kind)) {
        const [comment] = await db.insert(issueComments).values({ companyId: f.companyId, issueId: f.issueId,
          authorType: "user", authorUserId: "fixture-person", body: kind === "reset" ? "/new" : "Boundary" }).returning();
        resetId = kind === "reset" ? comment.id : undefined;
        await db.update(issues).set({ conversationAgentId: f.agentId, conversationUserId: "fixture-person", conversationState: "waiting",
          ...(kind === "boundary" ? { conversationBoundaryCommentId: comment.id } : {}) }).where(eq(issues.id, f.issueId));
      }
      const [issue] = await db.select().from(issues).where(eq(issues.id, f.issueId));
      const expected = await getExecutionBlocker(db, f.companyId, f.issueId, { conversationResetCommentId: resetId });
      if (["continuation", "boundary", "reset"].includes(kind)) expect(expected).toBeNull();
      else expect(expected).toMatchObject({ cause: kind === "ownership" ? "execution_owner_active" : "legacy_execution_requires_reconciliation" });
      if (kind === "hold") expect(expected).toMatchObject({ workspaceRepairRequired: true, canRetry: false });
      expect(await getExecutionBlocker(db, f.companyId, f.issueId, { lockedIssue: issue, conversationResetCommentId: resetId })).toEqual(expected);
      expect(await getExecutionBlocker(db, f.companyId, f.issueId, { issue, conversationResetCommentId: resetId })).toEqual(expected);
      expect(await getExecutionBlocker(db, randomUUID(), f.issueId, { lockedIssue: issue })).toBeNull();
      expect(await getExecutionBlocker(db, randomUUID(), f.issueId, { issue })).toBeNull();
    },
  );

  it("preserves blocker and retry decisions without returning prompts, profiles, or output", async () => {
    const f = await fixture();
    expect(await compare(f)).toMatchObject({ runId: f.run.id, agentId: f.agentId, canRetry: true, canContinue: false });
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, f.run.id)))[0]).toEqual(f.run);
    expect(await getExecutionBlocker(db, randomUUID(), f.issueId)).toBeNull();
  });

  it("names Retry as the person's control, so an agent reading the blocker does not re-run the work", async () => {
    const f = await fixture();
    const blocker = await getExecutionBlocker(db, f.companyId, f.issueId);
    expect(blocker).toMatchObject({ canRetry: true });
    expect(blocker!.nextAction).toBe(`Inspect the source run. ${EXECUTION_BLOCKER_PERSON_RETRY_ACTION}`);
    expect(EXECUTION_BLOCKER_PERSON_RETRY_ACTION).toMatch(/^A person can use Retry on this task/);
    expect(EXECUTION_BLOCKER_PERSON_RETRY_ACTION).toContain("Agents cannot retry it for them.");
  });

  it("shows plain wording and Retry for a finalization deadline saved by the previous release", async () => {
    const previousReleaseText = "Inspect the failed run and verify its provider has stopped. Reconcile any uncertain external action before explicitly continuing this task.";
    const f = await fixture({ runtimeMode: "native", errorCode: "execution_finalization_deadline_exceeded",
      error: previousReleaseText, nextAction: previousReleaseText });
    await db.update(issueRecoveryActions).set({ cause: "execution_finalization_deadline_exceeded", ownerType: "board",
      nextAction: previousReleaseText }).where(eq(issueRecoveryActions.sourceIssueId, f.issueId));

    const blocker = await getExecutionBlocker(db, f.companyId, f.issueId);

    expect(blocker).toMatchObject({ canRetry: true, runError: EXECUTION_FINALIZATION_DEADLINE_MESSAGE,
      nextAction: `${EXECUTION_FINALIZATION_DEADLINE_MESSAGE} ${EXECUTION_BLOCKER_PERSON_RETRY_ACTION}` });
    expect(JSON.stringify(blocker)).not.toMatch(/Inspect the failed run|verify its provider|Reconcile any uncertain/);
  });

  it("retains the claimed adapter and startup receipts for a cancelled pre-provider run", async () => {
    const f = await fixture({ status: "cancelled", startedAt: null, errorCode: "operator_interrupted",
      resultJson: { startupCancellation: { beforeNativeSelection: true }, startupPreparationSettledAt: "2020-01-01T00:01:00Z" } });
    expect(await compare(f)).toMatchObject({ canRetry: true, canContinue: false });
    await db.update(heartbeatRuns).set({ processPid: 424242 }).where(eq(heartbeatRuns.id, f.run.id));
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toMatchObject({ canRetry: false });
  });

  it.each(["valid", "number", "missing"])("preserves typed pre-dispatch interaction evidence (%s)", async kind => {
    const context = { source: "connection_intent.resolved", connectionIntentResolution: "existing_connection",
      interactionKind: "connection_intent", interactionStatus: "expired", mutation: "interaction",
      ...(kind === "missing" ? {} : { interactionId: kind === "valid" ? randomUUID() : 42 }) };
    const f = await fixture({ status: "cancelled", errorCode: "issue_waiting_for_response", contextSnapshot: context,
      resultJson: { stopReason: "issue_waiting_for_response", timeoutSource: "stale_queued_run_gate",
        preDispatchResponseWait: { version: 1, providerWorkStarted: false } } });
    expect(await compare(f)).toMatchObject({ canRetry: kind === "valid" });
  });

  it.each([true, false])("preserves native no-workspace evidence and cwd presence (%s)", async hasCwd => {
    const f = await fixture({ runtimeMode: "native", driverKind: "grok_bot_mcp" }, {
      workspaceRestoreFailure: "restore_unsafe_archive",
      workspaceRestoreRecovery: { schema: "paperclip.workspace-restore-recovery.v1", leaseIds: [] },
    });
    const input = { schema: "paperclip.native-execution-input.v6",
      binding: { runId: f.run.id, companyId: f.companyId, agentId: f.agentId, issueId: f.issueId },
      provider: { kind: "grok_bot" }, workspace: { access: "none", ...(hasCwd ? { cwd: null } : {}) },
      task: { description: randomBytes(128 * 1024).toString("base64") },
      runtimeContext: { instructions: randomBytes(128 * 1024).toString("base64") } };
    await db.update(heartbeatRuns).set({ nativeIssueId: f.issueId,
      runnerProfileJson: { ...f.run.runnerProfileJson, nativeExecutionInput: input } }).where(eq(heartbeatRuns.id, f.run.id));
    expect(await compare(f)).toMatchObject({ workspaceRepairRequired: !hasCwd, canRetry: false });
    const [stored] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, f.run.id));
    expect(stored.runnerProfileJson?.nativeExecutionInput).toEqual(input);
  });

  it.each(["run", "company", "agent", "issue", "provider", "schema", "access", "workspace", "binding", "missing_binding",
    "null_input", "array_input", "scalar_input", "number_input"])(
    "does not relax native workspace recovery for invalid input (%s)", async kind => {
      const f = await fixture({ runtimeMode: "native", driverKind: "grok_bot_mcp" }, {
        workspaceRestoreFailure: "restore_unsafe_archive",
        workspaceRestoreRecovery: { schema: "paperclip.workspace-restore-recovery.v1", leaseIds: [] },
      });
      const input: Record<string, unknown> = {
        schema: "paperclip.native-execution-input.v6",
        binding: { runId: f.run.id, companyId: f.companyId, agentId: f.agentId, issueId: f.issueId },
        provider: { kind: "grok_bot" }, workspace: { access: "none", cwd: null },
        task: { description: randomBytes(128 * 1024).toString("base64") },
      };
      const binding = input.binding as Record<string, unknown>;
      if (kind === "run") binding.runId = randomUUID();
      if (kind === "company") binding.companyId = randomUUID();
      if (kind === "agent") binding.agentId = randomUUID();
      if (kind === "issue") binding.issueId = randomUUID();
      if (kind === "provider") input.provider = { kind: "codex" };
      if (kind === "schema") input.schema = "unsupported";
      if (kind === "access") input.workspace = { cwd: null };
      if (kind === "workspace") input.workspace = "none";
      if (kind === "binding") input.binding = [];
      if (kind === "missing_binding") delete input.binding;
      const selectedInput = kind === "null_input" ? null : kind === "array_input" ? []
        : kind === "scalar_input" ? "input" : kind === "number_input" ? 42 : input;
      await db.update(heartbeatRuns).set({ nativeIssueId: f.issueId,
        runnerProfileJson: { ...f.run.runnerProfileJson, nativeExecutionInput: selectedInput } }).where(eq(heartbeatRuns.id, f.run.id));
      expect(await compare(f)).toMatchObject({ workspaceRepairRequired: true, canRetry: false });
      expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, f.run.id)))[0].runnerProfileJson?.nativeExecutionInput).toEqual(selectedInput);
    },
  );

  it.each([null, [], "scalar", 42, { issueId: 42, taskId: false }].map(context => ({ context })))("preserves decisions for malformed context $context", async ({ context }) => {
    const f = await fixture({ contextSnapshot: context as Record<string, unknown> | null });
    expect(await compare(f)).toMatchObject({ canRetry: true });
  });
});
