import { and, Column, desc, eq, inArray, is, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { agentWakeupRequests, environmentLeases, executionWorkspaces, executionWorkspaceSnapshots, heartbeatRuns, issueRecoveryActions, workspaceOperations, type Db } from "@paperclipai/db";
import { EXECUTION_RECONCILIATION_CAUSES, readRemoteWorkspaceAuthority, remoteWorkspaceRunReferenceSchema, type ExecutionBlocker, type RemoteWorkspaceRunReference } from "@paperclipai/shared";
import { z } from "zod";
import { canonicalExecutionUuid } from "./execution-identity.js";
import { readNativeWorkspaceSyncReference, type NativeWorkspaceSyncReference } from "./native-runtime/native-workspace-sync.js";
import { readMigratedLegacyWorkspaceSourcesForRuns } from "./legacy-workspace-recovery-migration.js";
import { readSnapshot } from "./workspace-recovery-snapshot.js";
import { exhaustedSystemRecoveryAction, isCapturePolicyRearmable, readSystemRecovery } from "./system-recovery-state.js";
import {
  evaluateUnchangedRestoredSnapshot,
  evaluateWorkspaceSnapshotReuse,
  verifiedWorkspaceSnapshotReuse,
  type DeletedSnapshotProofRow,
} from "./remote-workspace-snapshot-reuse-receipt.js";
import {
  matchesAbandonedPreparedRemoteWorkspace,
  matchesReleasedUnchangedRemoteWorkspace,
} from "./remote-workspace-abandoned-preparation.js";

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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function runIdAsUuid(runId: string | AnyColumn | SQL): SQL {
  if (typeof runId === "string") return canonicalExecutionUuid(sql`${runId}::text`);
  if (is(runId, Column) && runId.columnType === "PgUUID") return sql`${runId}`;
  return canonicalExecutionUuid(sql`(${runId})::text`);
}

export function completedWorkspaceRecoveryCondition(
  runId: string | AnyColumn | SQL,
  options?: { copybackOnly?: boolean },
) {
  const runUuid = runIdAsUuid(runId);
  const operationIds = sql`case when jsonb_typeof(${issueRecoveryActions.evidence}#>'{systemRecovery,preservationOperationIds}') = 'array'
    then ${issueRecoveryActions.evidence}#>'{systemRecovery,preservationOperationIds}' else '[]'::jsonb end`;
  const phaseClause = options?.copybackOnly
    ? sql`op.phase = 'workspace_recovery'`
    : sql`op.phase in ('workspace_recovery', 'workspace_recovery_snapshot')`;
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
        and op.issue_id = ${issueRecoveryActions.sourceIssueId} and op.heartbeat_run_id = ${runUuid}
        and op.id = ${canonicalExecutionUuid(sql`saved.id`)} and op.status = 'succeeded'
        and op.metadata->>'recoveryActionId' = ${issueRecoveryActions.id}::text
        and ${phaseClause}))`,
    sql`exists (select 1 from ${workspaceOperations} op where op.company_id = ${issueRecoveryActions.companyId}
      and op.issue_id = ${issueRecoveryActions.sourceIssueId} and op.heartbeat_run_id = ${runUuid}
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
        and repair_action.id = ${canonicalExecutionUuid(sql`repaired.metadata->>'recoveryActionId'`)}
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

export type WorkspaceRepairRunInput = Pick<
  typeof heartbeatRuns.$inferSelect,
  "id" | "companyId" | "nativeIssueId" | "issueId" | "contextSnapshot" | "runnerProfileJson"
> & {
  executionStage?: string | null;
  resultJson?: Record<string, unknown> | null;
};

export type KnownRecoveryActionForRepair = {
  id: string;
  sourceIssueId: string;
  evidence: Record<string, unknown> | null;
};

function isRecoveredActionForRun(
  action: KnownRecoveryActionForRepair | undefined,
  issueId: string,
  runId: string,
): boolean {
  if (!action || action.sourceIssueId !== issueId) return false;
  const state = readWorkspaceRecovery(action.evidence);
  return state?.runId === runId && state.status === "recovered";
}

function findMatchingNativeCopybackOp<T extends { id: string; issueId: string | null; phase: string; metadata: Record<string, unknown> | null }>(
  ops: readonly T[],
  issueId: string,
  reference: NativeWorkspaceSyncReference,
): T | undefined {
  if (reference.state !== "finalized" || !reference.finalHostSha256) return undefined;
  return ops.find(op =>
    op.phase === "workspace_recovery" && op.issueId === issueId
    && op.metadata?.leaseId === reference.leaseId && op.metadata?.providerLeaseId === reference.providerLeaseId
    && op.metadata?.descriptorSha256 === reference.descriptorSha256 && op.metadata?.finalHostSha256 === reference.finalHostSha256);
}

async function resolveWorkspaceRepairBatch(
  db: Db,
  companyId: string,
  runs: readonly WorkspaceRepairRunInput[],
  knownActionsById?: ReadonlyMap<string, KnownRecoveryActionForRepair>,
  options?: { includeAbandonedAndReleased?: boolean; allowActiveWriter?: boolean },
): Promise<{ receiptIdByRunId: Map<string, string>; verifiedRunIds: Set<string> }> {
  const receiptIdByRunId = new Map<string, string>();
  const verifiedRunIds = new Set<string>();
  if (!runs.length) return { receiptIdByRunId, verifiedRunIds };

  const parsedRuns = runs.map(run => {
    const issueId = run.nativeIssueId ?? run.issueId ?? run.contextSnapshot?.issueId;
    const reference = readNativeWorkspaceSyncReference(run.runnerProfileJson?.nativeWorkspaceSync);
    const parsedRemote = remoteWorkspaceRunReferenceSchema.safeParse(run.runnerProfileJson?.remoteWorkspace);
    const remote = parsedRemote.success && parsedRemote.data.state === "saved" ? parsedRemote.data : null;
    const invalidOrConflict = (run.runnerProfileJson?.remoteWorkspace != null && !parsedRemote.success)
      || Boolean(reference && parsedRemote.success);
    const runMarker = run.runnerProfileJson?.[reference?.state === "finalized"
      ? "finalizedWorkspaceRecoveryMigration" : "legacyWorkspaceRecoveryMigration"] as { workspaceId?: unknown } | undefined;
    const needsMigrationCheck = !invalidOrConflict && typeof issueId === "string" && (
      reference?.state === "prepared"
      || (reference?.state === "finalized" && run.runnerProfileJson?.finalizedWorkspaceRecoveryMigration != null)
      || (!reference && !parsedRemote.success && run.runnerProfileJson?.legacyWorkspaceRecoveryMigration != null));
    const migrationWorkspaceId = reference?.workspaceId ?? (typeof runMarker?.workspaceId === "string" ? runMarker.workspaceId : null);
    const needsNativeCopyback = !invalidOrConflict && typeof issueId === "string" && !remote
      && reference?.state === "finalized" && Boolean(reference.finalHostSha256);
    const needsRemoteSaved = !invalidOrConflict && typeof issueId === "string" && remote !== null;
    const needsAbandonedCheck = Boolean(options?.includeAbandonedAndReleased)
      && run.runnerProfileJson?.nativeWorkspaceSync == null && parsedRemote.success && parsedRemote.data.state === "prepared";
    const needsReleasedUnchangedCheck = Boolean(options?.includeAbandonedAndReleased)
      && run.runnerProfileJson?.nativeWorkspaceSync == null && parsedRemote.success
      && parsedRemote.data.state === "saved" && Boolean(parsedRemote.data.snapshotId);
    return {
      run, issueId, reference, parsedRemote, remote, needsMigrationCheck, migrationWorkspaceId,
      needsNativeCopyback, needsRemoteSaved, needsAbandonedCheck, needsReleasedUnchangedCheck,
    };
  });

  const workspaceIds = [...new Set(parsedRuns.flatMap(e => [
    ...(e.needsMigrationCheck && typeof e.migrationWorkspaceId === "string" && UUID_RE.test(e.migrationWorkspaceId)
      ? [e.migrationWorkspaceId] : []),
    ...((e.needsRemoteSaved || e.needsAbandonedCheck || e.needsReleasedUnchangedCheck)
      && e.parsedRemote.success && UUID_RE.test(e.parsedRemote.data.workspaceId)
      ? [e.parsedRemote.data.workspaceId] : []),
  ]))];
  const opRunIds = [...new Set(parsedRuns.flatMap(e => (e.needsMigrationCheck || e.needsNativeCopyback || e.needsRemoteSaved ? [e.run.id] : [])))];
  const needsSnapshotOpPhase = parsedRuns.some(e => e.needsMigrationCheck);
  const snapshotIds = [...new Set(parsedRuns.flatMap(e =>
    (e.needsRemoteSaved && e.remote?.snapshotId && UUID_RE.test(e.remote.snapshotId) ? [e.remote.snapshotId] : [])))];

  const [workspaceRows, recoveryOpRows, snapshotRows] = await Promise.all([
    workspaceIds.length
      ? db.select({ id: executionWorkspaces.id, metadata: executionWorkspaces.metadata }).from(executionWorkspaces)
        .where(and(eq(executionWorkspaces.companyId, companyId), inArray(executionWorkspaces.id, workspaceIds)))
      : [],
    opRunIds.length
      ? db.select({
        id: workspaceOperations.id, issueId: workspaceOperations.issueId, heartbeatRunId: workspaceOperations.heartbeatRunId,
        phase: workspaceOperations.phase, metadata: workspaceOperations.metadata,
      }).from(workspaceOperations).where(and(
        eq(workspaceOperations.companyId, companyId), inArray(workspaceOperations.heartbeatRunId, opRunIds),
        needsSnapshotOpPhase
          ? sql`${workspaceOperations.phase} in ('workspace_recovery', 'workspace_recovery_snapshot')`
          : sql`${workspaceOperations.phase} = 'workspace_recovery'`,
        sql`${workspaceOperations.status} = 'succeeded'`,
      )).orderBy(desc(workspaceOperations.createdAt))
      : [],
    snapshotIds.length
      ? db.select().from(executionWorkspaceSnapshots).where(and(
        eq(executionWorkspaceSnapshots.companyId, companyId), inArray(executionWorkspaceSnapshots.id, snapshotIds),
        sql`${executionWorkspaceSnapshots.status} = 'committed'`,
      ))
      : [],
  ]);

  const workspaceMetaById = new Map(workspaceRows.map(row => [row.id, row.metadata]));
  const snapshotsById = new Map(snapshotRows.map(row => [row.id, row]));
  const recoveryOpsByRun = new Map<string, typeof recoveryOpRows>();
  for (const op of recoveryOpRows) {
    if (!op.heartbeatRunId) continue;
    const list = recoveryOpsByRun.get(op.heartbeatRunId) ?? [];
    list.push(op);
    recoveryOpsByRun.set(op.heartbeatRunId, list);
  }

  const migrationEntries = parsedRuns.filter(e => e.needsMigrationCheck).map(e => ({
    runId: e.run.id,
    reference: e.reference,
    ...(e.run.resultJson !== undefined ? {
      run: {
        id: e.run.id, companyId: e.run.companyId, nativeIssueId: e.run.nativeIssueId,
        resultJson: e.run.resultJson, runnerProfileJson: e.run.runnerProfileJson,
      },
    } : {}),
  }));
  const migrationByRun = migrationEntries.length
    ? await readMigratedLegacyWorkspaceSourcesForRuns(db, companyId, migrationEntries, {
      knownWorkspaceMetadataById: workspaceMetaById,
    })
    : new Map();

  type ReceiptCandidate =
    | { kind: "native_copyback"; run: WorkspaceRepairRunInput; issueId: string; opId: string; recoveryActionId: string }
    | {
      kind: "remote_saved"; run: WorkspaceRepairRunInput; issueId: string; opId: string; recoveryActionId: string;
      remote: RemoteWorkspaceRunReference; snapshot: typeof executionWorkspaceSnapshots.$inferSelect; needsSnapshotProof: boolean;
    }
    | {
      kind: "migrated"; run: WorkspaceRepairRunInput; issueId: string; reference: NativeWorkspaceSyncReference | null;
      allocations: ReadonlyArray<{ leaseId: string; providerLeaseId: string }>;
    };

  const receiptCandidates: ReceiptCandidate[] = [];
  const referencedActionIds = new Set<string>();
  const addActionId = (value: unknown) => {
    if (typeof value === "string" && UUID_RE.test(value) && !knownActionsById?.has(value)) referencedActionIds.add(value);
  };

  for (const e of parsedRuns) {
    if (typeof e.issueId !== "string") continue;
    if (e.needsMigrationCheck) {
      const lookup = migrationByRun.get(e.run.id);
      if (lookup?.status === "invalid") continue;
      if (lookup?.status === "migrated") {
        const allocations = lookup.source.recoveryAllocations ?? (e.reference
          ? [{ leaseId: e.reference.leaseId, providerLeaseId: e.reference.providerLeaseId }] : null);
        if (!allocations?.length) continue;
        for (const op of recoveryOpsByRun.get(e.run.id) ?? []) addActionId(op.metadata?.recoveryActionId);
        receiptCandidates.push({ kind: "migrated", run: e.run, issueId: e.issueId, reference: e.reference, allocations });
        continue;
      }
    }
    if (e.needsNativeCopyback && e.reference) {
      const op = findMatchingNativeCopybackOp(recoveryOpsByRun.get(e.run.id) ?? [], e.issueId, e.reference);
      if (op && typeof op.metadata?.recoveryActionId === "string") {
        addActionId(op.metadata.recoveryActionId);
        receiptCandidates.push({ kind: "native_copyback", run: e.run, issueId: e.issueId, opId: op.id, recoveryActionId: op.metadata.recoveryActionId });
      }
    } else if (e.needsRemoteSaved && e.remote) {
      const remote = e.remote;
      const op = (recoveryOpsByRun.get(e.run.id) ?? []).find(row =>
        row.phase === "workspace_recovery" && row.issueId === e.issueId && row.metadata?.snapshotId === remote.snapshotId);
      const proof = op?.metadata;
      if (!op || !proof || typeof proof.recoveryActionId !== "string") continue;
      const authority = readRemoteWorkspaceAuthority(workspaceMetaById.get(remote.workspaceId));
      if (!authority || authority.dirty || (!options?.allowActiveWriter && authority.writerRunId) || authority.epoch !== remote.epoch
        || authority.snapshotId !== remote.snapshotId || proof.storage !== "remote_workspace"
        || proof.leaseId !== remote.leaseId || proof.providerLeaseId !== remote.providerLeaseId || proof.epoch !== remote.epoch) continue;
      const snapshot = remote.snapshotId ? snapshotsById.get(remote.snapshotId) : undefined;
      if (!snapshot || snapshot.executionWorkspaceId !== remote.workspaceId || snapshot.sha256 !== proof.sha256 || snapshot.generation !== proof.generation) continue;
      addActionId(proof.recoveryActionId);
      receiptCandidates.push({
        kind: "remote_saved", run: e.run, issueId: e.issueId, opId: op.id, recoveryActionId: proof.recoveryActionId,
        remote, snapshot, needsSnapshotProof: snapshot.epoch !== remote.epoch || snapshot.sourceRunId !== e.run.id,
      });
    }
  }

  const snapshotProofCandidates = receiptCandidates.filter(
    (c): c is Extract<ReceiptCandidate, { kind: "remote_saved" }> => c.kind === "remote_saved" && c.needsSnapshotProof,
  );
  const snapshotProofRunIds = [...new Set(snapshotProofCandidates.map(c => c.run.id))];
  const snapshotProofWorkspaceIds = [...new Set(snapshotProofCandidates.map(c => c.remote.workspaceId))];
  const missingRunDetailsIds = [...new Set(snapshotProofCandidates
    .filter(c => c.run.executionStage === undefined || c.run.resultJson === undefined)
    .map(c => c.run.id))];

  const [snapshotOps, deletedSnapshots, extraActions, runDetailRows] = await Promise.all([
    snapshotProofRunIds.length
      ? db.select({
        id: workspaceOperations.id, heartbeatRunId: workspaceOperations.heartbeatRunId, issueId: workspaceOperations.issueId,
        executionWorkspaceId: workspaceOperations.executionWorkspaceId, phase: workspaceOperations.phase,
        status: workspaceOperations.status, metadata: workspaceOperations.metadata,
      }).from(workspaceOperations).where(and(
        eq(workspaceOperations.companyId, companyId), inArray(workspaceOperations.heartbeatRunId, snapshotProofRunIds),
        sql`${workspaceOperations.phase} in ('remote_workspace_restore', 'remote_workspace_snapshot')`,
      ))
      : [],
    snapshotProofRunIds.length && snapshotProofWorkspaceIds.length
      ? db.select({
        executionWorkspaceId: executionWorkspaceSnapshots.executionWorkspaceId, sourceOperationId: executionWorkspaceSnapshots.sourceOperationId,
        sourceRunId: executionWorkspaceSnapshots.sourceRunId, epoch: executionWorkspaceSnapshots.epoch,
        parentSnapshotId: executionWorkspaceSnapshots.parentSnapshotId, generation: executionWorkspaceSnapshots.generation,
        objectKey: executionWorkspaceSnapshots.objectKey, sha256: executionWorkspaceSnapshots.sha256, byteSize: executionWorkspaceSnapshots.byteSize,
        key: executionWorkspaceSnapshots.key, manifestDigest: executionWorkspaceSnapshots.manifestDigest, metadata: executionWorkspaceSnapshots.metadata,
      }).from(executionWorkspaceSnapshots).where(and(
        eq(executionWorkspaceSnapshots.companyId, companyId), inArray(executionWorkspaceSnapshots.executionWorkspaceId, snapshotProofWorkspaceIds),
        inArray(executionWorkspaceSnapshots.sourceRunId, snapshotProofRunIds), sql`${executionWorkspaceSnapshots.status} = 'deleted'`,
      ))
      : [],
    referencedActionIds.size
      ? db.select({ id: issueRecoveryActions.id, sourceIssueId: issueRecoveryActions.sourceIssueId, evidence: issueRecoveryActions.evidence })
        .from(issueRecoveryActions).where(and(eq(issueRecoveryActions.companyId, companyId), inArray(issueRecoveryActions.id, [...referencedActionIds])))
      : [],
    missingRunDetailsIds.length
      ? db.select({ id: heartbeatRuns.id, executionStage: heartbeatRuns.executionStage, resultJson: heartbeatRuns.resultJson })
        .from(heartbeatRuns).where(and(eq(heartbeatRuns.companyId, companyId), inArray(heartbeatRuns.id, missingRunDetailsIds)))
      : [],
  ]);

  const snapshotOpsByRun = new Map<string, typeof snapshotOps>();
  for (const op of snapshotOps) {
    if (!op.heartbeatRunId) continue;
    const list = snapshotOpsByRun.get(op.heartbeatRunId) ?? [];
    list.push(op);
    snapshotOpsByRun.set(op.heartbeatRunId, list);
  }
  const deletedSnapshotsByOp = new Map<string, DeletedSnapshotProofRow[]>();
  for (const snap of deletedSnapshots) {
    const list = deletedSnapshotsByOp.get(snap.sourceOperationId) ?? [];
    list.push(snap);
    deletedSnapshotsByOp.set(snap.sourceOperationId, list);
  }
  const extraActionsById = new Map<string, KnownRecoveryActionForRepair>(extraActions.map(row => [row.id, row]));
  const actionFor = (id: unknown) => typeof id === "string" ? (knownActionsById?.get(id) ?? extraActionsById.get(id)) : undefined;
  const runDetailsById = new Map(runDetailRows.map(row => [row.id, row]));

  for (const candidate of receiptCandidates) {
    if (candidate.kind === "migrated") {
      const ops = recoveryOpsByRun.get(candidate.run.id) ?? [];
      let receiptId: string | null = null;
      let allMatched = true;
      for (const allocation of candidate.allocations) {
        const saved = ops.find(op =>
          op.phase === "workspace_recovery_snapshot" && op.issueId === candidate.issueId
          && op.metadata?.leaseId === allocation.leaseId && op.metadata?.providerLeaseId === allocation.providerLeaseId
          && isRecoveredActionForRun(actionFor(op.metadata?.recoveryActionId), candidate.issueId, candidate.run.id));
        if (!saved) {
          const copybackOp = candidate.reference && allocation.leaseId === candidate.reference.leaseId
            && allocation.providerLeaseId === candidate.reference.providerLeaseId
            ? findMatchingNativeCopybackOp(ops, candidate.issueId, candidate.reference) : undefined;
          if (!copybackOp || !isRecoveredActionForRun(actionFor(copybackOp.metadata?.recoveryActionId), candidate.issueId, candidate.run.id)) {
            allMatched = false;
            break;
          }
          receiptId = copybackOp.id;
          continue;
        }
        try { readSnapshot(saved.metadata, companyId, candidate.run.id); } catch { allMatched = false; break; }
        receiptId = saved.id;
      }
      if (allMatched && receiptId) {
        receiptIdByRunId.set(candidate.run.id, receiptId);
        verifiedRunIds.add(candidate.run.id);
      }
      continue;
    }
    if (candidate.kind === "remote_saved" && candidate.needsSnapshotProof) {
      const runOps = snapshotOpsByRun.get(candidate.run.id) ?? [];
      const runDetail = candidate.run.executionStage !== undefined && candidate.run.resultJson !== undefined
        ? { executionStage: candidate.run.executionStage, resultJson: candidate.run.resultJson }
        : runDetailsById.get(candidate.run.id);
      const reuseId = evaluateWorkspaceSnapshotReuse({
        companyId, issueId: candidate.issueId, runId: candidate.run.id,
        reference: candidate.remote, snapshot: candidate.snapshot,
        operations: runOps, deletedSnapshotsByOperationId: deletedSnapshotsByOp,
      });
      const unchangedId = reuseId ? null : evaluateUnchangedRestoredSnapshot({
        companyId, issueId: candidate.issueId, reference: candidate.remote,
        snapshot: candidate.snapshot, run: runDetail, operations: runOps,
      });
      if (!reuseId && !unchangedId) continue;
    }
    if (isRecoveredActionForRun(actionFor(candidate.recoveryActionId), candidate.issueId, candidate.run.id)) {
      receiptIdByRunId.set(candidate.run.id, candidate.opId);
      verifiedRunIds.add(candidate.run.id);
    }
  }

  if (options?.includeAbandonedAndReleased) {
    for (const e of parsedRuns) {
      if (verifiedRunIds.has(e.run.id) || !e.parsedRemote.success) continue;
      const ref = e.parsedRemote.data;
      const wsMetadata = workspaceMetaById.get(ref.workspaceId);
      if (e.needsAbandonedCheck && matchesAbandonedPreparedRemoteWorkspace(e.run.id, ref, wsMetadata)) {
        verifiedRunIds.add(e.run.id);
        continue;
      }
      if (e.needsReleasedUnchangedCheck && matchesReleasedUnchangedRemoteWorkspace(e.run.id, ref, wsMetadata)) {
        verifiedRunIds.add(e.run.id);
      }
    }
  }
  return { receiptIdByRunId, verifiedRunIds };
}

/** Only the host writes workspace operations. Adapter output and a user-supplied
 * repair note cannot substitute for this exact copyback receipt. Stop/authority
 * are checked separately at every continuation admission. */
export async function verifiedWorkspaceRepairReceipt(db: Db, run: WorkspaceRepairRunInput,
  { allowActiveWriter = false }: { allowActiveWriter?: boolean } = {}) {
  return (await resolveWorkspaceRepairBatch(db, run.companyId, [run], undefined, { allowActiveWriter })).receiptIdByRunId.get(run.id) ?? null;
}

/**
 * Batched `hasVerifiedWorkspaceRepair` across multiple runs in bounded O(1) DB waves,
 * sharing the exact single-owner repair, migration, snapshot-reuse, and abandonment proofs.
 */
export async function verifiedWorkspaceRepairRunIds(
  db: Db,
  companyId: string,
  runs: readonly WorkspaceRepairRunInput[],
  knownActionsById?: ReadonlyMap<string, KnownRecoveryActionForRepair>,
): Promise<Set<string>> {
  return (await resolveWorkspaceRepairBatch(db, companyId, runs, knownActionsById, {
    includeAbandonedAndReleased: true,
  })).verifiedRunIds;
}

export async function hasVerifiedWorkspaceRepair(db: Db, run: WorkspaceRepairRunInput,
  { allowActiveWriter = false }: { allowActiveWriter?: boolean } = {}) {
  return (await resolveWorkspaceRepairBatch(db, run.companyId, [run], undefined, {
    includeAbandonedAndReleased: true, allowActiveWriter,
  })).verifiedRunIds.has(run.id);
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
