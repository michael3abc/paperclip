import { randomUUID } from "node:crypto";
import type { Db } from "@paperclipai/db";
import { agents, agentWakeupRequests, chatTaskHandoffs, companies, createDb, EMBEDDED_POSTGRES_TEST_TIMEOUT_MS, executionWorkspaces, heartbeatRunEvents, heartbeatRuns, issueComments, issueExternalWaits, issueThreadInteractions, projects, issues, activityLog, projectWorkspaces } from "@paperclipai/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { writePaperclipSkillSyncPreference } from "@paperclipai/adapter-utils/server-utils";
import { HttpError } from "../../errors.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "../../__tests__/helpers/embedded-postgres.js";
import { createRunDispatch, isResolvedInteractionContinuationWakeContext, type PostCommitEffect } from "../../modules/run-dispatch/index.js";
import { createPostgresWakeQueueAdapter } from "../../modules/wake-queue/adapters/postgres.js";
import { createReleaseIssueExecution } from "../../modules/wake-queue/application/use-cases.js";
import { evaluateAgentInvokabilityFromDb } from "../agent-invokability.js";
import { recoveryService } from "../recovery/service.js";
import { STRANDED_SUCCEEDED_IN_PROGRESS_SOURCE } from "../recovery/stranded-succeeded-in-progress.js";
import * as legacy from "../heartbeat.js";
import { createHeartbeatRunState } from "./run-state.js";
import { pendingCaseHandoffForRun } from "./case-handoff-lifecycle.js";
import * as extracted from "./retries.js";
import { REMOTE_WORKSPACE_WRITER_PENDING_MESSAGE } from "../remote-workspace-writer-hold.js";
import type { HeartbeatRetryDependencies } from "./retries.js";

type Run = typeof heartbeatRuns.$inferSelect;
type Agent = typeof agents.$inferSelect;

function callbacks() {
  return {
    hasCaseHandoffForRun: vi.fn<HeartbeatRetryDependencies["hasCaseHandoffForRun"]>(async () => false),
    getRun: vi.fn<HeartbeatRetryDependencies["getRun"]>(async () => null),
    getAgent: vi.fn<HeartbeatRetryDependencies["getAgent"]>(async () => undefined),
    resolveSessionBeforeForWakeup: vi.fn(async () => null),
    resolveResponsibleUserIdForRunContext: vi.fn(async () => "retry-user"),
    getAgentInvokability: vi.fn<HeartbeatRetryDependencies["getAgentInvokability"]>(async () => ({ invokable: true })),
    appendRunEvent: vi.fn<HeartbeatRetryDependencies["appendRunEvent"]>(async () => undefined),
    escalatePlanApprovalResumeFailureNeedsAttention: vi.fn(async () => null),
    recordPlanApprovalResumeFailureRetry: vi.fn(async () => null),
    setRunStatusIfRunning: vi.fn<HeartbeatRetryDependencies["setRunStatusIfRunning"]>(async () => ({ updated: false, run: null })),
    setWakeupStatus: vi.fn(async () => undefined),
    releaseIssueExecutionAndPromote: vi.fn(async () => undefined),
    finalizeAgentStatus: vi.fn(async () => undefined),
    getWorktreeExecutionCutoff: vi.fn(async (): Promise<Date | null> => null),
    applyRunDispatchPostCommitEffects: vi.fn<(effects: PostCommitEffect[]) => void>(),
    runDispatch: {
      nextScheduledRetryAt: vi.fn(async () => null),
      evaluateScheduledRetryGate: vi.fn<HeartbeatRetryDependencies["runDispatch"]["evaluateScheduledRetryGate"]>(async () => ({ allowed: true })),
      promoteDueScheduledRetries: vi.fn<HeartbeatRetryDependencies["runDispatch"]["promoteDueScheduledRetries"]>(async () => ({ promoted: 0, runIds: [], postCommitEffects: [] })),
      promoteScheduledRetry: vi.fn<HeartbeatRetryDependencies["runDispatch"]["promoteScheduledRetry"]>(async () => ({ outcome: "not_promoted" })),
    },
  } satisfies HeartbeatRetryDependencies;
}

// These tests must never query: only the injected lifecycle callbacks may run.
function guardedDatabase() {
  const access = vi.fn(() => { throw new Error("Unexpected retry database access"); });
  return { db: new Proxy({}, { get: access }) as Db, access };
}

function unitRun(): Run {
  const run: Partial<Run> = {
    id: "run", companyId: "company", agentId: "agent", status: "running",
    scopeKind: "issue", issueId: "issue",
    wakeupRequestId: "wake", scheduledRetryAttempt: 0,
    contextSnapshot: { issueId: "issue", timerClaimWasFirstHeartbeat: true },
  };
  return run as Run;
}

function deferral() {
  return new extracted.WorkspaceBusyDeferral({
    holder: { runId: "holder", agentId: "other-agent", issueId: "other-issue", issueIdentifier: "T-2" },
    projectWorkspaceId: "workspace", deferralAttempt: 0, wasIssueAssignee: true,
  });
}

describe("heartbeat retry module callbacks", () => {
  it("does not schedule a typed nonretryable workspace restore through the general retry lane", async () => {
    const database = guardedDatabase(), deps = callbacks();
    const run = { ...unitRun(), errorCode: "remote_workspace_restore_failed", resultJson: {
      executionRecovery: { kind: "bootstrap", providerWorkStarted: false },
      remoteWorkspaceRestore: { step: "sandbox_restore", retryable: false },
    } } as Run;
    expect(await extracted.createHeartbeatRetries(database.db, deps).scheduleBoundedRetryForRun(
      run, { adapterType: "codex_local" } as Agent,
    )).toMatchObject({ outcome: "not_scheduled" });
    expect(database.access).not.toHaveBeenCalled();
  });

  it("preserves legacy helper and error-class identity", () => {
    expect(legacy.computeBoundedTransientHeartbeatRetrySchedule).toBe(extracted.computeBoundedTransientHeartbeatRetrySchedule);
    expect(legacy.computeWorkspaceBusyRetryDelayMs).toBe(extracted.computeWorkspaceBusyRetryDelayMs);
    expect(legacy.BOUNDED_TRANSIENT_HEARTBEAT_RETRY_DELAYS_MS).toBe(extracted.BOUNDED_TRANSIENT_HEARTBEAT_RETRY_DELAYS_MS);
    expect(legacy.WorkspaceBusyDeferral).toBe(extracted.WorkspaceBusyDeferral);
    expect(deferral()).toBeInstanceOf(legacy.WorkspaceBusyDeferral);
  });

  it("constructs without database access or lifecycle effects", () => {
    const database = guardedDatabase();
    const deps = callbacks();
    extracted.createHeartbeatRetries(database.db, deps);
    expect(database.access).not.toHaveBeenCalled();
    for (const callback of Object.values(deps)) {
      if (typeof callback === "function") expect(callback).not.toHaveBeenCalled();
    }
    for (const callback of Object.values(deps.runDispatch)) expect(callback).not.toHaveBeenCalled();
  });


  it.each(["missing_run", "missing_agent"] as const)("keeps %s lookup behavior and requests the full source result", async (outcome) => {
    const database = guardedDatabase();
    const deps = callbacks();
    if (outcome === "missing_agent") deps.getRun.mockResolvedValue(unitRun());
    expect(await extracted.createHeartbeatRetries(database.db, deps).scheduleBoundedRetry("run")).toEqual({ outcome });
    expect(deps.getRun).toHaveBeenCalledWith("run", { unsafeFullResultJson: true });
    expect(deps.getAgent).toHaveBeenCalledTimes(outcome === "missing_agent" ? 1 : 0);
    expect(database.access).not.toHaveBeenCalled();
  });

  it("records exhaustion before escalating a plan-resume failure", async () => {
    const database = guardedDatabase();
    const deps = callbacks();
    const run = unitRun();
    const retry = await extracted.createHeartbeatRetries(database.db, deps).scheduleBoundedRetryForRun(
      run, { adapterType: "codex_local" } as Agent,
      { retryReason: legacy.INTERACTION_CONTINUATION_INFRA_RETRY_REASON, maxAttempts: 0 },
    );
    expect(retry).toMatchObject({ outcome: "retry_exhausted", attempt: 1, maxAttempts: 0 });
    expect(deps.appendRunEvent).toHaveBeenCalledWith(run, expect.objectContaining({
      retryExhaustion: { retryReason: legacy.INTERACTION_CONTINUATION_INFRA_RETRY_REASON, scheduledRetryAttempt: 0, maxAttempts: 0 },
    }));
    expect(deps.escalatePlanApprovalResumeFailureNeedsAttention).toHaveBeenCalledAfter(deps.appendRunEvent);
    expect(database.access).not.toHaveBeenCalled();
  });

  it("gives every caller the Runner wait budget for a Runner mismatch and reports its exhaustion", async () => {
    const database = guardedDatabase();
    const deps = callbacks();
    const run = { ...unitRun(), status: "failed", errorCode: "runner_revision_mismatch", scheduledRetryReason: "runner_revision_wait", scheduledRetryAttempt: 10,
      contextSnapshot: { issueId: "issue", executionRetryAccounting: { version: 1, failureRetries: 0, maxTurnContinuations: 0 } } } as Run;
    const retry = await extracted.createHeartbeatRetries(database.db, deps).scheduleBoundedRetryForRun(run, { adapterType: "codex_local" } as Agent);
    expect(retry).toMatchObject({ outcome: "retry_exhausted", attempt: 11, maxAttempts: 10 });
    expect(deps.appendRunEvent).toHaveBeenCalledWith(run, expect.objectContaining({
      retryExhaustion: { retryReason: "runner_revision_wait", scheduledRetryAttempt: 10, maxAttempts: 10 },
    }));
    expect(extracted.failedRunRetryBudgetSpent(run)).toBe(true);
    expect(extracted.failedRunRetryBudgetSpent({ ...run, scheduledRetryAttempt: 9 })).toBe(false);
    expect(extracted.failedRunRetryBudgetSpent({ ...run, errorCode: "setup_failed" })).toBe(false);
    expect(database.access).not.toHaveBeenCalled();
  });

  it("gives every caller the updating-runtime wait budget and reports its exhaustion", async () => {
    const database = guardedDatabase();
    const deps = callbacks();
    const run = { ...unitRun(), status: "failed", errorCode: "workspace_runtime_updating", scheduledRetryReason: "runtime_update_wait", scheduledRetryAttempt: 30,
      contextSnapshot: { issueId: "issue", executionRetryAccounting: { version: 1, failureRetries: 0, maxTurnContinuations: 0 } } } as Run;
    const retry = await extracted.createHeartbeatRetries(database.db, deps).scheduleBoundedRetryForRun(run, { adapterType: "codex_local" } as Agent);
    expect(retry).toMatchObject({ outcome: "retry_exhausted", attempt: 31, maxAttempts: 30 });
    expect(deps.appendRunEvent).toHaveBeenCalledWith(run, expect.objectContaining({
      retryExhaustion: { retryReason: "runtime_update_wait", scheduledRetryAttempt: 30, maxAttempts: 30 },
    }));
    expect(extracted.failedRunRetryBudgetSpent(run)).toBe(true);
    // Two transient failures before the update began do not shorten the wait.
    expect(extracted.failedRunRetryBudgetSpent({ ...run, scheduledRetryAttempt: 29, contextSnapshot: { issueId: "issue",
      executionRetryAccounting: { version: 1, failureRetries: 2, maxTurnContinuations: 0 } } })).toBe(false);
    expect(extracted.failedRunRetryBudgetSpent({ ...run, scheduledRetryReason: "transient_failure", scheduledRetryAttempt: 2,
      contextSnapshot: { issueId: "issue", executionRetryAccounting: { version: 1, failureRetries: 2, maxTurnContinuations: 0 } } })).toBe(false);
    expect(database.access).not.toHaveBeenCalled();
  });

  it("ends an answered interaction's storage wait at its limit and escalates it", async () => {
    const database = guardedDatabase();
    const deps = callbacks();
    const run = { ...unitRun(), status: "failed", errorCode: "storage_unavailable", scheduledRetryReason: "storage_unavailable_wait", scheduledRetryAttempt: 10,
      contextSnapshot: { issueId: "issue", interactionId: "interaction-1", interactionStatus: "answered", interactionKind: "ask_user_questions",
        mutation: "interaction", retryReason: "storage_unavailable_wait",
        executionRetryAccounting: { version: 1, failureRetries: 0, maxTurnContinuations: 0 } } } as Run;
    const retry = await extracted.createHeartbeatRetries(database.db, deps).scheduleBoundedRetryForRun(run, { adapterType: "codex_local" } as Agent);
    expect(retry).toMatchObject({ outcome: "retry_exhausted", maxAttempts: 10 });
    expect(deps.escalatePlanApprovalResumeFailureNeedsAttention).toHaveBeenCalledWith(expect.objectContaining({ run, maxAttempts: 10 }));
  });

  it("ends an answered interaction's runtime update wait at its limit and escalates it", async () => {
    const database = guardedDatabase();
    const deps = callbacks();
    const run = { ...unitRun(), status: "failed", errorCode: "workspace_runtime_updating", scheduledRetryReason: "runtime_update_wait", scheduledRetryAttempt: 30,
      contextSnapshot: { issueId: "issue", interactionId: "interaction-1", interactionStatus: "accepted", interactionKind: "request_confirmation",
        mutation: "interaction", retryReason: "runtime_update_wait",
        executionRetryAccounting: { version: 1, failureRetries: 0, maxTurnContinuations: 0 } } } as Run;
    const retry = await extracted.createHeartbeatRetries(database.db, deps).scheduleBoundedRetryForRun(run, { adapterType: "codex_local" } as Agent);
    expect(retry).toMatchObject({ outcome: "retry_exhausted", maxAttempts: 30 });
    expect(deps.escalatePlanApprovalResumeFailureNeedsAttention).toHaveBeenCalledWith(expect.objectContaining({ run, maxAttempts: 30 }));
  });

  it("leaves successor work to the committed case handoff without retry escalation", async () => {
    const database = guardedDatabase();
    const deps = callbacks();
    deps.hasCaseHandoffForRun.mockResolvedValue(true);
    const run = unitRun();
    const retry = await extracted.createHeartbeatRetries(database.db, deps).scheduleBoundedRetryForRun(
      run, { adapterType: "codex_local" } as Agent,
      { retryReason: legacy.INTERACTION_CONTINUATION_INFRA_RETRY_REASON, maxAttempts: 0 },
    );
    expect(retry).toMatchObject({ outcome: "not_scheduled", issueId: "issue" });
    expect(deps.hasCaseHandoffForRun).toHaveBeenCalledWith(run);
    expect(deps.appendRunEvent).not.toHaveBeenCalled();
    expect(deps.escalatePlanApprovalResumeFailureNeedsAttention).not.toHaveBeenCalled();
    expect(database.access).not.toHaveBeenCalled();
  });

  it("does not schedule a transient retry for a run cancelled by issue reassignment", async () => {
    const database = guardedDatabase();
    const deps = callbacks();
    const run = {
      ...unitRun(),
      status: "cancelled",
      errorCode: "issue_reassigned",
      error: "Cancelled before issue reassignment",
    } as Run;
    const retry = await extracted.createHeartbeatRetries(database.db, deps).scheduleBoundedRetryForRun(
      run,
      { adapterType: "codex_local" } as Agent,
    );
    expect(retry).toMatchObject({
      outcome: "not_scheduled",
      errorCode: "retry_source_cancelled",
      issueId: "issue",
    });
    expect(deps.appendRunEvent).not.toHaveBeenCalled();
    expect(database.access).not.toHaveBeenCalled();
  });

  it("passes the service's worktree cutoff and publishes only returned effects", async () => {
    const database = guardedDatabase();
    const deps = callbacks();
    const now = new Date("2026-10-08T12:00:00Z");
    const cutoff = new Date("2026-10-08T11:00:00Z");
    const effect: PostCommitEffect = {
      kind: "run_queued", runId: "retry", companyId: "company", agentId: "agent",
      invocationSource: "automation", triggerDetail: "system", wakeupRequestId: "wake",
    };
    deps.getWorktreeExecutionCutoff.mockResolvedValue(cutoff);
    deps.runDispatch.promoteDueScheduledRetries.mockResolvedValue({ promoted: 1, runIds: ["retry"], postCommitEffects: [effect] });
    expect(await extracted.createHeartbeatRetries(database.db, deps).promoteDueScheduledRetries(now)).toEqual({ promoted: 1, runIds: ["retry"] });
    expect(deps.runDispatch.promoteDueScheduledRetries).toHaveBeenCalledWith({ now, cutoff });
    expect(deps.applyRunDispatchPostCommitEffects).toHaveBeenCalledWith([effect]);
    expect(deps.applyRunDispatchPostCommitEffects).toHaveBeenCalledAfter(deps.runDispatch.promoteDueScheduledRetries);
    expect(database.access).not.toHaveBeenCalled();
  });

  it("does not publish effects when promotion rejects", async () => {
    const deps = callbacks();
    deps.runDispatch.promoteDueScheduledRetries.mockRejectedValue(new Error("promotion failed"));
    await expect(extracted.createHeartbeatRetries(guardedDatabase().db, deps).promoteDueScheduledRetries()).rejects.toThrow("promotion failed");
    expect(deps.applyRunDispatchPostCommitEffects).not.toHaveBeenCalled();
  });

  it.each(["workspace", "connection"] as const)("leaves a %s cancellation race winner alone", async (kind) => {
    const database = guardedDatabase();
    const deps = callbacks();
    const retries = extracted.createHeartbeatRetries(database.db, deps);
    if (kind === "workspace") await retries.finalizeWorkspaceBusyDeferral(unitRun(), deferral());
    else await retries.finalizeAiConnectionBusyDeferral(unitRun(), new HttpError(409, "busy"), true);
    expect(deps.setRunStatusIfRunning).toHaveBeenCalledTimes(1);
    expect(deps.setWakeupStatus).not.toHaveBeenCalled();
    expect(deps.getAgent).not.toHaveBeenCalled();
    expect(deps.releaseIssueExecutionAndPromote).not.toHaveBeenCalled();
    expect(deps.finalizeAgentStatus).not.toHaveBeenCalled();
    expect(database.access).not.toHaveBeenCalled();
  });

  // Liveness-first: workspace holders no longer exist, so only the AI
  // connection deferral can still reach this settle path.
  it("settles the agent after a connection deferral cannot keep its issue lock", async () => {
    const database = guardedDatabase();
    const deps = callbacks();
    const run = { ...unitRun(), status: "cancelled" };
    deps.setRunStatusIfRunning.mockResolvedValue({ updated: true, run });
    deps.releaseIssueExecutionAndPromote.mockRejectedValue(new Error("release failed"));
    const retries = extracted.createHeartbeatRetries(database.db, deps);
    await expect(retries.finalizeAiConnectionBusyDeferral(run, new HttpError(409, "busy"), true)).rejects.toThrow("release failed");
    expect(deps.setWakeupStatus).toHaveBeenCalledWith("wake", "cancelled", expect.any(Object));
    expect(deps.releaseIssueExecutionAndPromote).toHaveBeenCalledWith(run);
    expect(deps.finalizeAgentStatus).toHaveBeenCalledWith("agent", "cancelled", null, { wasFirstHeartbeat: true });
    expect(deps.finalizeAgentStatus).toHaveBeenCalledAfter(deps.releaseIssueExecutionAndPromote);
    expect(database.access).not.toHaveBeenCalled();
  });


});

import { resolveExternalTestDatabaseUrl } from "../../__tests__/helpers/external-test-database.js";
const external = resolveExternalTestDatabaseUrl("PAPERCLIP_HEARTBEAT_RETRIES_TEST_DATABASE_URL");
const support = external ? { supported: true, reason: undefined } : await getEmbeddedPostgresTestSupport();
const describePostgres = support.supported ? describe : describe.skip;
if (!support.supported) console.warn(`Skipping retry PostgreSQL tests: ${support.reason ?? "unsupported host"}`);

describePostgres("heartbeat retry module database wiring", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: Db;
  const now = new Date("2026-10-08T12:00:00Z");

  beforeAll(async () => {
    if (!external) database = await startEmbeddedPostgresTestDatabase("heartbeat-retries-");
    db = createDb(external ?? database.connectionString, { maxConnections: 6 });
  }, EMBEDDED_POSTGRES_TEST_TIMEOUT_MS);

  afterAll(async () => { await db?.$client.end({ timeout: 1 }); await database?.cleanup(); });

  afterEach(async () => {
    await db.delete(activityLog);
    await db.delete(issues);
    await db.delete(heartbeatRunEvents);
    await db.delete(heartbeatRuns);
    await db.delete(agentWakeupRequests);
    await db.delete(projects);
    await db.delete(agents);
    await db.delete(companies);
  });

  function boundRetries() {
    const state = createHeartbeatRunState(db);
    const deps = {
      ...callbacks(), getRun: state.getRun, getAgent: state.getAgent,
      hasCaseHandoffForRun: async (run: Pick<Run, "id" | "companyId">) => Boolean(await pendingCaseHandoffForRun(db, run.id, run.companyId)),
      resolveSessionBeforeForWakeup: state.resolveSessionBeforeForWakeup,
      getAgentInvokability: (agent: Agent | null | undefined) => evaluateAgentInvokabilityFromDb(db, agent),
      runDispatch: createRunDispatch(db),
    };
    return { retries: extracted.createHeartbeatRetries(db, deps), deps };
  }

  async function fixture() {
    const companyId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Retries", issuePrefix: `R${companyId.slice(0, 8)}` });
    const [agent] = await db.insert(agents).values({ companyId, name: "Retry agent", adapterType: "codex_local", status: "active" }).returning();
    const [issue] = await db.insert(issues).values({ companyId, title: "Retry task", status: "in_progress", assigneeAgentId: agent.id }).returning();
    const [run] = await db.insert(heartbeatRuns).values({
      companyId, agentId: agent.id, scopeKind: "issue", issueId: issue.id,
      status: "failed", errorCode: "codex_transient_upstream", finishedAt: now,
      resultJson: { executionRecovery: { kind: "bootstrap", providerWorkStarted: false } },
      contextSnapshot: { issueId: issue.id },
    }).returning();
    await db.update(issues).set({ executionRunId: run.id, checkoutRunId: run.id }).where(eq(issues.id, issue.id));
    return { companyId, agent, issue, run };
  }

  it("retries provider quota without a reset under the fork transient policy", async () => {
    const { run, agent } = await fixture();
    const [failed] = await db.update(heartbeatRuns).set({
      errorCode: "provider_quota", error: "Provider quota exceeded",
      resultJson: { errorFamily: "provider_quota", providerFailure: {
        schema: "paperclip.provider-failure.v1", provider: "openai", phase: "turn",
        category: "quota_exhausted", message: "Check billing", retryability: "requires_action",
      } },
    }).where(eq(heartbeatRuns.id, run.id)).returning();
    const result = await boundRetries().retries.scheduleBoundedRetryForRun(failed!, agent, { now, random: () => 0 });
    expect(result).toMatchObject({ outcome: "scheduled", attempt: 1, maxAttempts: Infinity });
    const [successor] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id));
    expect(successor).toMatchObject({ status: "scheduled_retry", scheduledRetryReason: "transient_failure",
      scheduledRetryAttempt: 1, scheduledRetryAt: new Date(now.getTime() + 30_000) });
  });

  it.each(["transient_failure", "workspace_busy"])("keeps shutdown backoff after %s instead of starting a restart window", async scheduledRetryReason => {
    const { run, agent } = await fixture();
    const source = { ...run, status: "interrupted", runtimeMode: "legacy", errorCode: "server_shutdown_interrupted",
      scheduledRetryReason, scheduledRetryAttempt: scheduledRetryReason === "workspace_busy" ? 1 : 2, resultJson: {},
      contextSnapshot: { ...run.contextSnapshot, executionRetryAccounting: { version: 1, failureRetries: 2, maxTurnContinuations: 0 } },
    } as Run;
    const result = await boundRetries().retries.scheduleBoundedRetryForRun(source, agent, { now });
    expect(result).toMatchObject({ outcome: "scheduled", attempt: 3, maxAttempts: Infinity });
    const [successor] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id));
    expect(successor).toMatchObject({ scheduledRetryReason: "transient_failure", scheduledRetryAttempt: 3,
      scheduledRetryAt: new Date(now.getTime() + 120_000),
      contextSnapshot: { executionRetryAccounting: { failureRetries: 3 } } });
  });

  it.each(["adapter_failed", "invalid_config"])("classifies a refused exact resume by its durable failure code: %s", async errorCode => {
    const { run, agent } = await fixture();
    const refusal = "Plugin Runner retained session is not authorized";
    const [wake] = await db.insert(agentWakeupRequests).values({ companyId: run.companyId, agentId: agent.id,
      runId: run.id, source: "automation", status: "failed" }).returning();
    const [failed] = await db.update(heartbeatRuns).set({ errorCode, wakeupRequestId: wake.id,
      scheduledRetryAttempt: 2, scheduledRetryReason: legacy.INTERACTION_CONTINUATION_INFRA_RETRY_REASON,
      error: "native_session_interrupted: spawn agent ENOENT; exact checkpoint resume refused: " + refusal,
      resultJson: { nativeExactResumeRefusal: { originalFailureCode: "native_session_interrupted",
        originalMessage: "spawn agent ENOENT", interruptedAttempt: 1, refusal } },
      contextSnapshot: { issueId: run.issueId, interactionId: randomUUID(), interactionStatus: "answered",
        mutation: "interaction", wakeReason: "issue_commented" },
    }).where(eq(heartbeatRuns.id, run.id)).returning();
    const { retries, deps } = boundRetries();
    const result = await retries.scheduleInteractionContinuationInfrastructureRetryIfEligible(failed, agent);
    const successors = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id));
    if (errorCode === "adapter_failed") {
      expect(result).toMatchObject({ outcome: "scheduled", maxAttempts: Infinity });
      expect(successors).toHaveLength(1);
      expect(deps.escalatePlanApprovalResumeFailureNeedsAttention).not.toHaveBeenCalled();
    } else {
      expect(result).toBeNull();
      expect(successors).toHaveLength(0);
      expect(deps.escalatePlanApprovalResumeFailureNeedsAttention).toHaveBeenCalledOnce();
    }
  });

  it.each([false, true])("parks the admitted row and retains the original deferral workspace (task moved: %s)", async (moved) => {
    const { run, agent, issue, companyId } = await fixture();
    const [project] = await db.insert(projects).values({ companyId, name: "Shared" }).returning();
    const [deferredOn, movedTo] = await db.insert(projectWorkspaces).values([
      { companyId, projectId: project.id, name: "Deferred", sourceType: "local_path", cwd: "/tmp/deferred" },
      { companyId, projectId: project.id, name: "Moved", sourceType: "local_path", cwd: "/tmp/moved" },
    ]).returning();
    try {
      await db.update(issues).set({ projectId: project.id, projectWorkspaceId: deferredOn.id }).where(eq(issues.id, issue.id));
      await db.update(heartbeatRuns).set({ status: "running", finishedAt: null, errorCode: null }).where(eq(heartbeatRuns.id, run.id));
      const { retries, deps } = boundRetries();
      // The move lands after parking, before the settlement notification.
      deps.setRunStatusIfRunning.mockImplementation(async (runId, status, patch) => {
        const [cancelled] = await db.update(heartbeatRuns).set({ status, ...patch }).where(eq(heartbeatRuns.id, runId)).returning();
        if (moved) await db.update(issues).set({ projectWorkspaceId: movedTo.id }).where(eq(issues.id, issue.id));
        return { updated: true, run: cancelled! };
      });
      await retries.finalizeWorkspaceBusyDeferral({ ...run, status: "running" }, new extracted.WorkspaceBusyDeferral({
        holder: { runId: randomUUID(), agentId: agent.id, issueId: randomUUID(), issueIdentifier: null },
        projectWorkspaceId: deferredOn.id, deferralAttempt: 0, wasIssueAssignee: true,
      }));
      const [parked] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, run.id));
      expect(parked).toMatchObject({ status: "scheduled_retry", scheduledRetryAt: null,
        scheduledRetryReason: "workspace_busy", resultJson: { workspaceBusy: { projectWorkspaceId: deferredOn.id },
          executionRecovery: { kind: "workspace_wait", providerWorkStarted: false } } });
      expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id))).toHaveLength(0);
      expect((await db.select().from(issues).where(eq(issues.id, issue.id)))[0])
        .toMatchObject({ executionRunId: run.id, projectWorkspaceId: moved ? movedTo.id : deferredOn.id });
    } finally {
      await db.delete(heartbeatRunEvents).where(eq(heartbeatRunEvents.companyId, companyId));
      await db.delete(heartbeatRuns).where(eq(heartbeatRuns.companyId, companyId));
      await db.delete(issues).where(eq(issues.companyId, companyId));
      await db.delete(projectWorkspaces).where(eq(projectWorkspaces.companyId, companyId));
      await db.delete(projects).where(eq(projects.companyId, companyId));
    }
  });

  it.each(["running", "failed"] as const)("fork retries a workspace setup failure as soon as its %s writer ends", async writerStatus => {
    const { run, agent, issue, companyId } = await fixture();
    const [writer] = await db.insert(heartbeatRuns).values({ companyId, agentId: agent.id, scopeKind: "issue", issueId: issue.id,
      createdAt: new Date(now.getTime() - 9 * 3_600_000), startedAt: new Date(now.getTime() - 9 * 3_600_000),
      lastOutputAt: new Date(now.getTime() - 9 * 3_600_000),
      status: writerStatus, errorCode: "native_finalization_superseded", finishedAt: new Date(now.getTime() - 9 * 3_600_000),
      contextSnapshot: { issueId: issue.id } }).returning();
    const remoteWorkspace = { schema: "paperclip.remote-workspace.v1", epoch: 3, snapshotId: randomUUID(), source: { kind: "empty" },
      writerRunId: writer!.id, dirty: true, location: null };
    const [workspace] = await db.insert(executionWorkspaces).values({ companyId, sourceIssueId: issue.id, name: "Task workspace",
      mode: "isolated_workspace", strategyType: "project_primary", status: "active", providerType: "cloud_sandbox",
      metadata: { remoteWorkspace } }).returning();
    try {
      await db.update(issues).set({ executionWorkspaceId: workspace!.id }).where(eq(issues.id, issue.id));
      const [failed] = await db.update(heartbeatRuns).set({ errorCode: "setup_failed", error: REMOTE_WORKSPACE_WRITER_PENDING_MESSAGE })
        .where(eq(heartbeatRuns.id, run.id)).returning();
      const { retries } = boundRetries();
      if (writerStatus === "running") {
        expect(await retries.scheduleBoundedRetryForRun(failed!, agent, { now }))
          .toMatchObject({ outcome: "not_scheduled", errorCode: "remote_workspace_writer_pending", issueId: issue.id });
        expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id))).toEqual([]);
        await db.update(heartbeatRuns).set({ status: "failed", finishedAt: now }).where(eq(heartbeatRuns.id, writer!.id));
      }
      // Fork-adapted: terminal writer status admits the retry before physical cleanup.
      expect(await retries.scheduleBoundedRetryForRun(failed!, agent, { now })).toMatchObject({ outcome: "scheduled" });
      const beforeCleanup = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id));
      expect(beforeCleanup).toHaveLength(1);
      await db.update(executionWorkspaces).set({ metadata: { remoteWorkspace: { ...remoteWorkspace, epoch: 4, writerRunId: null, dirty: false } } })
        .where(eq(executionWorkspaces.id, workspace!.id));
      await retries.scheduleBoundedRetryForRun(failed!, agent, { now });
      // Fork-adapted: later hold cleanup cannot schedule a duplicate successor.
      expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id))).map(row => row.id))
        .toEqual(beforeCleanup.map(row => row.id));
    } finally {
      await db.update(issues).set({ executionWorkspaceId: null }).where(eq(issues.id, issue.id));
      await db.delete(executionWorkspaces).where(eq(executionWorkspaces.companyId, companyId));
    }
  });

  // A run that could not retire its predecessor re-queues in the uncharged lane
  // with the answered interaction's own wake, so the retry still carries it.
  it("keeps an answered interaction in an uncharged interrupted-preparation retry that keeps its wake", async () => {
    const { run, agent, companyId } = await fixture();
    const [wake] = await db.insert(agentWakeupRequests).values({ companyId, agentId: agent.id,
      runId: run.id, source: "automation", status: "failed" }).returning();
    const contextSnapshot = { ...run.contextSnapshot, interactionId: randomUUID(), interactionStatus: "answered",
      interactionKind: "ask_user_questions", mutation: "interaction", wakeReason: "issue_commented" };
    const [failed] = await db.update(heartbeatRuns).set({ wakeupRequestId: wake!.id, runtimeMode: "native",
      errorCode: "adapter_failed", contextSnapshot }).where(eq(heartbeatRuns.id, run.id)).returning();
    const { retries } = boundRetries();
    expect(isResolvedInteractionContinuationWakeContext(failed!.contextSnapshot)).toBe(true);
    const scheduled = await retries.scheduleBoundedRetryForRun(failed!, agent,
      { now, retryReason: "interrupted_preparation", wakeReason: "issue_commented" });
    expect(scheduled.outcome).toBe("scheduled");
    const [successor] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id));
    expect(isResolvedInteractionContinuationWakeContext(successor!.contextSnapshot)).toBe(true);
    expect(successor!.contextSnapshot).toMatchObject({ interactionId: contextSnapshot.interactionId,
      retryReason: "interrupted_preparation", executionRetryAccounting: { failureRetries: 0 } });
  });

  it("retains unknown attestation input for three retries and then reports exhaustion", async () => {
    const { run, agent, companyId } = await fixture();
    const [wake] = await db.insert(agentWakeupRequests).values({ companyId, agentId: agent.id,
      runId: run.id, source: "automation", status: "failed" }).returning();
    const contextSnapshot = { ...run.contextSnapshot, source: "issue.interaction.respond", externalChatContinuation: true,
      interactionId: randomUUID(), interactionStatus: "answered", interactionKind: "ask_user_questions",
      mutation: "interaction", wakeReason: "issue_commented", wakeCommentIds: [randomUUID()] };
    const [failed] = await db.update(heartbeatRuns).set({ wakeupRequestId: wake!.id,
      errorCode: "reviewed_chat_execution_binding_not_ready", contextSnapshot,
    }).where(eq(heartbeatRuns.id, run.id)).returning();
    let predecessor = failed!;
    for (const attempt of [1, 2, 3]) {
      const { retries, deps } = boundRetries();
      expect(await retries.scheduleInteractionContinuationInfrastructureRetryIfEligible(predecessor, agent))
        .toMatchObject({ outcome: "scheduled", attempt, maxAttempts: Infinity });
      const successors = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, predecessor.id));
      expect(successors).toHaveLength(1);
      const successor = successors[0]!;
      expect(successor).toMatchObject({ status: "scheduled_retry", scheduledRetryAttempt: attempt,
        scheduledRetryReason: legacy.INTERACTION_CONTINUATION_INFRA_RETRY_REASON,
        contextSnapshot: { ...contextSnapshot, wakeReason: legacy.INTERACTION_CONTINUATION_INFRA_WAKE_REASON } });
      expect(deps.escalatePlanApprovalResumeFailureNeedsAttention).not.toHaveBeenCalled();
      const [next] = await db.update(heartbeatRuns).set({ status: "failed", finishedAt: new Date(),
        errorCode: "reviewed_chat_execution_binding_not_ready", resultJson: run.resultJson,
      }).where(eq(heartbeatRuns.id, successor.id)).returning();
      predecessor = next!;
    }
    expect(await boundRetries().retries.scheduleInteractionContinuationInfrastructureRetryIfEligible(predecessor, agent))
      .toMatchObject({ outcome: "retry_exhausted", attempt: 4, maxAttempts: 0 });
    expect(predecessor.contextSnapshot).toMatchObject({ interactionId: contextSnapshot.interactionId,
      interactionStatus: "answered", wakeCommentIds: contextSnapshot.wakeCommentIds });
    expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.companyId, companyId))).toHaveLength(4);
  });

  it("a transient outage retains a retry after the former hourly attempt cap", async () => {
    const { run, agent, issue, companyId } = await fixture();
    const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    const failed = { ...run, errorCode: "repository_catalog_unavailable",
      resultJson: { errorFamily: "transient_upstream", executionRecovery: { kind: "bootstrap", providerWorkStarted: false } } };
    const priorTransient = (minutes: number) => db.insert(heartbeatRuns).values({ companyId, agentId: agent.id, scopeKind: "issue",
      issueId: issue.id, status: "failed", errorCode: "repository_catalog_unavailable", scheduledRetryReason: "transient_failure",
      scheduledRetryAttempt: 1, contextSnapshot: { issueId: issue.id }, createdAt: minutesAgo(minutes), finishedAt: minutesAgo(minutes) });
    for (const minutes of [50, 40, 30, 20, 10]) await priorTransient(minutes);
    expect(await boundRetries().retries.scheduleBoundedRetryForRun(failed, agent, { now, random: () => 0 }))
      .toMatchObject({ outcome: "scheduled" });
    await db.delete(heartbeatRuns).where(and(eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.retryOfRunId, run.id)));
    await db.insert(activityLog).values({ companyId, actorType: "system", actorId: "system", action: "issue.continued_automatically",
      entityType: "issue", entityId: issue.id, details: {}, createdAt: minutesAgo(55) });
    expect(await boundRetries().retries.scheduleBoundedRetryForRun(failed, agent, { now, random: () => 0 }))
      .toMatchObject({ outcome: "scheduled" });
    expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id))).toHaveLength(1);
  });

  it("a concurrent sweep receipt does not impose the former hourly retry cap", async () => {
    const { run, agent, issue, companyId } = await fixture();
    const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    const failed = { ...run, errorCode: "repository_catalog_unavailable",
      resultJson: { errorFamily: "transient_upstream", executionRecovery: { kind: "bootstrap", providerWorkStarted: false } } };
    for (const minutes of [50, 40, 30, 20]) await db.insert(heartbeatRuns).values({ companyId, agentId: agent.id, scopeKind: "issue",
      issueId: issue.id, status: "failed", errorCode: "repository_catalog_unavailable", scheduledRetryReason: "transient_failure",
      scheduledRetryAttempt: 1, contextSnapshot: { issueId: issue.id }, createdAt: minutesAgo(minutes), finishedAt: minutesAgo(minutes) });
    const sweepContinuation = (createdAt: Date) => db.insert(activityLog).values({ companyId, actorType: "system", actorId: "system",
      action: "issue.continued_automatically", entityType: "issue", entityId: issue.id, details: {}, createdAt });
    await sweepContinuation(minutesAgo(55));
    const { deps } = boundRetries();
    const racing = extracted.createHeartbeatRetries(db, { ...deps, getAgentInvokability: async (target: Agent | null | undefined) => {
      await db.transaction(async tx => {
        await tx.select({ id: issues.id }).from(issues).where(eq(issues.id, issue.id)).for("update");
        await tx.insert(activityLog).values({ companyId, actorType: "system", actorId: "system",
          action: "issue.continued_automatically", entityType: "issue", entityId: issue.id, details: {}, createdAt: minutesAgo(1) });
      });
      return deps.getAgentInvokability(target);
    } });
    expect(await racing.scheduleBoundedRetryForRun(failed, agent, { now, random: () => 0 }))
      .toMatchObject({ outcome: "scheduled" });
    expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id))).toHaveLength(1);
  });

  it("keeps the accepted interaction owner and its catalog provider deadline", async () => {
    const { run, agent } = await fixture();
    const retryAt = new Date(now.getTime() + 3600_000);
    const [failed] = await db.update(heartbeatRuns).set({ errorCode: "repository_catalog_unavailable",
      resultJson: { executionRecovery: { kind: "bootstrap", providerWorkStarted: false },
        errorFamily: "transient_upstream", retryNotBefore: retryAt.toISOString() },
      contextSnapshot: { ...run.contextSnapshot, interactionId: "answered-question", interactionStatus: "answered",
        interactionKind: "ask_user_questions", mutation: "interaction", wakeReason: "issue_commented" },
    }).where(eq(heartbeatRuns.id, run.id)).returning();
    expect(await boundRetries().retries.scheduleBoundedRetryForRun(failed!, agent, {
      now, random: () => 0, retryReason: legacy.INTERACTION_CONTINUATION_INFRA_RETRY_REASON, maxAttempts: 2,
    })).toMatchObject({ outcome: "scheduled" });
    const [successor] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id));
    expect(successor!.scheduledRetryAt!.getTime()).toBeGreaterThanOrEqual(retryAt.getTime());
    expect(successor).toMatchObject({ scheduledRetryReason: legacy.INTERACTION_CONTINUATION_INFRA_RETRY_REASON });
    expect(isResolvedInteractionContinuationWakeContext(successor!.contextSnapshot)).toBe(true);
    expect(successor!.contextSnapshot?.codexTransientFallbackMode).toBeUndefined();
  });

  it("waits for a Runner update without spending failure retries and keeps an answered interaction", async () => {
    const { run, agent } = await fixture();
    const snapshot = { ...run.contextSnapshot, interactionId: "interaction-1", interactionStatus: "answered", interactionKind: "ask_user_questions",
      mutation: "interaction", wakeReason: "issue_commented", executionRetryAccounting: { version: 1, failureRetries: 1, maxTurnContinuations: 0 } };
    const [failed] = await db.update(heartbeatRuns).set({ errorCode: "runner_revision_mismatch", contextSnapshot: snapshot })
      .where(eq(heartbeatRuns.id, run.id)).returning();
    const result = await boundRetries().retries.scheduleBoundedRetryForRun(failed!, agent, { now });
    expect(result.outcome).toBe("scheduled");
    const [successor] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id));
    expect(successor).toMatchObject({ status: "scheduled_retry", scheduledRetryReason: "runner_revision_wait", scheduledRetryAttempt: 1 });
    expect(successor!.contextSnapshot).toMatchObject({ mutation: "interaction", interactionId: "interaction-1",
      executionRetryAccounting: { failureRetries: 1 } });
    expect(isResolvedInteractionContinuationWakeContext(successor!.contextSnapshot)).toBe(true);
    const [wake] = await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.id, successor!.wakeupRequestId!));
    expect(wake!.payload).toMatchObject({ mutation: "interaction", interactionId: "interaction-1", retryReason: "runner_revision_wait" });
  });

  it("waits out a storage outage in its own lane without spending failure retries", async () => {
    const { run, agent } = await fixture();
    const ledger = { executionRetryAccounting: { version: 1, failureRetries: 1, maxTurnContinuations: 0 } };
    let [failed] = await db.update(heartbeatRuns).set({ status: "failed", errorCode: "storage_unavailable",
      contextSnapshot: { ...run.contextSnapshot, ...ledger } }).where(eq(heartbeatRuns.id, run.id)).returning();
    for (let attempt = 1; attempt <= 10; attempt++) {
      const result = await boundRetries().retries.scheduleBoundedRetryForRun(failed!, agent, { now });
      expect(result.outcome).toBe("scheduled");
      const [successor] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, failed!.id));
      expect(successor).toMatchObject({ scheduledRetryReason: "storage_unavailable_wait", scheduledRetryAttempt: attempt });
      expect(successor!.contextSnapshot).toMatchObject({ executionRetryAccounting: { failureRetries: 1 } });
      [failed] = await db.update(heartbeatRuns).set({ status: "failed", errorCode: "storage_unavailable", finishedAt: now,
        resultJson: run.resultJson })
        .where(eq(heartbeatRuns.id, successor!.id)).returning();
      await db.update(issues).set({ executionRunId: successor!.id, checkoutRunId: successor!.id }).where(eq(issues.id, run.issueId!));
    }
    expect(await boundRetries().retries.scheduleBoundedRetryForRun(failed!, agent, { now }))
      .toMatchObject({ outcome: "retry_exhausted", maxAttempts: 10 });
  });

  it("keeps an answered interaction through a storage outage wait", async () => {
    const { run, agent } = await fixture();
    const snapshot = { ...run.contextSnapshot, interactionId: "interaction-1", interactionStatus: "answered", interactionKind: "ask_user_questions",
      mutation: "interaction", wakeReason: "issue_commented" };
    const [failed] = await db.update(heartbeatRuns).set({ errorCode: "storage_unavailable", contextSnapshot: snapshot })
      .where(eq(heartbeatRuns.id, run.id)).returning();
    expect((await boundRetries().retries.scheduleBoundedRetryForRun(failed!, agent, { now })).outcome).toBe("scheduled");
    const [successor] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id));
    expect(successor).toMatchObject({ scheduledRetryReason: "storage_unavailable_wait" });
    expect(isResolvedInteractionContinuationWakeContext(successor!.contextSnapshot)).toBe(true);
    const [wake] = await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.id, successor!.wakeupRequestId!));
    expect(wake!.payload).toMatchObject({ mutation: "interaction", interactionId: "interaction-1", retryReason: "storage_unavailable_wait" });
  });

  it("resolves current skills on a retry while retaining the failed attempt snapshot", async () => {
    const {run,agent}=await fixture();
    const snapshot={...run.contextSnapshot,skillVersions:{"company/review":"v1"},skillSelectionSnapshot:true,shadowedSkills:[{key:"old",shadowedBy:"company/review"}]};
    await db.update(heartbeatRuns).set({contextSnapshot:snapshot}).where(eq(heartbeatRuns.id,run.id));
    await db.update(agents).set({adapterConfig:writePaperclipSkillSyncPreference({},[{key:"company/review",versionId:"v2"}])}).where(eq(agents.id,agent.id));
    const result=await boundRetries().retries.scheduleBoundedRetryForRun({...run,contextSnapshot:snapshot},agent,{now,random:()=>0});
    expect(result.outcome).toBe("scheduled");
    const [successor]=await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId,run.id));
    expect(successor!.contextSnapshot).not.toHaveProperty("skillVersions");
    expect(successor!.contextSnapshot).not.toHaveProperty("skillSelectionSnapshot");
    expect(successor!.contextSnapshot).not.toHaveProperty("shadowedSkills");
    const [history]=await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id,run.id));
    expect(history!.contextSnapshot).toEqual(snapshot);
  });
  it("cancelled disposition work never gains automatic retry authority from a new task state", async () => {
    const { run, agent } = await fixture();
    const [cancelled] = await db.update(heartbeatRuns).set({ status: "cancelled", errorCode: "legacy_disposition_repair_suppressed",
      contextSnapshot: { ...run.contextSnapshot, dispositionRepairSourceRunId: randomUUID(), executionContinuation: { messages: [{ body: "OLD INPUT" }] } },
    }).where(eq(heartbeatRuns.id, run.id)).returning();
    const retries = boundRetries().retries;
    expect(await retries.scheduleBoundedRetryForRun(cancelled, agent)).toMatchObject({ outcome: "not_scheduled", errorCode: "retry_source_cancelled" });
    expect(await retries.scheduleBoundedRetry(cancelled.id)).toMatchObject({ outcome: "not_scheduled", errorCode: "retry_source_cancelled" });
    // The stale caller's failed snapshot cannot race past the durable cancellation.
    expect(await retries.scheduleBoundedRetryForRun(run, agent)).toMatchObject({ outcome: "not_scheduled", errorCode: "retry_source_cancelled" });
    expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id))).toHaveLength(0);
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, run.id)))[0]).toEqual(cancelled);
  });

  it("suppresses an already persisted scheduled retry when its source was cancelled", async () => {
    const { run } = await fixture();
    const { retries } = boundRetries();
    const scheduled = await retries.scheduleBoundedRetry(run.id, { now, delayMs: 60_000 });
    if (scheduled.outcome !== "scheduled") throw new Error("Expected retry fixture");
    await db.update(heartbeatRuns).set({ status: "cancelled", errorCode: "legacy_disposition_repair_suppressed" }).where(eq(heartbeatRuns.id, run.id));
    expect(await retries.promoteDueScheduledRetries(scheduled.dueAt)).toEqual({ promoted: 0, runIds: [] });
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, scheduled.run.id)))[0])
      .toMatchObject({ status: "cancelled", errorCode: "retry_source_cancelled", startedAt: null });
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, run.id)))[0]?.status).toBe("cancelled");
  });
  it("suppresses an already queued retry when Stop wins after promotion", async () => {
    const { run } = await fixture();
    const { retries } = boundRetries();
    const scheduled = await retries.scheduleBoundedRetry(run.id, { now, delayMs: 60_000 });
    if (scheduled.outcome !== "scheduled") throw new Error("Expected retry fixture");
    expect(await retries.promoteDueScheduledRetries(scheduled.dueAt)).toEqual({ promoted: 1, runIds: [scheduled.run.id] });
    await db.update(heartbeatRuns).set({ status: "cancelled", resultJson: {
      ...run.resultJson, executionCancellation: { state: "requested" },
    } }).where(eq(heartbeatRuns.id, run.id));
    expect(await createRunDispatch(db).cancelStaleQueuedRun({ companyId: run.companyId,
      runId: scheduled.run.id, expectedStatus: "queued", now: scheduled.dueAt,
    })).toMatchObject({ outcome: "cancelled", errorCode: "retry_source_cancelled" });
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, scheduled.run.id)))[0])
      .toMatchObject({ status: "cancelled", startedAt: null });
  });
  it.each(["schedule", "scheduled", "queued"] as const)("cancelled ancestor cannot be laundered through a FAILED child at %s admission", async phase => {
    const { run, agent } = await fixture();
    const [failedChild] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: run.agentId,
      scopeKind: "issue", issueId: run.issueId, status: "failed", retryOfRunId: run.id,
      scheduledRetryReason: "transient_failure", contextSnapshot: run.contextSnapshot,
      resultJson: run.resultJson, errorCode: run.errorCode,
    }).returning();
    const { retries } = boundRetries();
    const scheduled = phase === "schedule" ? null : await retries.scheduleBoundedRetry(failedChild.id, { now, delayMs: 60_000 });
    if (phase !== "schedule" && scheduled?.outcome !== "scheduled") throw new Error("Expected retry fixture");
    if (phase === "queued" && scheduled?.outcome === "scheduled") await retries.promoteDueScheduledRetries(scheduled.dueAt);
    await db.update(heartbeatRuns).set({ status: "cancelled", resultJson: {
      ...run.resultJson, executionCancellation: { state: "requested" },
    } }).where(eq(heartbeatRuns.id, run.id));
    if (phase === "schedule") expect(await retries.scheduleBoundedRetryForRun(failedChild, agent))
      .toMatchObject({ outcome: "not_scheduled", errorCode: "retry_source_cancelled" });
    else if (scheduled?.outcome === "scheduled") {
      if (phase === "scheduled") expect(await retries.promoteDueScheduledRetries(scheduled.dueAt)).toEqual({ promoted: 0, runIds: [] });
      else expect(await createRunDispatch(db).cancelStaleQueuedRun({ companyId: run.companyId,
        runId: scheduled.run.id, expectedStatus: "queued", now: scheduled.dueAt,
      })).toMatchObject({ outcome: "cancelled", errorCode: "retry_source_cancelled" });
      expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, scheduled.run.id)))[0])
        .toMatchObject({ status: "cancelled", errorCode: "retry_source_cancelled", startedAt: null });
    }
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, failedChild.id)))[0]).toEqual(failedChild);
  });

  async function independentComment(run: Run, extra: Partial<typeof issueComments.$inferInsert> = {}) {
    const [comment] = await db.insert(issueComments).values({ companyId: run.companyId, issueId: run.issueId!,
      authorType: "user", authorUserId: "owner", body: "A distinct authorized input", ...extra,
    }).returning();
    return comment;
  }

  async function mainChat(run: Run) {
    const projectId = randomUUID();
    const [main] = await db.insert(agents).values({ companyId: run.companyId, name: "Project main",
      adapterType: "ccpocket_bridge", adapterConfig: { role: "main", projectId }, status: "idle" }).returning();
    await db.insert(projects).values({ id: projectId, companyId: run.companyId, name: "Project", leadAgentId: main.id });
    await db.update(issues).set({ projectId, createdByAgentId: main.id, identifier: "TEST-1" }).where(eq(issues.id, run.issueId!));
    const [chat] = await db.insert(issues).values({ companyId: run.companyId, projectId, title: "Main Chat",
      assigneeAgentId: main.id, conversationAgentId: main.id, conversationUserId: "owner",
      conversationState: "waiting", status: "in_review" }).returning();
    await db.insert(chatTaskHandoffs).values({ companyId: run.companyId, taskId: run.issueId!,
      conversationId: chat.id, agentId: main.id, sessionGeneration: chat.conversationSessionGeneration });
    return { main, chat };
  }

  it("HOM-1177 continues a stranded success twice and posts one existing main Chat notice", async () => {
    const { run, agent, issue } = await fixture();
    const { main, chat } = await mainChat(run);
    const first = new Date(Date.now() - 8 * 60 * 60_000);
    await db.update(heartbeatRuns).set({
      status: "succeeded", runtimeMode: "native", nativeIssueId: issue.id,
      errorCode: null, resultJson: {}, createdAt: first, finishedAt: first,
    }).where(eq(heartbeatRuns.id, run.id));
    await db.update(issues).set({ executionRunId: null, checkoutRunId: null, updatedAt: first })
      .where(eq(issues.id, issue.id));

    const enqueueWakeup = vi.fn<Parameters<typeof recoveryService>[1]["enqueueWakeup"]>(async (agentId, options) => {
      expect(agentId).toBe(agent.id);
      expect(options?.contextSnapshot?.source).toBe(STRANDED_SUCCEEDED_IN_PROGRESS_SOURCE);
      const at = new Date(first.getTime() + Number(options?.contextSnapshot?.strandedSucceededAttempt) * 60 * 60_000);
      const [successor] = await db.insert(heartbeatRuns).values({
        companyId: run.companyId, agentId, runtimeMode: "native", status: "succeeded",
        issueId: issue.id, nativeIssueId: issue.id, scopeKind: "issue", contextSnapshot: options?.contextSnapshot,
        createdAt: at, finishedAt: at, startedAt: at,
      }).returning();
      return successor!;
    });
    const recovery = recoveryService(db, { enqueueWakeup });
    const sweep = () => recovery.reconcileStrandedAssignedIssues({
      companyId: run.companyId, issueId: issue.id, skipRelatedRecovery: true,
    });

    expect(await sweep()).toMatchObject({ continuationRequeued: 1, escalated: 0 });
    expect(await sweep()).toMatchObject({ continuationRequeued: 1, escalated: 0 });
    await db.execute(sql`alter table agent_wakeup_requests add constraint test_reject_stall_notice
      check (reason <> 'worker_task_stalled') not valid`);
    try {
      expect(await sweep()).toMatchObject({ continuationRequeued: 0, escalated: 0 });
      expect(await db.select().from(issueComments).where(eq(issueComments.issueId, chat.id))).toEqual([]);
      const [taskAfterWriteFailure] = await db.select().from(issues).where(eq(issues.id, issue.id));
      expect(taskAfterWriteFailure?.status).toBe("in_progress");
    } finally {
      await db.execute(sql`alter table agent_wakeup_requests drop constraint test_reject_stall_notice`);
    }
    expect(await sweep()).toMatchObject({ continuationRequeued: 0, escalated: 1 });
    expect(await sweep()).toMatchObject({ continuationRequeued: 0, escalated: 0 });
    await db.update(issues).set({ hiddenAt: new Date() }).where(eq(issues.id, chat.id));
    expect(await sweep()).toMatchObject({ continuationRequeued: 0, escalated: 0 });
    expect(enqueueWakeup).toHaveBeenCalledTimes(2);
    expect(enqueueWakeup.mock.calls.map(([, options]) => options?.contextSnapshot?.strandedSucceededAttempt))
      .toEqual([1, 2]);
    expect(await db.select().from(issueComments).where(eq(issueComments.issueId, chat.id)))
      .toEqual([expect.objectContaining({ body: expect.stringContaining("stranded_succeeded_attempts_exhausted") })]);
    expect(await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.agentId, main.id)))
      .toEqual([expect.objectContaining({ reason: "worker_task_stalled" })]);
    const [task] = await db.select().from(issues).where(eq(issues.id, issue.id));
    expect(task).toMatchObject({ status: "in_progress", assigneeAgentId: agent.id });
  });

  it.each(["acknowledged", "rejected", "uncertain", "sending"] as const)(
    "HOM-1145 retries inactivity after a %s worker instruction receipt", async deliveryStatus => {
      const { run, agent } = await fixture();
      const { main } = await mainChat(run);
      const [sender] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: main.id,
        status: "running" }).returning();
      const comment = await independentComment(run, { authorType: "agent", authorUserId: null, authorAgentId: main.id,
        createdByRunId: sender.id, metadata: { version: 1, sections: [], authorizationReason: "allow_scoped_agent_write" } });
      await db.insert(agentWakeupRequests).values({ id: comment.id, companyId: run.companyId, agentId: agent.id,
        source: "automation", reason: "worker_instruction", status: "skipped", runId: run.id,
        payload: { issueId: run.issueId, deliveryStatus } });
      const [inactive] = await db.update(heartbeatRuns).set({ status: "cancelled", errorCode: "inactivity_timeout" })
        .where(eq(heartbeatRuns.id, run.id)).returning();
      const { retries } = boundRetries();
      const scheduled = await retries.scheduleBoundedRetryForRun(inactive, agent, { now });
      expect(scheduled).toMatchObject({ outcome: "scheduled" });
      if (scheduled.outcome !== "scheduled") throw new Error("Expected scheduled retry");
      if (deliveryStatus === "acknowledged") expect(scheduled.run.contextSnapshot?.wakeCommentIds).toBeUndefined();
      else expect(scheduled.run.contextSnapshot).toMatchObject({ wakeCommentIds: [comment.id], commentIds: [comment.id] });
      expect(await retries.promoteDueScheduledRetries(scheduled.dueAt)).toEqual({ promoted: 1, runIds: [scheduled.run.id] });
    },
  );

  it.each(["retry_input_superseded", "retry_source_cancelled"] as const)(
    "HOM-1145 recovery can dispatch through a prior %s gate decision", async errorCode => {
      const { run, issue } = await fixture();
      await db.update(heartbeatRuns).set({ status: "cancelled", errorCode: "inactivity_timeout" }).where(eq(heartbeatRuns.id, run.id));
      const comment = await independentComment(run);
      await db.insert(agentWakeupRequests).values({ id: comment.id, companyId: run.companyId, agentId: run.agentId,
        source: "automation", reason: "worker_instruction", status: "skipped", runId: run.id,
        payload: { issueId: issue.id, deliveryStatus: "uncertain" } });
      const [denied] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: run.agentId,
        scopeKind: "issue", issueId: issue.id, status: "cancelled", errorCode, retryOfRunId: run.id,
        contextSnapshot: run.contextSnapshot }).returning();
      const [recovery] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: run.agentId,
        scopeKind: "issue", issueId: issue.id, status: "queued", invocationSource: "automation", retryOfRunId: denied.id,
        contextSnapshot: { issueId: issue.id, wakeReason: "issue_recovery_action_restored", retryOfRunId: denied.id } }).returning();
      const check = () => createRunDispatch(db).cancelStaleQueuedRun({ companyId: run.companyId,
        runId: recovery.id, expectedStatus: "queued", now });
      expect(await check()).toMatchObject({ outcome: "not_stale",
        contextSnapshot: { wakeCommentIds: [comment.id], commentIds: [comment.id] } });
      await db.update(heartbeatRuns).set({ errorCode: "operator_interrupted" }).where(eq(heartbeatRuns.id, run.id));
      expect(await check()).toMatchObject({ outcome: "cancelled", errorCode: "retry_source_cancelled" });
    },
  );

  it("notifies and wakes the main Chat once after repeated refusals of the same stopped worker episode", async () => {
    const { run, agent } = await fixture();
    const { main, chat } = await mainChat(run);
    await independentComment(run);
    const { retries } = boundRetries();
    const reject = () => retries.scheduleBoundedRetryForRun(run, agent, { now });
    const [live] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: agent.id,
      issueId: run.issueId, scopeKind: "issue", status: "queued" }).returning();
    await reject();
    expect(await db.select().from(issueComments).where(eq(issueComments.issueId, chat.id))).toEqual([]);
    await db.delete(heartbeatRuns).where(eq(heartbeatRuns.id, live.id));
    await Promise.all([reject(), reject()]);
    const notices = await db.select().from(issueComments).where(eq(issueComments.issueId, chat.id));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ authorType: "system", presentation: { kind: "system_notice" } });
    for (const text of ["/issues/TEST-1", "retry_input_superseded", run.id, "continue TEST-1", "改派"]) {
      expect(notices[0].body).toContain(text);
    }
    const wakes = await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.agentId, main.id));
    expect(wakes).toEqual([expect.objectContaining({ reason: "worker_task_stalled",
      idempotencyKey: expect.stringContaining(run.issueId!),
      payload: expect.objectContaining({ issueId: chat.id, commentId: notices[0].id,
        _paperclipWakeContext: expect.objectContaining({ wakeCommentIds: [notices[0].id] }) }) })]);
    // Drive the real inbox admission without starting a provider.
    const heartbeat = legacy.heartbeatService(db, {
      runtimeEnv: {},
      runStartHandover: { isYielding: () => true, refreshIfStale: () => null },
    });
    const scope = { companyId: run.companyId, requestId: wakes[0].id };
    // HOM-1170: delivery waits out the settle window before its recheck.
    await db.update(agentWakeupRequests).set({ requestedAt: new Date(Date.now() - 60_000) }).where(eq(agentWakeupRequests.id, wakes[0].id));
    await Promise.all([heartbeat.resumeDeferredExecutionReceipts(scope), heartbeat.resumeDeferredExecutionReceipts(scope)]);
    const mainRuns = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, main.id));
    expect(mainRuns).toEqual([expect.objectContaining({
      issueId: chat.id, status: "queued", contextSnapshot: expect.objectContaining({
        wakeReason: "worker_task_stalled", wakeCommentId: notices[0].id, wakeCommentIds: [notices[0].id],
      }),
    })]);
    expect((await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.id, wakes[0].id)))[0])
      .toMatchObject({ status: "coalesced", runId: mainRuns[0].id });

  });

  // HOM-1170: one saved notice wake, rechecked at every delivery attempt.
  async function stallNotice() {
    const { run, agent } = await fixture();
    const { main, chat } = await mainChat(run);
    await independentComment(run);
    await boundRetries().retries.scheduleBoundedRetryForRun(run, agent, { now });
    const [wake] = await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.agentId, main.id));
    expect(wake).toMatchObject({ reason: "worker_task_stalled", status: "deferred_issue_execution",
      payload: expect.objectContaining({ workerStall: { sourceRunId: run.id, workerAgentId: agent.id, transientStreak: false } }) });
    const heartbeat = legacy.heartbeatService(db, {
      runtimeEnv: {},
      runStartHandover: { isYielding: () => true, refreshIfStale: () => null },
    });
    const age = () => db.update(agentWakeupRequests).set({ requestedAt: new Date(Date.now() - 60_000) })
      .where(eq(agentWakeupRequests.id, wake.id));
    const mainWakes = () => db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.agentId, main.id));
    const mainRuns = () => db.select().from(heartbeatRuns).where(eq(heartbeatRuns.agentId, main.id));
    const busyMain = async () => {
      const [busy] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: main.id, scopeKind: "issue",
        issueId: chat.id, status: "running", startedAt: new Date(), contextSnapshot: { issueId: chat.id } }).returning();
      await db.update(issues).set({ executionRunId: busy.id, executionLockedAt: new Date() }).where(eq(issues.id, chat.id));
      return busy;
    };
    const finish = async (mainRun: Run) => {
      await db.update(heartbeatRuns).set({ status: "succeeded", finishedAt: new Date() }).where(eq(heartbeatRuns.id, mainRun.id));
      // The main's own release drain, without starting a provider.
      await createReleaseIssueExecution({
        issueLock: createPostgresWakeQueueAdapter(db, {
          resolveResponsibleUserId: async () => "owner",
          getRoutineEnv: async () => ({ routineId: null, env: null, responsibleUserId: null }),
          resolveSessionBeforeForWakeup: async () => null,
        } as never),
        recovery: { escalateStrandedAssignedIssue: async () => undefined, escalateStrandedRecoveryIssueInPlace: async () => undefined } as never,
      })({ companyId: mainRun.companyId, runId: mainRun.id, now: new Date() });
    };
    return { run, agent, main, chat, wake, heartbeat, scope: { companyId: run.companyId, requestId: wake.id },
      age, mainWakes, mainRuns, busyMain, finish };
  }

  it("HOM-1170 keeps one notice wake across busy rescans and delivers it once after the main's turn", async () => {
    const notice = await stallNotice();
    await notice.age();
    const busy = await notice.busyMain();
    for (let pass = 0; pass < 3; pass += 1) await notice.heartbeat.resumeDeferredExecutionReceipts(notice.scope);
    await notice.heartbeat.resumeDeferredExecutionReceipts({ companyId: notice.run.companyId });
    expect(await notice.mainWakes()).toEqual([expect.objectContaining({ id: notice.wake.id, status: "deferred_issue_execution" })]);

    await notice.finish(busy);
    const delivered = (await notice.mainRuns()).filter(row => row.id !== busy.id);
    expect(delivered).toEqual([expect.objectContaining({ issueId: notice.chat.id, status: "queued",
      contextSnapshot: expect.objectContaining({ wakeCommentIds: [notice.wake.payload?.commentId] }) })]);

    // The delivered turn ends. Later rescans and releases find nothing to resend.
    await notice.finish(delivered[0]);
    await notice.heartbeat.resumeDeferredExecutionReceipts({ companyId: notice.run.companyId });
    expect(await notice.mainRuns()).toHaveLength(2);
    expect(await notice.mainWakes()).toEqual([expect.objectContaining({ id: notice.wake.id, runId: delivered[0].id })]);
  });

  it.each([
    ["queued", "newer_work", "sweeper"], ["running", "newer_work", "release"],
    ["succeeded", "newer_success", "sweeper"], ["running", "newer_work", "legacy"],
  ] as const)("HOM-1170 settles a notice superseded by %s worker work (%s via %s)", async (status, cause, path) => {
    const notice = await stallNotice();
    if (path === "legacy") {
      // Notices saved before HOM-1170 keep their source run only in the comment.
      await db.update(agentWakeupRequests).set({ payload: sql`${agentWakeupRequests.payload} - 'workerStall'` })
        .where(eq(agentWakeupRequests.id, notice.wake.id));
    }
    await notice.age();
    const busy = path === "release" ? await notice.busyMain() : null;
    if (busy) await notice.heartbeat.resumeDeferredExecutionReceipts(notice.scope);
    await db.insert(heartbeatRuns).values({ companyId: notice.run.companyId, agentId: notice.agent.id, scopeKind: "issue",
      issueId: notice.run.issueId, status, startedAt: status === "queued" ? null : new Date(),
      finishedAt: status === "succeeded" ? new Date() : null, contextSnapshot: { issueId: notice.run.issueId } });
    if (busy) await notice.finish(busy);
    else await Promise.all([notice.heartbeat.resumeDeferredExecutionReceipts(notice.scope),
      notice.heartbeat.resumeDeferredExecutionReceipts(notice.scope)]);

    expect(await notice.mainWakes()).toEqual([expect.objectContaining({ id: notice.wake.id, status: "skipped",
      error: "worker_stall_resolved", runId: null,
      payload: expect.objectContaining({ workerStallResolution: expect.objectContaining({ cause }) }) })]);
    expect((await notice.mainRuns()).filter(row => row.id !== busy?.id)).toEqual([]);
    expect(await db.select({ id: issueComments.id }).from(issueComments).where(eq(issueComments.issueId, notice.chat.id)))
      .toEqual([{ id: notice.wake.payload?.commentId }]);
    await notice.heartbeat.resumeDeferredExecutionReceipts({ companyId: notice.run.companyId });
    expect((await notice.mainRuns()).filter(row => row.id !== busy?.id)).toEqual([]);
  });

  it("HOM-1170 settles a notice while the stalled task waits on an external run", async () => {
    const notice = await stallNotice();
    await notice.age();
    await db.insert(issueExternalWaits).values({ companyId: notice.run.companyId, issueId: notice.run.issueId!,
      agentId: notice.agent.id, service: "long-running-harness", externalRef: "lrh-run" });
    await notice.heartbeat.resumeDeferredExecutionReceipts(notice.scope);
    expect(await notice.mainWakes()).toEqual([expect.objectContaining({ status: "skipped", error: "worker_stall_resolved",
      payload: expect.objectContaining({ workerStallResolution: expect.objectContaining({ cause: "external_wait" }) }) })]);
    expect(await notice.mainRuns()).toEqual([]);
  });

  it("HOM-1170 holds a fresh notice for its settle window and reports the deadline", async () => {
    const notice = await stallNotice();
    const onDeferredDeadline = vi.fn<(at: number) => void>();
    await notice.heartbeat.resumeDeferredExecutionReceipts({ ...notice.scope, onDeferredDeadline });
    expect(onDeferredDeadline).toHaveBeenCalledWith(notice.wake.requestedAt.getTime() + 15_000);
    expect(await notice.mainWakes()).toEqual([expect.objectContaining({ status: "deferred_issue_execution" })]);
    expect(await notice.mainRuns()).toEqual([]);
    // A release inside the window keeps the notice for the sweeper.
    const busy = await notice.busyMain();
    await notice.finish(busy);
    expect(await notice.mainWakes()).toEqual([expect.objectContaining({ status: "deferred_issue_execution" })]);
    expect((await notice.mainRuns()).filter(row => row.id !== busy.id)).toEqual([]);
    await notice.age();
    await notice.heartbeat.resumeDeferredExecutionReceipts(notice.scope);
    expect((await notice.mainRuns()).filter(row => row.id !== busy.id)).toEqual([
      expect.objectContaining({ issueId: notice.chat.id, status: "queued" })]);
  });

  it("HOM-1170 still notifies once for a real new stall after newer work settled the first notice", async () => {
    const notice = await stallNotice();
    await notice.age();
    // A new provider attempt supersedes the first notice.
    const [attempt] = await db.insert(heartbeatRuns).values({ companyId: notice.run.companyId, agentId: notice.agent.id,
      scopeKind: "issue", issueId: notice.run.issueId, status: "running", startedAt: new Date(),
      contextSnapshot: { issueId: notice.run.issueId } }).returning();
    await notice.heartbeat.resumeDeferredExecutionReceipts(notice.scope);
    expect(await notice.mainWakes()).toEqual([expect.objectContaining({ id: notice.wake.id, status: "skipped",
      payload: expect.objectContaining({ workerStallResolution: expect.objectContaining({ cause: "newer_work" }) }) })]);

    // That attempt also stops with nobody continuing it: a new episode.
    await db.update(heartbeatRuns).set({ status: "failed", finishedAt: new Date(), errorCode: "adapter_failed" })
      .where(eq(heartbeatRuns.id, attempt.id));
    const { maybePostWorkerTaskStalledNotice } = await import("../recovery/worker-task-stalled-notice.js");
    const input = { companyId: notice.run.companyId, issueId: notice.run.issueId, run: attempt, errorCode: "retry_input_superseded" };
    await Promise.all([maybePostWorkerTaskStalledNotice(db, input), maybePostWorkerTaskStalledNotice(db, input)]);
    const fresh = (await notice.mainWakes()).filter(row => row.id !== notice.wake.id);
    expect(fresh).toEqual([expect.objectContaining({ status: "deferred_issue_execution",
      payload: expect.objectContaining({ workerStall: expect.objectContaining({ sourceRunId: attempt.id }) }) })]);
    await db.update(agentWakeupRequests).set({ requestedAt: new Date(Date.now() - 60_000) })
      .where(eq(agentWakeupRequests.id, fresh[0].id));
    const rescan = { companyId: notice.run.companyId };
    await Promise.all([notice.heartbeat.resumeDeferredExecutionReceipts(rescan), notice.heartbeat.resumeDeferredExecutionReceipts(rescan)]);
    const delivered = await notice.mainRuns();
    expect(delivered).toEqual([expect.objectContaining({ issueId: notice.chat.id, status: "queued",
      contextSnapshot: expect.objectContaining({ wakeCommentIds: [fresh[0].payload?.commentId] }) })]);
    await notice.finish(delivered[0]);
    await notice.heartbeat.resumeDeferredExecutionReceipts(rescan);
    expect(await notice.mainRuns()).toHaveLength(1);
    expect((await notice.mainWakes()).find(row => row.id === notice.wake.id)).toMatchObject({ status: "skipped", runId: null });
  });

  it("does not notify the main Chat for an Owner Stop behind a prior retry denial", async () => {
    const { run, agent } = await fixture();
    const { chat } = await mainChat(run);
    await db.update(heartbeatRuns).set({ status: "cancelled", errorCode: "operator_interrupted" }).where(eq(heartbeatRuns.id, run.id));
    const [denied] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: agent.id,
      scopeKind: "issue", issueId: run.issueId, status: "cancelled", errorCode: "retry_input_superseded",
      retryOfRunId: run.id, contextSnapshot: run.contextSnapshot }).returning();
    expect(await boundRetries().retries.scheduleBoundedRetryForRun(denied, agent, { now }))
      .toMatchObject({ outcome: "not_scheduled", errorCode: "retry_source_cancelled" });
    expect(await db.select().from(issueComments).where(eq(issueComments.issueId, chat.id))).toEqual([]);
  });

  it("notifies the main Chat at the fifth transient failure and keeps the original task notice", async () => {
    const { run } = await fixture();
    const { chat } = await mainChat(run);
    const { maybePostTransientFailureStreakNotice } = await import("../recovery/transient-failure-notice.js");
    const input = { companyId: run.companyId, issueId: run.issueId, run };
    await maybePostTransientFailureStreakNotice(db, { ...input, consecutiveFailures: 4 });
    expect(await db.select().from(issueComments)).toEqual([]);
    await maybePostTransientFailureStreakNotice(db, { ...input, consecutiveFailures: 5 });
    await maybePostTransientFailureStreakNotice(db, { ...input, consecutiveFailures: 5 });
    expect(await db.select().from(issueComments).where(eq(issueComments.issueId, run.issueId!))).toHaveLength(1);
    expect(await db.select().from(issueComments).where(eq(issueComments.issueId, chat.id))).toHaveLength(1);
  });

  it("independent input committed before recovery wake fences FAILED retry scheduling under the issue lock", async () => {
    const { run, agent, issue } = await fixture();
    let release!: () => void, locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const commit = new Promise<void>(resolve => { release = resolve; });
    const writer = db.transaction(async tx => {
      await tx.select().from(issues).where(eq(issues.id, issue.id)).for("update");
      await tx.insert(issueComments).values({ companyId: run.companyId, issueId: issue.id,
        authorType: "user", authorUserId: "owner", body: "Fresh independent comment, no wake yet" });
      await tx.update(issues).set({ status: "todo", executionRunId: null, checkoutRunId: null }).where(eq(issues.id, issue.id));
      locked(); await commit;
    });
    await ready;
    const attempt = boundRetries().retries.scheduleBoundedRetryForRun(run, agent);
    try {
      await vi.waitFor(async () => {
        const rows = await db.$client.unsafe("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
        expect(rows[0].n).toBeGreaterThan(0);
      });
    } finally { release(); }
    await writer;
    expect(await attempt).toMatchObject({ outcome: "not_scheduled", errorCode: "retry_input_superseded" });
    expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id))).toHaveLength(0);
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, run.id)))[0]).toEqual(run);
    expect(await db.select().from(agentWakeupRequests)).toHaveLength(0);
  });

  it.each(["scheduled", "queued"] as const)("independent input suppresses a persisted %s FAILED retry without changing its source", async phase => {
    const { run } = await fixture();
    const { retries } = boundRetries();
    const scheduled = await retries.scheduleBoundedRetry(run.id, { now, delayMs: 60_000 });
    if (scheduled.outcome !== "scheduled") throw new Error("Expected retry fixture");
    if (phase === "queued") expect(await retries.promoteDueScheduledRetries(scheduled.dueAt))
      .toEqual({ promoted: 1, runIds: [scheduled.run.id] });
    await independentComment(run);
    if (phase === "scheduled") expect(await retries.promoteDueScheduledRetries(scheduled.dueAt))
      .toEqual({ promoted: 0, runIds: [] });
    else expect(await createRunDispatch(db).cancelStaleQueuedRun({ companyId: run.companyId,
      runId: scheduled.run.id, expectedStatus: "queued", now: scheduled.dueAt,
    })).toMatchObject({ outcome: "cancelled", errorCode: "retry_input_superseded" });
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, scheduled.run.id)))[0])
      .toMatchObject({ status: "cancelled", errorCode: "retry_input_superseded", startedAt: null });
    expect((await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, run.id)))[0]).toEqual(run);
  });

  it("independent input cannot be hidden by a later failed retry descendant or stale caller context", async () => {
    const { run, agent } = await fixture();
    const comment = await independentComment(run);
    const [child] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: run.agentId,
      scopeKind: "issue", issueId: run.issueId, status: "failed", retryOfRunId: run.id,
      contextSnapshot: run.contextSnapshot, resultJson: run.resultJson, errorCode: run.errorCode,
    }).returning();
    expect(await boundRetries().retries.scheduleBoundedRetryForRun({ ...child,
      contextSnapshot: { ...child.contextSnapshot, commentId: comment.id, wakeCommentIds: [comment.id] } }, agent))
      .toMatchObject({ outcome: "not_scheduled", errorCode: "retry_input_superseded" });
  });

  it("independent project main input supersedes worker retry but worker results and answered interactions do not", async () => {
    const { run, agent, issue } = await fixture();
    await independentComment(run, { authorType: "agent", authorUserId: null, authorAgentId: agent.id, createdByRunId: run.id });
    await independentComment(run, { authorType: "user", createdByRunId: run.id });
    await independentComment(run, { origin: "fast_response" });
    await db.insert(issueThreadInteractions).values({ companyId: run.companyId, issueId: issue.id,
      kind: "question", status: "resolved", resolvedByUserId: "owner", resolvedAt: new Date(),
      payload: { question: "Approve?" } as never, result: { answer: "yes" } as never });
    const { retries } = boundRetries();
    const scheduled = await retries.scheduleBoundedRetry(run.id, { now, delayMs: 60_000 });
    expect(scheduled.outcome).toBe("scheduled");
    const [main] = await db.insert(agents).values({ companyId: run.companyId, name: "Project main", adapterType: "ccpocket_bridge", status: "active" }).returning();
    const [project] = await db.insert(projects).values({ companyId: run.companyId, name: "Project", leadAgentId: main.id }).returning();
    await db.update(issues).set({ projectId: project.id }).where(eq(issues.id, issue.id));
    const [mainRun] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: main.id, status: "running" }).returning();
    await independentComment(run, { authorType: "agent", authorUserId: null, authorAgentId: main.id,
      createdByRunId: mainRun.id, metadata: { version: 1, sections: [{ kind: "text", body: "New instruction" }] as never,
        authorizationReason: "allow_scoped_agent_write" } });
    expect(await retries.scheduleBoundedRetryForRun(run, agent)).toMatchObject({ outcome: "not_scheduled", errorCode: "retry_input_superseded" });
  });

  it("independent input keeps its own fresh run retry authority and never lends it to old failed input", async () => {
    const { run, agent } = await fixture();
    const comment = await independentComment(run);
    const [fresh] = await db.insert(heartbeatRuns).values({ companyId: run.companyId, agentId: run.agentId,
      scopeKind: "issue", issueId: run.issueId, status: "failed", errorCode: run.errorCode, resultJson: run.resultJson,
      contextSnapshot: { issueId: run.issueId, commentId: comment.id, wakeCommentId: comment.id, wakeCommentIds: [comment.id] },
    }).returning();
    expect(await boundRetries().retries.scheduleBoundedRetryForRun(fresh, agent)).toMatchObject({ outcome: "scheduled" });
    expect(await boundRetries().retries.scheduleBoundedRetryForRun(run, agent)).toMatchObject({ outcome: "not_scheduled", errorCode: "retry_input_superseded" });
  });

  it("bounded blocker repair cannot obtain a transient retry budget", async () => {
    const { run, agent } = await fixture();
    const contextSnapshot = { ...run.contextSnapshot, wakeReason: "original_main_blocker", mainBlockerActionId: randomUUID() };
    await db.update(heartbeatRuns).set({ contextSnapshot }).where(eq(heartbeatRuns.id, run.id));
    expect(await boundRetries().retries.scheduleBoundedRetryForRun({ ...run, contextSnapshot }, agent))
      .toMatchObject({ outcome: "not_scheduled", errorCode: "main_blocker_owns_recovery" });
    expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.retryOfRunId, run.id))).toHaveLength(0);
  });

  it("reuses one successor across concurrent factories and keeps writes committed before callbacks", async () => {
    const { run, agent, issue, companyId } = await fixture();
    const first = boundRetries(), second = boundRetries();
    for (const binding of [first, second]) {
      binding.deps.appendRunEvent.mockImplementation(async (_source, event) => {
        const retryId = event.payload?.retryRunId;
        expect(typeof retryId).toBe("string");
        expect(await binding.deps.getRun(retryId as string)).toMatchObject({ retryOfRunId: run.id });
      });
    }
    const results = await Promise.all([
      first.retries.scheduleBoundedRetryForRun(run, agent, { now, random: () => 0 }),
      second.retries.scheduleBoundedRetryForRun(run, agent, { now, random: () => 0 }),
    ]);
    expect(results.every((result) => result.outcome === "scheduled")).toBe(true);
    const successors = await db.select().from(heartbeatRuns).where(and(eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.retryOfRunId, run.id)));
    expect(successors).toHaveLength(1);
    const successor = successors[0];
    expect(successor).toMatchObject({
      status: "scheduled_retry", issueId: issue.id, responsibleUserId: "retry-user",
      scheduledRetryAttempt: 1, scheduledRetryReason: "transient_failure",
    });
    expect(successor.contextSnapshot).toMatchObject({ retryOfRunId: run.id, codexTransientFallbackMode: "same_session" });
    expect(first.deps.resolveResponsibleUserIdForRunContext).toHaveBeenCalledWith(run, expect.objectContaining({ retryOfRunId: run.id }));
    const [locked] = await db.select().from(issues).where(eq(issues.id, issue.id));
    expect(locked).toMatchObject({ executionRunId: successor.id, checkoutRunId: null });
    expect(await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.runId, successor.id))).toHaveLength(1);
    expect(await boundRetries().retries.scheduleBoundedRetry(run.id, { now })).toMatchObject({ outcome: "scheduled", run: { id: successor.id }, reusedExisting: true });
    expect(first.deps.appendRunEvent).toHaveBeenCalledTimes(1);
    expect(second.deps.appendRunEvent).toHaveBeenCalledTimes(1);
  });

  it("promotes only due retries and publishes after commit", async () => {
    const { run } = await fixture();
    const { retries, deps } = boundRetries();
    const scheduled = await retries.scheduleBoundedRetry(run.id, { now, delayMs: 60_000 });
    expect(scheduled.outcome).toBe("scheduled");
    if (scheduled.outcome !== "scheduled") throw new Error("Expected retry");
    expect(await retries.promoteDueScheduledRetries(now)).toEqual({ promoted: 0, runIds: [] });
    deps.applyRunDispatchPostCommitEffects.mockClear();
    const committedStatuses: string[] = [];
    const reads: Promise<void>[] = [];
    deps.applyRunDispatchPostCommitEffects.mockImplementation(() => {
      // Read outside the dispatch transaction after the callback is invoked.
      // The assertion below waits for that read without making publication async.
      reads.push(deps.getRun(scheduled.run.id).then((row) => { committedStatuses.push(row!.status); }));
    });
    expect(await retries.promoteDueScheduledRetries(scheduled.dueAt)).toEqual({ promoted: 1, runIds: [scheduled.run.id] });
    await Promise.all(reads);
    expect(committedStatuses).toEqual(["queued"]);
    expect(deps.applyRunDispatchPostCommitEffects).toHaveBeenCalledWith([expect.objectContaining({ kind: "run_queued", runId: scheduled.run.id })]);
  });

  it("binds retry-now to the requested issue and persists its actor before promotion", async () => {
    const selected = await fixture(), other = await fixture();
    const { retries, deps } = boundRetries();
    const scheduled = await retries.scheduleBoundedRetry(selected.run.id, { now, delayMs: 60_000 });
    const foreign = await retries.scheduleBoundedRetry(other.run.id, { now, delayMs: 60_000 });
    if (scheduled.outcome !== "scheduled" || foreign.outcome !== "scheduled") throw new Error("Expected retries");
    expect(await retries.retryScheduledRetryNow({ issueId: selected.issue.id, actor: { actorType: "user", actorId: "retry-user" }, now })).toMatchObject({
      outcome: "promoted", scheduledRetry: { runId: scheduled.run.id, status: "queued" },
    });
    expect(await deps.getRun(scheduled.run.id)).toMatchObject({ contextSnapshot: {
      retryNowRequestedByActorType: "user", retryNowRequestedByActorId: "retry-user", retryNowRequestedAt: now.toISOString(),
    } });
    expect(await deps.getRun(foreign.run.id)).toMatchObject({ status: "scheduled_retry", scheduledRetryAt: foreign.dueAt });
    expect(await retries.retryScheduledRetryNow({ issueId: selected.issue.id, now })).toMatchObject({ outcome: "already_promoted" });
  });
});

describe("interrupted preparation retry schedule", () => {
  it("retries a preparation a restart interrupted at once, and backs off only if it keeps being interrupted", () => {
    const now = new Date("2026-11-09T11:09:41.846Z");
    const first = extracted.computeInterruptedPreparationRetrySchedule(1, now, () => 0.5);
    expect(first).toMatchObject({ attempt: 1, delayMs: 0, dueAt: now });
    const second = extracted.computeInterruptedPreparationRetrySchedule(2, now, () => 0.5);
    expect(second?.delayMs).toBeGreaterThan(0);
    expect(second).toMatchObject({ attempt: 2, baseDelayMs: extracted.BOUNDED_TRANSIENT_HEARTBEAT_RETRY_DELAYS_MS[0] });
    // Later attempts keep the longest transient delay.
    expect(extracted.computeInterruptedPreparationRetrySchedule(5, now, () => 0.5))
      .toMatchObject({ attempt: 5, baseDelayMs: extracted.BOUNDED_TRANSIENT_HEARTBEAT_RETRY_DELAYS_MS.at(-1) });
    expect(extracted.computeInterruptedPreparationRetrySchedule(0, now)).toBeNull();
  });
});

