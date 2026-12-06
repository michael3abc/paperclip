import { and, desc, eq, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { agentWakeupRequests, environmentLeases, executionWorkspaces, executionWorkspaceSnapshots, heartbeatRuns, issueRecoveryActions, workspaceOperations, type Db } from "@paperclipai/db";
import { EXECUTION_RECONCILIATION_CAUSES, readRemoteWorkspaceAuthority, remoteWorkspaceRunReferenceSchema, type ExecutionBlocker } from "@paperclipai/shared";
import { z } from "zod";
import { canonicalExecutionUuid } from "./execution-identity.js";
import { readNativeWorkspaceSyncReference, type NativeWorkspaceSyncReference } from "./native-runtime/native-workspace-sync.js";
import { readMigratedLegacyWorkspaceSource } from "./legacy-workspace-recovery-migration.js";
import { readSnapshot } from "./workspace-recovery-snapshot.js";
import { exhaustedSystemRecoveryAction, isCapturePolicyRearmable, readSystemRecovery } from "./system-recovery-state.js";
import { verifiedUnchangedRestoredSnapshot, verifiedWorkspaceSnapshotReuse } from "./remote-workspace-snapshot-reuse-receipt.js";
import { isAbandonedPreparedRemoteWorkspace, isReleasedUnchangedRemoteWorkspace } from "./remote-workspace-abandoned-preparation.js";

export const workspaceRecoverySchema = z.object({
  schema: z.literal("paperclip.workspace-recovery.v1"),
  runId: z.string().guid(),
  status: z.enum(["queued", "recovering", "blocked", "recovered"]),
  stage: z.enum(["verifying_stop", "restoring_files", "saving_receipts"]),
  attempt: z.number().int().nonnegative(),
  attemptLimit: z.number().int().positive().optional(),
  blockerCode: z.enum(["stop", "source", "owner", "writer"]).optional(),
  requestIds: z.array(z.string().guid()),
  retryAt: z.number().optional(),
  retryable: z.boolean().optional(),
  message: z.string().optional(),
});
export type WorkspaceRecovery = z.infer<typeof workspaceRecoverySchema>;
export function readWorkspaceRecovery(evidence: Record<string, unknown> | null) {
  const parsed = workspaceRecoverySchema.safeParse(evidence?.workspaceRecovery);
  return parsed.success ? parsed.data : null;
}

export function completedWorkspaceRecoveryCondition(runId: string | AnyColumn | SQL) {
  const operationIds = sql`case when jsonb_typeof(${issueRecoveryActions.evidence}#>'{systemRecovery,preservationOperationIds}') = 'array'
    then ${issueRecoveryActions.evidence}#>'{systemRecovery,preservationOperationIds}' else '[]'::jsonb end`;
  return and(
    sql`${issueRecoveryActions.evidence}#>>'{systemRecovery,schema}' = 'paperclip.system-recovery.v1'`,
    sql`${issueRecoveryActions.evidence}#>>'{systemRecovery,policyVersion}' = '1'`,
    sql`${issueRecoveryActions.evidence}#>>'{systemRecovery,sourceRunId}' = ${runId}::text`,
    sql`${issueRecoveryActions.evidence}#>>'{systemRecovery,state}' = 'complete'`,
    sql`${issueRecoveryActions.evidence}#>>'{workspaceRecovery,schema}' = 'paperclip.workspace-recovery.v1'`,
    sql`${issueRecoveryActions.evidence}#>>'{workspaceRecovery,runId}' = ${runId}::text`,
    sql`${issueRecoveryActions.evidence}#>>'{workspaceRecovery,status}' = 'recovered'`,
    sql`jsonb_array_length(${operationIds}) > 0`,
    sql`not exists (select 1 from jsonb_array_elements_text(${operationIds}) saved(id) where not exists (
      select 1 from ${workspaceOperations} op where op.company_id = ${issueRecoveryActions.companyId}
        and op.issue_id = ${issueRecoveryActions.sourceIssueId} and op.heartbeat_run_id::text = ${runId}::text
        and op.id::text = saved.id and op.status = 'succeeded'
        and op.metadata->>'recoveryActionId' = ${issueRecoveryActions.id}::text
        and op.phase in ('workspace_recovery', 'workspace_recovery_snapshot')))`,
    sql`exists (select 1 from ${workspaceOperations} op where op.company_id = ${issueRecoveryActions.companyId}
      and op.issue_id = ${issueRecoveryActions.sourceIssueId} and op.heartbeat_run_id::text = ${runId}::text
      and op.phase = 'workspace_finalize' and op.status = 'succeeded'
      and op.metadata->>'owningService' = 'workspace_recovery'
      and op.metadata->'preservationOperationIds' = ${operationIds})`,
  );
}

/** File safety is independent of who owns the next turn. Saved input may
 * take the existing isolated-workspace exit without ever writing the source. */
export function workspaceFileRecoveryReleasedCondition(runId: string | AnyColumn | SQL) {
  return sql`(${completedWorkspaceRecoveryCondition(runId)}
    or exists (select 1 from ${heartbeatRuns} repaired_run
      join ${workspaceOperations} repaired on repaired.company_id = repaired_run.company_id
        and repaired.heartbeat_run_id = repaired_run.id
      join ${issueRecoveryActions} repair_action on repair_action.company_id = repaired.company_id
        and repair_action.source_issue_id = repaired.issue_id
        and repair_action.id::text = repaired.metadata->>'recoveryActionId'
      where repaired_run.company_id = ${issueRecoveryActions.companyId} and repaired_run.id = ${runId}
        and repaired.issue_id = ${issueRecoveryActions.sourceIssueId}
        and repaired_run.runner_profile_json#>>'{nativeWorkspaceSync,state}' = 'finalized'
        and repaired.phase = 'workspace_recovery' and repaired.status = 'succeeded'
        and repaired.metadata->>'leaseId' = repaired_run.runner_profile_json#>>'{nativeWorkspaceSync,leaseId}'
        and repaired.metadata->>'providerLeaseId' = repaired_run.runner_profile_json#>>'{nativeWorkspaceSync,providerLeaseId}'
        and repaired.metadata->>'descriptorSha256' = repaired_run.runner_profile_json#>>'{nativeWorkspaceSync,descriptorSha256}'
        and repaired.metadata->>'finalHostSha256' = repaired_run.runner_profile_json#>>'{nativeWorkspaceSync,finalHostSha256}'
        and repair_action.evidence#>>'{workspaceRecovery,schema}' = 'paperclip.workspace-recovery.v1'
        and repair_action.evidence#>>'{workspaceRecovery,runId}' = repaired_run.id::text
        and repair_action.evidence#>>'{workspaceRecovery,status}' = 'recovered')
    or exists (select 1 from ${agentWakeupRequests} fresh_choice
      where fresh_choice.company_id = ${issueRecoveryActions.companyId}
        and fresh_choice.id::text = ${issueRecoveryActions.evidence}#>>'{explicitUserContinuation,readiness,retryIntentId}'
        and fresh_choice.requested_by_actor_type = 'user'
        and fresh_choice.requested_by_actor_id = ${issueRecoveryActions.evidence}#>>'{explicitUserContinuation,actorId}'
        and fresh_choice.payload->>'issueId' = ${issueRecoveryActions.sourceIssueId}::text
        and ${issueRecoveryActions.evidence}#>>'{explicitUserContinuation,previousRunId}' = ${runId}::text
        and ${issueRecoveryActions.evidence}#>>'{explicitUserContinuation,readiness,mode}' = 'fresh_isolated_workspace'
        and ${issueRecoveryActions.evidence}#>>'{explicitUserContinuation,readiness,sourceRunId}' = ${runId}::text
        and ((fresh_choice.payload#>>'{taskRetry,sourceRunId}' = ${runId}::text
          and fresh_choice.payload#>>'{taskRetry,strategy}' = 'fresh_isolated_workspace')
          or (fresh_choice.id::text = ${issueRecoveryActions.evidence}#>>'{explicitUserContinuation,queuedCommentRequestId}'
            and (fresh_choice.payload->>'commentId' = ${issueRecoveryActions.evidence}#>>'{explicitUserContinuation,commentId}'
              or fresh_choice.payload#>'{_paperclipWakeContext,wakeCommentIds}' @>
                jsonb_build_array(${issueRecoveryActions.evidence}#>>'{explicitUserContinuation,commentId}'))))))`;
}

/** A failed restore with a bound, prepared retained source still owes real
 * files. System adoption preserves that protection; agent-owned retries do not
 * acquire it. A completed save or the Owner's durable fresh choice clears it. */
export function retainedWorkspaceRepairPredicate() {
  const runId = canonicalExecutionUuid(sql`coalesce(${issueRecoveryActions.evidence}->>'runId', ${issueRecoveryActions.evidence}->>'sourceRunId')`);
  return and(
    inArray(issueRecoveryActions.cause, [...EXECUTION_RECONCILIATION_CAUSES]),
    sql`${issueRecoveryActions.evidence}->'workspaceRestoreRecovery'->>'schema' = 'paperclip.workspace-restore-recovery.v1'`,
    sql`coalesce(${issueRecoveryActions.evidence}->>'workspaceRestoreFailure', '') = 'restore_failed'`,
    sql`(${issueRecoveryActions.ownerType} = 'board' or (${issueRecoveryActions.ownerType} = 'system'
      and ${issueRecoveryActions.evidence}#>>'{systemRecovery,sourceRunId}' = ${runId}::text
      and ${issueRecoveryActions.evidence}#>>'{workspaceRecovery,runId}' = ${runId}::text))`,
    sql`exists (select 1 from ${heartbeatRuns} retained_run
      join ${environmentLeases} retained_lease on retained_lease.company_id = retained_run.company_id
        and retained_lease.heartbeat_run_id = retained_run.id
        and retained_lease.id::text = retained_run.runner_profile_json#>>'{nativeWorkspaceSync,leaseId}'
        and retained_lease.provider_lease_id = retained_run.runner_profile_json#>>'{nativeWorkspaceSync,providerLeaseId}'
        and retained_lease.metadata->>'remoteCwd' = retained_run.runner_profile_json#>>'{nativeWorkspaceSync,remoteCwd}'
      where retained_run.company_id = ${issueRecoveryActions.companyId} and retained_run.id = ${runId}
        and coalesce(retained_run.native_issue_id, retained_run.issue_id,
          ${canonicalExecutionUuid(sql`retained_run.context_snapshot->>'issueId'`)}) = ${issueRecoveryActions.sourceIssueId}
        and retained_lease.issue_id = ${issueRecoveryActions.sourceIssueId}
        and retained_run.status in ('failed', 'cancelled', 'interrupted', 'timed_out')
        and retained_run.runner_profile_json#>>'{nativeWorkspaceSync,state}' in ('prepared', 'finalized')
        and retained_lease.lease_policy in ('ephemeral', 'retain_on_failure', 'reuse_by_environment', 'reuse_by_execution_workspace'))`,
    sql`not coalesce(${workspaceFileRecoveryReleasedCondition(runId)}, false)`,
  );
}

export async function hasRetainedWorkspaceRepairHold(db: Db, source: {
  companyId: string; issueId: string; runId: string; actionId: string;
}) {
  const [action] = await db.select({ id: issueRecoveryActions.id }).from(issueRecoveryActions).where(and(
    eq(issueRecoveryActions.companyId, source.companyId), eq(issueRecoveryActions.sourceIssueId, source.issueId),
    eq(issueRecoveryActions.id, source.actionId),
    sql`${issueRecoveryActions.evidence}->>'runId' = ${source.runId}`,
    retainedWorkspaceRepairPredicate(),
  )).limit(1);
  return Boolean(action);
}

export const RECOVERED_WORK_RETRY_MESSAGE = "Saved work recovered. Retry continues from it.";

export function recoveredWorkMessage(runStatus: string | null | undefined, retryOffered: boolean) {
  if (retryOffered) return RECOVERED_WORK_RETRY_MESSAGE;
  return runStatus === "failed" || runStatus === "timed_out" ? "Saved work recovered."
    : "Saved work recovered. Send a message to continue.";
}

export function savedWorkOffersRetry(state: { status: string; canRetry: boolean } | undefined,
  runStatus: string | null | undefined, workspaceRepairRequired: boolean, evidence: Record<string, unknown>) {
  if (!state || (runStatus !== "failed" && runStatus !== "timed_out")) return false;
  if (state.status === "recovered") return !workspaceRepairRequired;
  const ownerRecovery = evidence.workspaceOwnerRecovery as { state?: unknown } | undefined;
  const recovery = readSystemRecovery(evidence);
  return state.canRetry && !(ownerRecovery?.state === "operator_required" && evidence.workspaceOwnerStop == null)
    && recovery?.state === "exhausted" && !recovery.freshAttemptRunId && recovery.failure?.retryClass !== "recheck_evidence"
    && !isCapturePolicyRearmable(recovery);
}

export function workspaceRecoveryDisplay(evidence: Record<string, unknown>, runId: string | null,
  run?: { status: string | null; retryOffered: boolean }): ExecutionBlocker["workspaceRecovery"] {
  const state = readWorkspaceRecovery(evidence);
  if (!state || state.runId !== runId) return undefined;
  return { status: state.status, stage: state.stage,
    canRetry: state.status === "blocked" && state.retryable === true,
    message: state.status === "queued" || state.status === "recovering" ? "Recovering saved work…"
      : state.status === "recovered" ? recoveredWorkMessage(run?.status, run?.retryOffered ?? false)
        : blockedWorkspaceRecoveryMessage(evidence) ?? state.message ?? "Recovery of this task's saved work has not finished.",
  };
}

/** Text saved by an older release can name a manual step. A spent budget is
 * described from its current state instead of the stored text. */
export function blockedWorkspaceRecoveryMessage(evidence: Record<string, unknown> | null | undefined): string | null {
  const system = readSystemRecovery(evidence ?? undefined);
  return system?.state === "exhausted" ? exhaustedSystemRecoveryAction(system, evidence ?? null) : null;
}

async function verifiedNativeCopybackReceipt(db: Db, input: {
  companyId: string; issueId: string; runId: string; reference: NativeWorkspaceSyncReference;
}) {
  const { reference } = input;
  if (reference.state !== "finalized" || !reference.finalHostSha256) return null;
  const [receipt] = await db.select({ id: workspaceOperations.id, metadata: workspaceOperations.metadata })
    .from(workspaceOperations).where(and(eq(workspaceOperations.companyId, input.companyId),
      eq(workspaceOperations.issueId, input.issueId), eq(workspaceOperations.heartbeatRunId, input.runId),
      eq(workspaceOperations.phase, "workspace_recovery"), eq(workspaceOperations.status, "succeeded"),
      sql`${workspaceOperations.metadata}->>'leaseId' = ${reference.leaseId}`,
      sql`${workspaceOperations.metadata}->>'providerLeaseId' = ${reference.providerLeaseId}`,
      sql`${workspaceOperations.metadata}->>'descriptorSha256' = ${reference.descriptorSha256}`,
      sql`${workspaceOperations.metadata}->>'finalHostSha256' = ${reference.finalHostSha256}`,
    )).limit(1);
  if (!receipt || typeof receipt.metadata?.recoveryActionId !== "string") return null;
  const [action] = await db.select({ evidence: issueRecoveryActions.evidence }).from(issueRecoveryActions).where(and(
    eq(issueRecoveryActions.companyId, input.companyId), eq(issueRecoveryActions.sourceIssueId, input.issueId),
    eq(issueRecoveryActions.id, receipt.metadata.recoveryActionId)));
  const state = readWorkspaceRecovery(action?.evidence ?? null);
  return state?.runId === input.runId && state.status === "recovered" ? receipt.id : null;
}

/** Only the host writes workspace operations. Adapter output and a user-supplied
 * repair note cannot substitute for this exact copyback receipt. Stop/authority
 * are checked separately at every continuation admission. */
export async function verifiedWorkspaceRepairReceipt(db: Db, run: Pick<typeof heartbeatRuns.$inferSelect,
  "id" | "companyId" | "nativeIssueId" | "issueId" | "contextSnapshot" | "runnerProfileJson">,
  { allowActiveWriter = false }: { allowActiveWriter?: boolean } = {}) {
  const issueId = run.nativeIssueId ?? run.issueId ?? run.contextSnapshot?.issueId;
  const reference = readNativeWorkspaceSyncReference(run.runnerProfileJson?.nativeWorkspaceSync);
  const parsedRemote = remoteWorkspaceRunReferenceSchema.safeParse(run.runnerProfileJson?.remoteWorkspace);
  const remote = parsedRemote.success && parsedRemote.data.state === "saved" ? parsedRemote.data : null;
  if ((run.runnerProfileJson?.remoteWorkspace != null && !parsedRemote.success) || reference && parsedRemote.success) return null;
  if (typeof issueId === "string" && (reference?.state === "prepared" || reference?.state === "finalized"
    && run.runnerProfileJson?.finalizedWorkspaceRecoveryMigration != null || !reference && !parsedRemote.success
    && run.runnerProfileJson?.legacyWorkspaceRecoveryMigration != null)) {
    let migrated;
    try { migrated = await readMigratedLegacyWorkspaceSource(db, { companyId: run.companyId, runId: run.id, reference }); }
    catch (error) { if (error instanceof Error && error.message === "legacy_workspace_migration_receipt_invalid") return null; throw error; }
    if (migrated) {
      const allocations = migrated.recoveryAllocations ?? (reference
        ? [{ leaseId: reference.leaseId, providerLeaseId: reference.providerLeaseId }] : null);
      if (!allocations?.length) return null;
      let receiptId: string | null = null;
      for (const allocation of allocations) {
        const [saved] = await db.select({ id: workspaceOperations.id, metadata: workspaceOperations.metadata,
          evidence: issueRecoveryActions.evidence }).from(workspaceOperations).innerJoin(issueRecoveryActions, and(
          eq(issueRecoveryActions.companyId, workspaceOperations.companyId), eq(issueRecoveryActions.sourceIssueId, workspaceOperations.issueId),
          sql`${issueRecoveryActions.id}::text = ${workspaceOperations.metadata}->>'recoveryActionId'`,
        )).where(and(eq(workspaceOperations.companyId, run.companyId), eq(workspaceOperations.issueId, issueId),
          eq(workspaceOperations.heartbeatRunId, run.id), eq(workspaceOperations.phase, "workspace_recovery_snapshot"),
          eq(workspaceOperations.status, "succeeded"),
          sql`${workspaceOperations.metadata}->>'leaseId' = ${allocation.leaseId}`,
          sql`${workspaceOperations.metadata}->>'providerLeaseId' = ${allocation.providerLeaseId}`,
          sql`${issueRecoveryActions.evidence}#>>'{workspaceRecovery,runId}' = ${run.id}`,
          sql`${issueRecoveryActions.evidence}#>>'{workspaceRecovery,status}' = 'recovered'`,
        )).orderBy(desc(workspaceOperations.createdAt)).limit(1);
        if (!saved || readWorkspaceRecovery(saved.evidence)?.status !== "recovered") {
          const copyback = reference && allocation.leaseId === reference.leaseId
            && allocation.providerLeaseId === reference.providerLeaseId
            ? await verifiedNativeCopybackReceipt(db, { companyId: run.companyId, issueId, runId: run.id, reference }) : null;
          if (!copyback) return null;
          receiptId = copyback;
          continue;
        }
        try { readSnapshot(saved.metadata, run.companyId, run.id); } catch { return null; }
        receiptId = saved.id;
      }
      return receiptId;
    }
  }
  if (typeof issueId !== "string" || (!remote && (!reference || reference.state !== "finalized" || !reference.finalHostSha256))) return null;
  if (!remote) return verifiedNativeCopybackReceipt(db, { companyId: run.companyId, issueId, runId: run.id, reference: reference! });
  const [receipt] = await db.select({ id: workspaceOperations.id, metadata: workspaceOperations.metadata }).from(workspaceOperations).where(and(
    eq(workspaceOperations.companyId, run.companyId), eq(workspaceOperations.issueId, issueId),
    eq(workspaceOperations.heartbeatRunId, run.id), eq(workspaceOperations.phase, "workspace_recovery"),
    eq(workspaceOperations.status, "succeeded"),
    remote ? sql`${workspaceOperations.metadata}->>'snapshotId' = ${remote.snapshotId}` : undefined,
  )).limit(1);
  const proof = receipt?.metadata;
  if (!proof || typeof proof.recoveryActionId !== "string") return null;
  if (remote) {
    const [workspace] = await db.select({ metadata: executionWorkspaces.metadata }).from(executionWorkspaces).where(and(
      eq(executionWorkspaces.companyId, run.companyId), eq(executionWorkspaces.id, remote.workspaceId),
    ));
    const authority = readRemoteWorkspaceAuthority(workspace?.metadata);
    if (!authority || authority.dirty || (!allowActiveWriter && authority.writerRunId) || authority.epoch !== remote.epoch
      || authority.snapshotId !== remote.snapshotId || proof.storage !== "remote_workspace"
      || proof.leaseId !== remote.leaseId || proof.providerLeaseId !== remote.providerLeaseId || proof.epoch !== remote.epoch) return null;
    const [snapshot] = await db.select().from(executionWorkspaceSnapshots).where(and(
      eq(executionWorkspaceSnapshots.companyId, run.companyId), eq(executionWorkspaceSnapshots.executionWorkspaceId, remote.workspaceId),
      eq(executionWorkspaceSnapshots.id, remote.snapshotId!), eq(executionWorkspaceSnapshots.status, "committed"),
    ));
    if (!snapshot || snapshot.sha256 !== proof.sha256 || snapshot.generation !== proof.generation) return null;
    if ((snapshot.epoch !== remote.epoch || snapshot.sourceRunId !== run.id)
      && !await verifiedWorkspaceSnapshotReuse(db, { companyId: run.companyId, issueId, runId: run.id, reference: remote, snapshot })
      && !await verifiedUnchangedRestoredSnapshot(db, { companyId: run.companyId, issueId, runId: run.id, reference: remote, snapshot })) return null;
  }
  const [action] = await db.select({ evidence: issueRecoveryActions.evidence }).from(issueRecoveryActions).where(and(
    eq(issueRecoveryActions.companyId, run.companyId), eq(issueRecoveryActions.sourceIssueId, issueId),
    eq(issueRecoveryActions.id, proof.recoveryActionId),
  )).limit(1);
  const state = readWorkspaceRecovery(action?.evidence ?? null);
  return state?.runId === run.id && state.status === "recovered" ? receipt.id : null;
}

export async function hasVerifiedWorkspaceRepair(...args: Parameters<typeof verifiedWorkspaceRepairReceipt>) {
  return (await verifiedWorkspaceRepairReceipt(...args)) !== null || await isAbandonedPreparedRemoteWorkspace(args[0], args[1])
    || await isReleasedUnchangedRemoteWorkspace(args[0], args[1]);
}

/** Read-only historical bytes have no execution authority. Their immutable
 * receipt stays valid after a later writer advances the source workspace.
 * Admission must continue to use verifiedWorkspaceRepairReceipt instead. */
export async function immutableRemoteWorkspaceRecoveryAttachment(db: Db, run: Pick<typeof heartbeatRuns.$inferSelect,
  "id" | "companyId" | "nativeIssueId" | "issueId" | "contextSnapshot" | "runnerProfileJson">): Promise<{
    kind: "immutable_remote_workspace_attachment"; operationId: string; workspaceId: string;
    snapshotId: string; sha256: string; generation: number;
  } | null> {
  const issueId = run.nativeIssueId ?? run.issueId ?? run.contextSnapshot?.issueId;
  const parsed = remoteWorkspaceRunReferenceSchema.safeParse(run.runnerProfileJson?.remoteWorkspace);
  if (typeof issueId !== "string" || !parsed.success || parsed.data.state !== "saved") return null;
  const remote = parsed.data, snapshotId = remote.snapshotId;
  if (!snapshotId) return null;
  const [saved] = await db.select({ operationId: workspaceOperations.id, metadata: workspaceOperations.metadata,
    evidence: issueRecoveryActions.evidence, snapshot: executionWorkspaceSnapshots }).from(workspaceOperations)
    .innerJoin(issueRecoveryActions, and(eq(issueRecoveryActions.companyId, workspaceOperations.companyId),
      eq(issueRecoveryActions.sourceIssueId, workspaceOperations.issueId),
      sql`${issueRecoveryActions.id}::text = ${workspaceOperations.metadata}->>'recoveryActionId'`))
    .innerJoin(executionWorkspaceSnapshots, and(eq(executionWorkspaceSnapshots.companyId, run.companyId),
      eq(executionWorkspaceSnapshots.executionWorkspaceId, remote.workspaceId),
      eq(executionWorkspaceSnapshots.id, snapshotId), inArray(executionWorkspaceSnapshots.status, ["committed", "superseded"])))
    .where(and(eq(workspaceOperations.companyId, run.companyId), eq(workspaceOperations.issueId, issueId),
      eq(workspaceOperations.executionWorkspaceId, remote.workspaceId), eq(workspaceOperations.heartbeatRunId, run.id),
      eq(workspaceOperations.phase, "workspace_recovery"), eq(workspaceOperations.status, "succeeded"),
      sql`${workspaceOperations.metadata}->>'snapshotId' = ${snapshotId}`)).limit(1);
  const proof = saved?.metadata, state = readWorkspaceRecovery(saved?.evidence ?? null);
  if (!saved || !proof || state?.runId !== run.id || state.status !== "recovered"
    || proof.storage !== "remote_workspace" || proof.leaseId !== remote.leaseId || proof.providerLeaseId !== remote.providerLeaseId
    || proof.epoch !== remote.epoch || proof.sha256 !== saved.snapshot.sha256
    || proof.generation !== saved.snapshot.generation || !saved.snapshot.sha256) return null;
  if ((saved.snapshot.epoch !== remote.epoch || saved.snapshot.sourceRunId !== run.id)
    && !await verifiedWorkspaceSnapshotReuse(db, { companyId: run.companyId, issueId, runId: run.id, reference: remote,
      snapshot: saved.snapshot })) return null;
  return { kind: "immutable_remote_workspace_attachment" as const, operationId: saved.operationId,
    workspaceId: remote.workspaceId, snapshotId, sha256: saved.snapshot.sha256, generation: saved.snapshot.generation };
}
