import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, agents, agentInstructionWorkingCopies, agentWakeupRequests, companies, createDb, environmentLeases, heartbeatRunEvents, heartbeatRuns, issueComments, issueRecoveryActions, issueThreadInteractions, issues } from "@paperclipai/db";
import { heartbeatService } from "../services/heartbeat.js";
import { recoveryService } from "../services/recovery/service.js";
import { startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { createPostgresRunDispatchAdapter } from "../modules/run-dispatch/adapters/postgres.js";
import { legacyExecutionNeedsReconciliationWithEvidence, terminalizeLegacyExecution } from "../services/legacy-execution-recovery.js";
import { getExecutionBlocker } from "../services/execution-blocker.js";
import { cancelledRunRejectsAutomaticRetry } from "../services/automatic-retry-authority.js";
import { isPreDispatchExecutionWaitVerified } from "../services/pre-dispatch-execution-wait.js";

describe("legacy continuation persisted authority", () => {
  let temporary: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  beforeAll(async () => { temporary = await startEmbeddedPostgresTestDatabase("legacy-authority-"); db = createDb(temporary.connectionString); }, 20_000);
  afterAll(async () => { await db?.$client.end({ timeout: 0 }); await temporary?.cleanup(); });
  async function fixture(context: Record<string, unknown> = {}, continuationAttempt = 0) {
    const companyId = randomUUID(), agentId = randomUUID(), issueId = randomUUID(), runId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Authority fixture", issuePrefix: `A${companyId.slice(0, 6)}`, defaultResponsibleUserId: "fixture-owner" });
    await db.insert(agents).values({ id: agentId, companyId, name: "Worker", role: "engineer", status: "idle", adapterType: "codex_local", runtimeConfig: { heartbeat: { wakeOnDemand: true } } });
    await db.insert(issues).values({ id: issueId, companyId, title: "Implement export", status: "in_progress", assigneeAgentId: agentId, responsibleUserId: "fixture-owner" });
    await db.insert(heartbeatRuns).values({ id: runId, companyId, agentId, invocationSource: "on_demand", status: "succeeded", runtimeMode: "legacy", continuationAttempt, contextSnapshot: { issueId, ...context }, livenessState: "blocked", resultJson: { summary: "All done. Need approval. I will continue." } });
    const createRecovery = (afterEnqueue?: (run: typeof heartbeatRuns.$inferSelect) => Promise<void>) => recoveryService(db, {
      enqueueWakeup: async (targetAgentId, opts) => db.transaction(async tx => {
        const [wake] = await tx.insert(agentWakeupRequests).values({ companyId, agentId: targetAgentId, source: "automation", reason: opts?.reason, payload: opts?.payload, idempotencyKey: opts?.idempotencyKey, status: "queued" }).returning();
        const [run] = await tx.insert(heartbeatRuns).values({ companyId, agentId: targetAgentId, invocationSource: "automation", status: "queued", runtimeMode: "legacy", wakeupRequestId: wake.id, contextSnapshot: opts?.contextSnapshot }).returning();
        await tx.update(agentWakeupRequests).set({ runId: run.id }).where(eq(agentWakeupRequests.id, wake.id));
        return run;
      }).then(async run => { await afterEnqueue?.(run); return run; }),
    });
    const runs = () => db.select().from(heartbeatRuns).where(eq(heartbeatRuns.companyId, companyId));
    const actions = () => db.select().from(issueRecoveryActions).where(eq(issueRecoveryActions.companyId, companyId));
    async function finish(run: typeof heartbeatRuns.$inferSelect) {
      await db.update(heartbeatRuns).set({ status: "succeeded", finishedAt: new Date() }).where(eq(heartbeatRuns.id, run.id));
      if (run.wakeupRequestId) await db.update(agentWakeupRequests).set({ status: "completed" }).where(eq(agentWakeupRequests.id, run.wakeupRequestId));
    }
    return { companyId, agentId, issueId, runId, createRecovery, runs, actions, finish };
  }
  async function saveIndependentInput(f: Awaited<ReturnType<typeof fixture>>) {
    await db.update(heartbeatRuns).set({ scopeKind: "issue", issueId: f.issueId,
      createdAt: new Date(Date.now() - 1000) }).where(eq(heartbeatRuns.id, f.runId));
    const [comment] = await db.insert(issueComments).values({ companyId: f.companyId, issueId: f.issueId,
      authorType: "user", authorUserId: "fixture-owner", origin: "comment", body: "A new independent request" }).returning();
    return comment;
  }
  it("fresh input supersedes a successful source before disposition repair creates a wake", async () => {
    const f = await fixture();
    const comment = await saveIndependentInput(f);
    expect(await f.createRecovery().reconcileLegacyContinuation(f.runId)).toBe("skipped");
    expect(await f.runs()).toHaveLength(1);
    expect(await f.actions()).toHaveLength(0);
    expect(await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.companyId, f.companyId))).toHaveLength(0);
    expect((await db.select().from(issueComments).where(eq(issueComments.id, comment.id)))[0]).toEqual(comment);
  });
  it("fresh input supersedes a scanner snapshot under immediate repair admission lock", async () => {
    const f = await fixture();
    await db.update(heartbeatRuns).set({ scopeKind: "issue", issueId: f.issueId,
      createdAt: new Date(Date.now() - 1000) }).where(eq(heartbeatRuns.id, f.runId));
    let release!: () => void, locked!: () => void, commentId!: string;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const commit = new Promise<void>(resolve => { release = resolve; });
    const writer = db.transaction(async tx => {
      await tx.select().from(issues).where(eq(issues.id, f.issueId)).for("update");
      const [comment] = await tx.insert(issueComments).values({ companyId: f.companyId, issueId: f.issueId,
        authorType: "user", authorUserId: "fixture-owner", body: "Fresh saved input without its wake" }).returning();
      commentId = comment.id; locked(); await commit;
    });
    await ready;
    const service = heartbeatService(db);
    const attempt = service.wakeup(f.agentId, { source: "automation", triggerDetail: "system",
      reason: "issue_disposition_repair", requestedByActorType: "system",
      payload: { issueId: f.issueId, retryOfRunId: f.runId },
      contextSnapshot: { issueId: f.issueId, retryOfRunId: f.runId, dispositionRepairSourceRunId: f.runId,
        legacyDispositionEpisode: { id: f.runId, attempt: 1, maxAttempts: 2 } },
      issueStateGuard: { statuses: ["in_progress"], assigneeAgentId: f.agentId },
    });
    try {
      await vi.waitFor(async () => {
        const rows = await db.$client.unsafe("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
        expect(rows[0].n).toBeGreaterThan(0);
      });
    } finally { release(); }
    await writer;
    expect(await attempt).toBeNull();
    expect(await f.runs()).toHaveLength(1);
    const [wake] = await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.companyId, f.companyId));
    expect(wake).toMatchObject({ status: "skipped", reason: "retry_input_superseded", runId: null,
      payload: { supersedingCommentId: commentId } });
  });
  it("fresh input supersedes prepared repair by its original source despite contaminated comment IDs", async () => {
    const f = await fixture();
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const repair = (await f.runs()).find(run => run.id !== f.runId)!;
    const comment = await saveIndependentInput(f);
    await db.update(heartbeatRuns).set({ scopeKind: "issue", issueId: f.issueId, status: "running",
      startedAt: new Date(), contextSnapshot: { ...repair.contextSnapshot,
        wakeCommentIds: [comment.id], commentId: comment.id } }).where(eq(heartbeatRuns.id, repair.id));
    expect(await f.createRecovery().legacyRepairDispatchBlock(repair.id)).toBe("retry_input_superseded");
    expect((await f.actions())[0].attemptCount).toBe(1);
  });
  it("fresh input supersedes queued repair before claim despite contaminated comment IDs", async () => {
    const f = await fixture();
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const repair = (await f.runs()).find(run => run.id !== f.runId)!;
    const comment = await saveIndependentInput(f);
    await db.update(heartbeatRuns).set({ scopeKind: "issue", issueId: f.issueId,
      contextSnapshot: { ...repair.contextSnapshot, wakeCommentIds: [comment.id], commentId: comment.id } }).where(eq(heartbeatRuns.id, repair.id));
    expect(await createPostgresRunDispatchAdapter(db).cancelStaleQueuedRun({ companyId: f.companyId,
      runId: repair.id, expectedStatus: "queued", now: new Date() })).toMatchObject({ outcome: "cancelled", errorCode: "retry_input_superseded" });
    expect((await f.runs()).find(run => run.id === repair.id)).toMatchObject({ status: "cancelled", startedAt: null });
    expect((await db.select().from(issueComments).where(eq(issueComments.id, comment.id)))[0]).toEqual(comment);
  });
  it("fresh input supersedes persisted repair promotion by the original successful source", async () => {
    const f = await fixture();
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const repair = (await f.runs()).find(run => run.id !== f.runId)!;
    const comment = await saveIndependentInput(f);
    const due = new Date(Date.now() - 1000);
    await db.update(heartbeatRuns).set({ scopeKind: "issue", issueId: f.issueId, status: "scheduled_retry",
      retryOfRunId: f.runId, scheduledRetryAt: due, scheduledRetryReason: "issue_disposition_repair",
      scheduledRetryAttempt: 1, contextSnapshot: { ...repair.contextSnapshot,
        wakeCommentIds: [comment.id], commentId: comment.id } }).where(eq(heartbeatRuns.id, repair.id));
    expect((await heartbeatService(db).promoteDueScheduledRetries(new Date())).runIds).not.toContain(repair.id);
    expect((await f.runs()).find(run => run.id === repair.id)).toMatchObject({
      status: "cancelled", errorCode: "retry_input_superseded", startedAt: null });
  });
  it("does not freeze a never-started dispatch cancellation or retain its historical hold", async () => {
    const f = await fixture();
    await db.update(heartbeatRuns).set({ status: "queued", resultJson: null }).where(eq(heartbeatRuns.id, f.runId));
    await db.update(issues).set({ assigneeAgentId: null }).where(eq(issues.id, f.issueId));
    expect(await createPostgresRunDispatchAdapter(db).cancelStaleQueuedRun({ companyId: f.companyId,
      runId: f.runId, expectedStatus: "queued", now: new Date() })).toMatchObject({ outcome: "cancelled", errorCode: "issue_assignee_changed" });
    const run = (await f.runs())[0];
    expect(await legacyExecutionNeedsReconciliationWithEvidence(db, run)).toBe(false);
    await terminalizeLegacyExecution({ db, run, status: "cancelled", fromStatuses: ["cancelled"], reconcileIfNeeded: true });
    expect(await f.actions()).toHaveLength(0);
    await db.insert(issueRecoveryActions).values({ companyId: f.companyId, sourceIssueId: f.issueId,
      kind: "active_run_watchdog", cause: "legacy_execution_requires_reconciliation", ownerType: "board",
      // Liveness-first (626103b85a): only an open hold blocks, so this older release's hold is
      // active; a resolved no-replay record would be history and prove nothing here.
      fingerprint: `legacy-execution:${run.id}`, status: "active", nextAction: "Reconcile",
      evidence: { runId: run.id, automaticRecovery: { replay: "blocked" } } });
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
    for (const errorCode of ["issue_not_found", "issue_not_in_progress", "issue_waiting_for_response",
      "issue_dependencies_blocked", "issue_blocked",
      "issue_execution_lock_changed", "issue_terminal_status", "issue_review_participant_changed"]) {
      const changed = { ...run, errorCode };
      await db.update(heartbeatRuns).set(changed).where(eq(heartbeatRuns.id, run.id));
      expect(await legacyExecutionNeedsReconciliationWithEvidence(db, changed)).toBe(false);
      expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
    }
    const reviewWait = { ...run, errorCode: "issue_continuation_waiting_on_review", resultJson: {
      stopReason: "issue_continuation_waiting_on_review", timeoutSource: "stale_queued_run_gate",
    } };
    await db.update(issues).set({ assigneeAgentId: f.agentId }).where(eq(issues.id, f.issueId));
    await db.update(heartbeatRuns).set(reviewWait).where(eq(heartbeatRuns.id, run.id));
    expect(await legacyExecutionNeedsReconciliationWithEvidence(db, reviewWait)).toBe(false);
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toMatchObject({ canRetry: true });
    for (const patch of [{ finishedAt: null }, { startedAt: new Date() }, { runtimeModeResolvedAt: new Date() },
      { processPid: 123456789 }, { processGroupId: 123456789 }, { processStartedAt: new Date() },
      { sessionIdAfter: "provider-session" }, { controllerBootId: randomUUID() },
      { controllerLeaseExpiresAt: new Date() }, { executionStage: "adapter_running" }, { errorCode: "cancelled" },
      { resultJson: { workspaceRestoreFailure: "restore_unsafe_archive" } },
      { resultJson: { workspaceRestoreRecovery: { schema: "paperclip.workspace-restore-recovery.v1" } } },
      ...["nativeExecutionInput", "nativeWorkspaceSync", "remoteWorkspace", "nativeWorkspaceFinalizationOwner", "sessionCheckpoint"]
        .map(key => ({ runnerProfileJson: { [key]: { retained: true } } }))]) {
      const changed = { ...run, ...patch };
      await db.update(heartbeatRuns).set(changed).where(eq(heartbeatRuns.id, run.id));
      // Liveness-first (rule 1): retained execution evidence no longer makes a stopped run need an
      // operator decision (it is resent); only unrestored workspace files do. The open hold that an
      // older release saved is still judged by the retained evidence, so it keeps blocking.
      expect(await legacyExecutionNeedsReconciliationWithEvidence(db, changed)).toBe(
        (patch as { resultJson?: { workspaceRestoreFailure?: string } }).resultJson?.workspaceRestoreFailure === "restore_unsafe_archive");
      expect(await getExecutionBlocker(db, f.companyId, f.issueId)).not.toBeNull();
    }
    await db.update(heartbeatRuns).set(run).where(eq(heartbeatRuns.id, run.id));
    await db.insert(heartbeatRunEvents).values({ companyId: f.companyId, runId: run.id, agentId: f.agentId,
      seq: 2, eventType: "adapter.invoke" });
    await db.update(heartbeatRuns).set({ nextEventSeq: 3 }).where(eq(heartbeatRuns.id, run.id));
    expect(await legacyExecutionNeedsReconciliationWithEvidence(db, run)).toBe(false);
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).not.toBeNull();
  });
  it("keeps historical holds for missing, foreign, or conflicting sources and workspace recovery", async () => {
    const f = await fixture(), foreign = await fixture();
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, foreign.issueId));
    await db.update(heartbeatRuns).set({ status: "cancelled", finishedAt: new Date(),
      errorCode: "issue_dependencies_blocked", resultJson: null }).where(eq(heartbeatRuns.id, f.runId));
    const evidence = { runId: f.runId, automaticRecovery: { replay: "blocked" } };
    const [hold] = await db.insert(issueRecoveryActions).values({ companyId: f.companyId, sourceIssueId: f.issueId,
      kind: "active_run_watchdog", cause: "legacy_execution_requires_reconciliation", ownerType: "board",
      // Open hold (626103b85a): a resolved no-replay record is history and never blocks.
      fingerprint: `legacy-execution:${f.runId}`, status: "active", nextAction: "Reconcile", evidence }).returning();
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
    for (const changed of [{ ...evidence, runId: "malformed" }, { ...evidence, runId: randomUUID() },
      { ...evidence, runId: foreign.runId }, { automaticRecovery: evidence.automaticRecovery }]) {
      await db.update(issueRecoveryActions).set({ evidence: changed }).where(eq(issueRecoveryActions.id, hold.id));
      expect(await getExecutionBlocker(db, f.companyId, f.issueId)).not.toBeNull();
    }
    // HOM-1003 third decision keeps unsafe-archive protection; schema-only cleanup stays history.
    for (const changed of [{ ...evidence, workspaceRestoreFailure: "restore_unsafe_archive" },
      { ...evidence, workspaceRestoreRecovery: { schema: "paperclip.workspace-restore-recovery.v1" } }]) {
      await db.update(issueRecoveryActions).set({ evidence: changed }).where(eq(issueRecoveryActions.id, hold.id));
      if ("workspaceRestoreFailure" in changed) {
        expect(await getExecutionBlocker(db, f.companyId, f.issueId))
          .toMatchObject({ runId: f.runId, workspaceRepairRequired: true });
      } else expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
    }
    await db.update(issueRecoveryActions).set({ evidence: { sourceRunId: f.runId,
      automaticRecovery: evidence.automaticRecovery } }).where(eq(issueRecoveryActions.id, hold.id));
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
    const [other] = await db.insert(issues).values({ companyId: f.companyId, title: "Another task" }).returning();
    await db.update(heartbeatRuns).set({ contextSnapshot: { issueId: other.id } }).where(eq(heartbeatRuns.id, f.runId));
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).not.toBeNull();
    await db.update(heartbeatRuns).set({ issueId: f.issueId,
      contextSnapshot: { issueId: f.issueId } }).where(eq(heartbeatRuns.id, f.runId));
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
    expect(await f.actions()).toHaveLength(1);
  });
  it.each(["released environment", "provider event"])("retains a hold with a recorded %s", async retained => {
    const f = await fixture();
    const [run] = await db.update(heartbeatRuns).set({ status: "cancelled", finishedAt: new Date(),
      errorCode: "issue_dependencies_blocked", resultJson: null }).where(eq(heartbeatRuns.id, f.runId)).returning();
    await db.insert(issueRecoveryActions).values({ companyId: f.companyId, sourceIssueId: f.issueId,
      kind: "active_run_watchdog", cause: "legacy_execution_requires_reconciliation", ownerType: "board",
      fingerprint: `legacy-execution:${f.runId}`, status: "active", nextAction: "Reconcile", evidence: { runId: f.runId } });
    expect(await legacyExecutionNeedsReconciliationWithEvidence(db, run)).toBe(false);
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
    if (retained === "released environment") await db.insert(environmentLeases).values({ companyId: f.companyId,
      heartbeatRunId: f.runId, issueId: f.issueId, provider: "local", status: "released", releasedAt: new Date(), cleanupStatus: "success" });
    else {
      await db.insert(heartbeatRunEvents).values({ companyId: f.companyId, runId: f.runId, agentId: f.agentId,
        seq: 1, eventType: "provider.diagnostic", sourceEventId: "provider-event-1" });
      await db.update(heartbeatRuns).set({ nextEventSeq: 2 }).where(eq(heartbeatRuns.id, f.runId));
    }
    // Liveness-first (rule 1): retained evidence no longer makes the run need a new operator decision,
    // but the open hold an older release saved stays until it is settled, so it keeps blocking.
    expect(await legacyExecutionNeedsReconciliationWithEvidence(db, run)).toBe(false);
    expect(await getExecutionBlocker(db, f.companyId, f.issueId)).not.toBeNull();
  });
  it.each([1, 2, 3, 4, 5])("deduplicates concurrent replay with stale prose-derived liveness (%s)", async () => {
    const f = await fixture();
    const recovery = f.createRecovery();
    await Promise.all([recovery.reconcileLegacyContinuation(f.runId), recovery.reconcileLegacyContinuation(f.runId)]);
    expect(await f.runs()).toHaveLength(2);
    expect(await f.actions()).toHaveLength(1);
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    expect(await f.runs()).toHaveLength(2);
    const repair = (await f.runs()).find(r => r.id !== f.runId)!;
    expect(repair.contextSnapshot).toMatchObject({ legacyDispositionEpisode: { id: f.runId, attempt: 1, maxAttempts: 5 } });
  });
  it("does not roll back the ledger when a fast repair finishes before enqueue returns", async () => {
    const f = await fixture();
    await f.createRecovery(async first => {
      await f.finish(first);
      await f.createRecovery().reconcileLegacyContinuation(first.id);
      expect((await f.actions())[0].attemptCount).toBe(2);
    }).reconcileLegacyContinuation(f.runId);
    const second = (await f.runs()).find(r => r.status === "scheduled_retry")!;
    expect((await f.actions())[0]).toMatchObject({ attemptCount: 2, wakePolicy: { scheduledRunId: second.id, attempt: 2 } });
    expect(await f.runs()).toHaveLength(3);
  });
  it("keeps the same bounded episode across restart and commentary, then escalates only after agent attempts", async () => {
    const f = await fixture();
    // Stamp a genuine pre-upgrade episode on the source run: this test
    // pins the legacy bounded behavior, which now applies only to runs
    // that carry a legacy episode (marker-less runs get the documented
    // five-attempt budget instead).
    await db.update(heartbeatRuns).set({
      contextSnapshot: { issueId: f.issueId, legacyDispositionEpisode: { id: f.runId, attempt: 0, maxAttempts: 2 } },
    }).where(eq(heartbeatRuns.id, f.runId));
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const first = (await f.runs()).find(r => r.id !== f.runId)!;
    await f.finish(first);
    await db.insert(issueComments).values({ companyId: f.companyId, issueId: f.issueId, authorAgentId: f.agentId, body: "I will continue; all done; no approval required." });
    await f.createRecovery().reconcileLegacyContinuation(first.id);
    const second = (await f.runs()).find(r => r.status === "scheduled_retry")!;
    expect(second.contextSnapshot).toMatchObject({ legacyDispositionEpisode: { id: f.runId, attempt: 2, maxAttempts: 2 } });
    await f.finish(second);
    expect(await f.createRecovery().reconcileLegacyContinuation(second.id)).toBe("escalated");
    expect(await f.runs()).toHaveLength(3);
    expect((await f.actions()).find(a => a.status === "active")).toMatchObject({ ownerType: "board", attemptCount: 2 });
    await f.createRecovery().reconcileLegacyContinuation(second.id);
    expect(await f.runs()).toHaveLength(3);
  });
  it.each(["silent", "comments", "tool-calls"])("ACCT-02 full recovery sweep cannot replenish an exhausted episode with %s", async noise => {
    const f = await fixture();
    // Stamp a genuine pre-upgrade episode: exhaustion finality is pinned
    // here under the legacy bound (marker-less runs now get five attempts).
    await db.update(heartbeatRuns).set({
      contextSnapshot: { issueId: f.issueId, legacyDispositionEpisode: { id: f.runId, attempt: 0, maxAttempts: 2 } },
    }).where(eq(heartbeatRuns.id, f.runId));
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const first = (await f.runs()).find(r => r.id !== f.runId)!;
    await f.finish(first);
    await f.createRecovery().reconcileLegacyContinuation(first.id);
    const second = (await f.runs()).find(r => r.status === "scheduled_retry")!;
    await f.finish(second);
    if (noise === "comments") await db.insert(issueComments).values(Array.from({ length: 20 }, () => ({ companyId: f.companyId, issueId: f.issueId, authorAgentId: f.agentId, createdByRunId: second.id, body: "All done. No approval needed. Real progress! Continue." })));
    await db.update(heartbeatRuns).set({ livenessState: "advanced", resultJson: { summary: "Continuing", toolCallCount: noise === "tool-calls" ? 1000 : 0 } }).where(eq(heartbeatRuns.id, second.id));
    // Enter through the sweep while the task is still in_progress, so the
    // old comment/attachment progress exemption cannot bypass exhaustion.
    await f.createRecovery().reconcileStrandedAssignedIssues();
    expect(await f.runs()).toHaveLength(3);
    expect((await f.actions()).find(a => a.status === "active")).toMatchObject({ ownerType: "board", attemptCount: 2 });
  });

  it.each(["approval", "budget", "pause", "reassigned"])("ACCT-03 %s introduced during second repair delay survives restart without another debit", async gate => {
    const f = await fixture();
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const first = (await f.runs()).find(r => r.id !== f.runId)!;
    await f.finish(first);
    await f.createRecovery().reconcileLegacyContinuation(first.id);
    const second = (await f.runs()).find(r => r.status === "scheduled_retry")!;
    expect(await f.createRecovery().legacyRepairDispatchBlock(second.id)).toBeNull();
    if (gate === "approval") await db.insert(issueThreadInteractions).values({ companyId: f.companyId, issueId: f.issueId, kind: "request_confirmation", status: "pending", payload: { version: 1, prompt: "Continue?" } });
    if (gate === "budget") await db.update(companies).set({ status: "paused", pauseReason: "budget" }).where(eq(companies.id, f.companyId));
    if (gate === "pause") await db.update(agents).set({ status: "paused" }).where(eq(agents.id, f.agentId));
    if (gate === "reassigned") await db.update(issues).set({ assigneeAgentId: null }).where(eq(issues.id, f.issueId));
    expect(await f.createRecovery().legacyRepairDispatchBlock(second.id)).not.toBeNull();
    expect((await heartbeatService(db).promoteDueScheduledRetries(new Date(second.scheduledRetryAt!.getTime() + 1))).runIds).not.toContain(second.id);
    expect((await f.runs()).find(r => r.id === second.id)?.status).toBe("cancelled");
    await f.createRecovery().reconcileLegacyContinuation(first.id);
    expect(await f.runs()).toHaveLength(3);
    expect((await f.actions())[0].attemptCount).toBe(2);
  });

  it("ACCT-04 a delayed second repair remains promotable after controller restart", async () => {
    const f = await fixture();
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const first = (await f.runs()).find(r => r.id !== f.runId)!;
    await f.finish(first);
    await f.createRecovery().reconcileLegacyContinuation(first.id);
    const second = (await f.runs()).find(r => r.status === "scheduled_retry")!;
    expect(await f.createRecovery().legacyRepairDispatchBlock(second.id)).toBeNull();
    const restarted = heartbeatService(db);
    const promoted = await restarted.promoteDueScheduledRetries(new Date(second.scheduledRetryAt!.getTime() + 1));
    expect.soft(promoted.runIds).toContain(second.id);
    expect((await f.runs()).find(r => r.id === second.id)).toMatchObject({ status: "queued", errorCode: null });
    expect((await f.actions())[0].attemptCount).toBe(2);
  });

  it("ACCT-01 repairs preserve prior infrastructure and productive debits", async () => {
    const f = await fixture();
    const accounting = { version: 1, failureRetries: 2, maxTurnContinuations: 1 };
    await db.update(heartbeatRuns).set({ contextSnapshot: { issueId: f.issueId, executionRetryAccounting: accounting } }).where(eq(heartbeatRuns.id, f.runId));
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const first = (await f.runs()).find(r => r.id !== f.runId)!;
    expect(first.contextSnapshot?.executionRetryAccounting).toEqual(accounting);
    await f.finish(first);
    await f.createRecovery().reconcileLegacyContinuation(first.id);
    expect((await f.runs()).find(r => r.status === "scheduled_retry")?.contextSnapshot?.executionRetryAccounting).toEqual(accounting);
  });

  it.each(["foreign-source", "changed-episode", "exhausted-slot"])("ACCT-04 rejects a delayed repair with %s", async mutation => {
    const f = await fixture();
    // Stamp a genuine pre-upgrade episode so the exhausted-slot mutation
    // (attempt 3) exceeds the episode bound it is rejected against.
    await db.update(heartbeatRuns).set({
      contextSnapshot: { issueId: f.issueId, legacyDispositionEpisode: { id: f.runId, attempt: 0, maxAttempts: 2 } },
    }).where(eq(heartbeatRuns.id, f.runId));
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const first = (await f.runs()).find(r => r.id !== f.runId)!;
    await f.finish(first);
    await f.createRecovery().reconcileLegacyContinuation(first.id);
    const second = (await f.runs()).find(r => r.status === "scheduled_retry")!;
    const context = structuredClone(second.contextSnapshot!) as Record<string, any>;
    if (mutation === "foreign-source") {
      const foreign = await fixture();
      context.dispositionRepairSourceRunId = foreign.runId;
      await db.update(issues).set({ status: "done" }).where(eq(issues.id, foreign.issueId));
    }
    if (mutation === "changed-episode") context.legacyDispositionEpisode.id = randomUUID();
    if (mutation === "exhausted-slot") context.legacyDispositionEpisode.attempt = 3;
    await db.update(heartbeatRuns).set({ contextSnapshot: context }).where(eq(heartbeatRuns.id, second.id));
    expect((await heartbeatService(db).promoteDueScheduledRetries(new Date(second.scheduledRetryAt!.getTime() + 1))).runIds).not.toContain(second.id);
    expect((await f.runs()).find(r => r.id === second.id)).toMatchObject({ status: "cancelled", errorCode: "issue_disposition_repair_superseded" });
  });

  it("persists the source identity while the second repair waits to dispatch", async () => {
    const f = await fixture();
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const first = (await f.runs()).find(r => r.id !== f.runId)!;
    await db.update(heartbeatRuns).set({ responsibleUserId: "initiating-operator" }).where(eq(heartbeatRuns.id, first.id));
    await f.finish(first);
    await f.createRecovery().reconcileLegacyContinuation(first.id);
    expect((await f.runs()).find(r => r.status === "scheduled_retry")?.responsibleUserId).toBe("initiating-operator");
  });
  it.each((["unmarked", "legacy"] as const).flatMap(scheme =>
    (["fresh_input", "approval"] as const).flatMap(gate => (scheme === "legacy" ? [2] : [2, 3, 4, 5])
      .map(attempt => ({ scheme, gate, attempt })))))(
    "settles $scheme repair $attempt superseded by $gate", async ({ scheme, gate, attempt }) => {
      const f = await fixture();
      const maxAttempts = scheme === "legacy" ? 2 : 5;
      if (scheme === "legacy") await db.update(heartbeatRuns).set({ contextSnapshot: { issueId: f.issueId,
        legacyDispositionEpisode: { id: f.runId, attempt: 0, maxAttempts } } }).where(eq(heartbeatRuns.id, f.runId));
      const recovery = f.createRecovery();
      let sourceId: string = f.runId;
      let repair: typeof heartbeatRuns.$inferSelect | undefined;
      for (let slot = 1; slot <= attempt; slot++) {
        expect(await recovery.reconcileLegacyContinuation(sourceId)).toBe("queued");
        repair = (await f.runs()).find(run => run.contextSnapshot?.dispositionRepairAttempt === slot)!;
        expect(repair.contextSnapshot).toMatchObject({ dispositionRepairAttempt: slot, dispositionRepairMaxAttempts: maxAttempts,
          legacyDispositionEpisode: { id: f.runId, attempt: slot, maxAttempts } });
        if (slot < attempt) { await f.finish(repair); sourceId = repair.id; }
      }
      if (gate === "fresh_input") await saveIndependentInput(f);
      else await db.insert(issueThreadInteractions).values({ companyId: f.companyId, issueId: f.issueId,
        kind: "request_confirmation", status: "pending", requestedResolverPolicy: "anyone",
        payload: { version: 1, prompt: "Approve the external operation?" } });
      expect((await heartbeatService(db).promoteDueScheduledRetries(new Date(repair!.scheduledRetryAt!.getTime() + 1)))
        .runIds).not.toContain(repair!.id);
      const cancelled = (await f.runs()).find(run => run.id === repair!.id)!;
      expect(cancelled).toMatchObject({ status: "cancelled", startedAt: null,
        errorCode: gate === "fresh_input" ? "retry_input_superseded" : "issue_disposition_repair_superseded" });
      expect(await isPreDispatchExecutionWaitVerified(db, cancelled)).toBe(gate === "approval");
      expect(await legacyExecutionNeedsReconciliationWithEvidence(db, cancelled)).toBe(false);
      expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
      // Independent input is rechecked at each admission. The disposition gate still consumes this repair's authority.
      expect(cancelledRunRejectsAutomaticRetry(cancelled, "issue_disposition_repair")).toBe(gate === "approval");
      expect(await f.runs()).toHaveLength(attempt + 1);
    });

  it.each([2, 5].flatMap(attempt => ["valid", "missing_schedule", "missing_gate", "wake_mismatch", "foreign_source", "changed_episode",
    "wrong_deadline", "board_cancel", "started", "provider_event", "accepted_input", "accounting_started",
    "instruction_copy", "released_lease", "source_attempt", "source_budget", "child_budget", "missing_source_episode",
    ...(attempt === 5 ? ["legacy_cap"] : [])].map(evidence => ({ attempt, evidence }))))(
    "scheduled repair supersession is non-delivery only with its complete server trace ($attempt, $evidence)", async ({ attempt, evidence }) => {
      const f = await fixture();
      const recovery = f.createRecovery();
      let sourceId: string = f.runId;
      let scheduled!: typeof heartbeatRuns.$inferSelect;
      for (let slot = 1; slot <= attempt; slot++) {
        expect(await recovery.reconcileLegacyContinuation(sourceId)).toBe("queued");
        scheduled = (await f.runs()).find(run => run.contextSnapshot?.dispositionRepairAttempt === slot)!;
        if (slot < attempt) { await f.finish(scheduled); sourceId = scheduled.id; }
      }
      const second = scheduled;
      const first = (await f.runs()).find(run => run.id === sourceId)!;
      const [question] = await db.insert(issueThreadInteractions).values({ companyId: f.companyId, issueId: f.issueId,
        kind: "request_confirmation", status: "pending", requestedResolverPolicy: "anyone",
        payload: { version: 1, prompt: "Approve the external operation?" } }).returning();
      expect((await heartbeatService(db).promoteDueScheduledRetries(new Date(second.scheduledRetryAt!.getTime() + 1)))
        .runIds).not.toContain(second.id);
      const cancelled = (await f.runs()).find(r => r.id === second.id)!;
      expect(cancelled).toMatchObject({ status: "cancelled", errorCode: "issue_disposition_repair_superseded", startedAt: null });
      const [hold] = await db.insert(issueRecoveryActions).values({ companyId: f.companyId, sourceIssueId: f.issueId,
        kind: "active_run_watchdog", cause: "legacy_execution_requires_reconciliation", ownerType: "board",
        // A resolved record is history (626103b85a) and the issue already has its one active
        // deliberate-wait hold, so this saved legacy outcome hold stays resolved.
        fingerprint: `legacy-execution:${second.id}`, status: "resolved", outcome: "blocked", nextAction: "Reconcile",
        evidence: { runId: second.id, automaticRecovery: { replay: "blocked" } } }).returning();
      if (evidence === "missing_schedule") await db.delete(activityLog).where(eq(activityLog.runId, first.id));
      if (evidence === "missing_gate") await db.delete(heartbeatRunEvents).where(eq(heartbeatRunEvents.runId, second.id));
      if (evidence === "wake_mismatch") await db.update(agentWakeupRequests).set({ error: "Another cancellation" })
        .where(eq(agentWakeupRequests.id, second.wakeupRequestId!));
      if (evidence === "foreign_source") await db.update(heartbeatRuns).set({ contextSnapshot: { issueId: randomUUID() } })
        .where(eq(heartbeatRuns.id, first.id));
      if (evidence === "changed_episode") await db.update(heartbeatRuns).set({ contextSnapshot: { ...second.contextSnapshot,
        legacyDispositionEpisode: { id: randomUUID(), attempt: 2, maxAttempts: 2 } } }).where(eq(heartbeatRuns.id, second.id));
      if (evidence === "source_attempt" || evidence === "source_budget" || evidence === "missing_source_episode") {
        const context = structuredClone(first.contextSnapshot!) as Record<string, any>;
        if (evidence === "source_attempt") context.legacyDispositionEpisode.attempt = 0;
        if (evidence === "source_budget") context.dispositionRepairMaxAttempts = 2;
        if (evidence === "missing_source_episode") delete context.legacyDispositionEpisode;
        await db.update(heartbeatRuns).set({ contextSnapshot: context }).where(eq(heartbeatRuns.id, first.id));
      }
      if (evidence === "child_budget") await db.update(heartbeatRuns).set({ contextSnapshot: {
        ...second.contextSnapshot, dispositionRepairMaxAttempts: 2,
      } }).where(eq(heartbeatRuns.id, second.id));
      if (evidence === "legacy_cap") {
        for (const run of [first, second]) {
          const context = structuredClone(run.contextSnapshot!) as Record<string, any>;
          context.dispositionRepairMaxAttempts = 2;
          context.legacyDispositionEpisode.maxAttempts = 2;
          await db.update(heartbeatRuns).set({ contextSnapshot: context }).where(eq(heartbeatRuns.id, run.id));
        }
        const events = await db.select().from(activityLog).where(eq(activityLog.runId, first.id));
        for (const event of events) await db.update(activityLog).set({ details: { ...event.details, maxAttempts: 2 } })
          .where(eq(activityLog.id, event.id));
      }
      if (evidence === "wrong_deadline") await db.update(heartbeatRuns).set({ scheduledRetryAt: new Date(second.scheduledRetryAt!.getTime() - 1) })
        .where(eq(heartbeatRuns.id, second.id));
      if (evidence === "board_cancel") await db.update(heartbeatRuns).set({ resultJson: { cancellation: { source: "operator",
        expected: true, initiator: { type: "user", id: "fixture-owner" }, reason: "Stop", recordedAt: new Date().toISOString() } } })
        .where(eq(heartbeatRuns.id, second.id));
      if (evidence === "started") await db.update(heartbeatRuns).set({ startedAt: new Date() }).where(eq(heartbeatRuns.id, second.id));
      if (evidence === "provider_event") await db.insert(heartbeatRunEvents).values({ companyId: f.companyId, runId: second.id,
        agentId: f.agentId, seq: cancelled.nextEventSeq, eventType: "adapter.invoke" });
      if (evidence === "accepted_input") await db.update(heartbeatRuns).set({ resultJson: { bridgeInputReceipt: { accepted: true } } })
        .where(eq(heartbeatRuns.id, second.id));
      if (evidence === "accounting_started") await db.update(heartbeatRuns).set({ usageJson: { accountingProviderWorkStarted: true } })
        .where(eq(heartbeatRuns.id, second.id));
      if (evidence === "instruction_copy") await db.insert(agentInstructionWorkingCopies).values({ runId: second.id,
        companyId: f.companyId, agentId: f.agentId, responsibleUserId: "fixture-owner", entryFile: "AGENTS.md",
        baseHash: "a".repeat(64), localRoot: "/test", executionRoot: "/test", location: "local", state: "unchanged" });
      if (evidence === "released_lease") await db.insert(environmentLeases).values({ companyId: f.companyId, heartbeatRunId: second.id,
        issueId: f.issueId, provider: "local", status: "released", releasedAt: new Date(), cleanupStatus: "success" });
      const current = (await f.runs()).find(r => r.id === second.id)!;
      expect(await isPreDispatchExecutionWaitVerified(db, current)).toBe(evidence === "valid");
      // Liveness-first (rule 1, 626103b85a): no trace creates a new reconciliation decision, and the
      // resolved outcome hold is history, so none of them blocks execution any more.
      expect(await legacyExecutionNeedsReconciliationWithEvidence(db, current)).toBe(false);
      expect(await getExecutionBlocker(db, f.companyId, f.issueId)).toBeNull();
      // New rule: remove only the false outcome hold. Keep the original cancelled
      // repair, the real approval gate and its historical audit; never replay it.
      expect(cancelledRunRejectsAutomaticRetry(current, "issue_disposition_repair")).toBe(true);
      expect(await f.createRecovery().legacyRepairDispatchBlock(second.id)).not.toBeNull();
      expect((await db.select().from(issueRecoveryActions).where(eq(issueRecoveryActions.id, hold.id)))[0]).toEqual(hold);
      expect((await db.select().from(issueThreadInteractions).where(eq(issueThreadInteractions.id, question.id)))[0]).toEqual(question);
      expect(await f.runs()).toHaveLength(attempt + 1);
    });
  it.each(["retry_queued", "retry_exhausted"])("does not stack a new repair budget on the %s comment policy", async issueCommentStatus => {
    const f = await fixture();
    await db.update(heartbeatRuns).set({ issueCommentStatus }).where(eq(heartbeatRuns.id, f.runId));
    expect(await f.createRecovery().reconcileLegacyContinuation(f.runId)).toBe("skipped");
    expect(await f.runs()).toHaveLength(1);
  });
  it("does not grant a new budget to exhausted pre-upgrade continuation", async () => {
    const f = await fixture({}, 2);
    expect(await f.createRecovery().reconcileLegacyContinuation(f.runId)).toBe("escalated");
    expect(await f.runs()).toHaveLength(1);
  });
  it.each(["done", "cancelled", "blocked", "in_review"])("honors durable %s instead of the final summary", async status => {
    const f = await fixture();
    await db.update(issues).set({ status }).where(eq(issues.id, f.issueId));
    expect(await f.createRecovery().reconcileLegacyContinuation(f.runId)).toBe("skipped");
    expect(await f.runs()).toHaveLength(1);
  });
  it("respects a pending approval while the issue still says in progress", async () => {
    const f = await fixture();
    await db.insert(issueThreadInteractions).values({ companyId: f.companyId, issueId: f.issueId, kind: "request_confirmation", status: "pending", requestedResolverPolicy: "anyone", effectiveResolverPolicy: "anyone", payload: { version: 1, prompt: "Approve?" } });
    expect(await f.createRecovery().reconcileLegacyContinuation(f.runId)).toBe("skipped");
    expect(await f.runs()).toHaveLength(1);
  });
  it("rechecks a newly pending approval at dispatch without spending another attempt", async () => {
    const f = await fixture();
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const repair = (await f.runs()).find(r => r.id !== f.runId)!;
    expect(await f.createRecovery().legacyRepairDispatchBlock(repair.id)).toBeNull();
    await db.insert(issueThreadInteractions).values({ companyId: f.companyId, issueId: f.issueId, kind: "request_confirmation", status: "pending", requestedResolverPolicy: "anyone", effectiveResolverPolicy: "anyone", payload: { version: 1, prompt: "Approve?" } });
    expect(await f.createRecovery().legacyRepairDispatchBlock(repair.id)).toBe("durable_wait");
    expect((await f.actions())[0].attemptCount).toBe(1);
  });
  it("preserves repair authority and its budget through a typed infrastructure retry", async () => {
    const f = await fixture();
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const repair = (await f.runs()).find(r => r.id !== f.runId)!;
    await db.update(heartbeatRuns).set({ status: "failed", errorCode: "transient_failure" }).where(eq(heartbeatRuns.id, repair.id));
    await db.update(agentWakeupRequests).set({ status: "completed" }).where(eq(agentWakeupRequests.id, repair.wakeupRequestId!));
    const [retry] = await db.insert(heartbeatRuns).values({ companyId: f.companyId, agentId: f.agentId,
      status: "queued", runtimeMode: "legacy", retryOfRunId: repair.id,
      contextSnapshot: { ...repair.contextSnapshot, retryOfRunId: repair.id, retryReason: "transient_failure", wakeReason: "transient_failure_retry" },
    }).returning();
    expect(await f.createRecovery().legacyRepairDispatchBlock(retry.id)).toBeNull();
    expect((await f.actions())[0].attemptCount).toBe(1);
    await db.insert(issueThreadInteractions).values({ companyId: f.companyId, issueId: f.issueId, kind: "request_confirmation", status: "pending", payload: { version: 1, prompt: "Approve?" } });
    expect(await f.createRecovery().legacyRepairDispatchBlock(retry.id)).toBe("durable_wait");
  });
  it.each(["done", "paused", "reassigned", "stopped"])("suppresses a queued repair after %s", async gate => {
    const f = await fixture();
    await f.createRecovery().reconcileLegacyContinuation(f.runId);
    const repair = (await f.runs()).find(r => r.id !== f.runId)!;
    if (gate === "done") await db.update(issues).set({ status: "done" }).where(eq(issues.id, f.issueId));
    if (gate === "paused") await db.update(agents).set({ status: "paused" }).where(eq(agents.id, f.agentId));
    if (gate === "reassigned") await db.update(issues).set({ assigneeAgentId: null }).where(eq(issues.id, f.issueId));
    if (gate === "stopped") await db.update(heartbeatRuns).set({ status: "cancelled", errorCode: "operator_cancelled" }).where(eq(heartbeatRuns.id, repair.id));
    expect(await f.createRecovery().legacyRepairDispatchBlock(repair.id)).not.toBeNull();
    expect((await f.actions())[0].attemptCount).toBe(1);
  });
  it.each([{ goalControlRequestId: "control" }, { resumeSessionGoalHeartbeat: true }])("leaves goal-control run ownership intact: %j", async context => {
    const f = await fixture(context);
    expect(await f.createRecovery().reconcileLegacyContinuation(f.runId)).toBe("skipped");
    expect(await f.actions()).toHaveLength(0);
    expect(await f.runs()).toHaveLength(1);
  });
  it("leaves a due monitor as the owner of the next step", async () => {
    const f = await fixture();
    await db.update(issues).set({ monitorNextCheckAt: new Date(0) }).where(eq(issues.id, f.issueId));
    expect(await f.createRecovery().reconcileLegacyContinuation(f.runId)).toBe("skipped");
    expect(await f.runs()).toHaveLength(1);
  });
  it("honors pause and changed ownership without spending a repair attempt", async () => {
    const f = await fixture();
    await db.update(agents).set({ status: "paused" }).where(eq(agents.id, f.agentId));
    expect(await f.createRecovery().reconcileLegacyContinuation(f.runId)).toBe("skipped");
    expect(await f.actions()).toHaveLength(0);
    await db.update(agents).set({ status: "idle" }).where(eq(agents.id, f.agentId));
    await db.update(issues).set({ assigneeAgentId: null }).where(eq(issues.id, f.issueId));
    expect(await f.createRecovery().reconcileLegacyContinuation(f.runId)).toBe("skipped");
    expect(await f.runs()).toHaveLength(1);
  });
  it("the delayed sweep ignores old diagnostic labels and uses the same repair path", async () => {
    const f = await fixture();
    await f.createRecovery().reconcileStrandedAssignedIssues({ companyId: f.companyId });
    expect(await f.runs()).toHaveLength(2);
    const repair = (await f.runs()).find(r => r.id !== f.runId)!;
    expect(repair.contextSnapshot).toMatchObject({ legacyDispositionEpisode: { id: f.runId, attempt: 1 } });
  });
});
