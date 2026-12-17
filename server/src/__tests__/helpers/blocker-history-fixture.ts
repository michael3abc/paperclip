import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { agents, issueComments, issues, type Db } from "@paperclipai/db";

/**
 * HOM-1560: skewed, synthetic execution-blocker history in one company.
 *
 * Production's slow Chat detail read evaluated the recovery-action predicates
 * for one task that had many saved recovery rows while the company owned about
 * 25,000 runs and 11,000 recovery rows. This builds that shape in a disposable
 * database: a long-history chat task (with an older conversation boundary), a
 * short-history chat task, an ordinary task, and many unrelated tasks whose
 * rows make a company-wide scan expensive. Only synthetic data is written.
 */
export type BlockerHistoryShape = {
  /** Unrelated tasks that own the bulk of the company's runs. */
  otherIssues: number;
  /** Total heartbeat runs in the company (hot + other). */
  runs: number;
  /** Total recovery rows in the company (hot + short + other). */
  recoveryRows: number;
  /** Recovery rows on the long-history task. */
  longHistory: number;
  /** Recovery rows on the short-history task. */
  shortHistory: number;
  workspaceOperations: number;
  wakeups: number;
};

export const PRODUCTION_LIKE_SHAPE: BlockerHistoryShape = {
  otherIssues: 3000, runs: 25_000, recoveryRows: 11_000, longHistory: 600, shortHistory: 5,
  workspaceOperations: 20_000, wakeups: 20_000,
};

export const SMALL_SHAPE: BlockerHistoryShape = {
  otherIssues: 40, runs: 400, recoveryRows: 160, longHistory: 40, shortHistory: 3,
  workspaceOperations: 120, wakeups: 120,
};

const UNSAFE = "restore_unsafe_archive";
const SCHEMA_RESTORE = "paperclip.workspace-restore-recovery.v1";

/**
 * Row kinds cycled over a task's runs. `kind` is the index into this list.
 * They cover the branches that the blocker predicates distinguish.
 */
export const RECOVERY_ROW_KINDS = [
  "unsafe_unreleased", "ordinary_resolved", "unsafe_released", "restore_failed_retained", "unrelated_cause",
  "native_export_resolved", "malformed_run_id", "uppercase_run_id", "source_run_id_only", "legacy_conversation",
  "no_run_id", "obligation_input",
] as const;

export type SeededBlockerHistory = {
  companyId: string;
  agentId: string;
  userId: string;
  longIssueId: string;
  shortIssueId: string;
  plainIssueId: string;
  noRecordIssueId: string;
  foreignIssueId: string;
  foreignCompanyId: string;
};

/** SQL that inserts the recovery rows for one task from the task's runs. */
function recoveryRowsSql(input: {
  companyId: string; issueId: string; count: number; boundaryAt: Date | null; startAt: Date; activeOne: boolean;
}) {
  const { companyId, issueId, count, boundaryAt, startAt, activeOne } = input;
  return sql`
    with source_runs as (
      select id, row_number() over (order by created_at, id) - 1 as n
      from heartbeat_runs
      where company_id = ${companyId} and coalesce(native_issue_id, issue_id) = ${issueId}
        and status in ('failed', 'cancelled', 'interrupted')
    ), run_count as (select count(*)::int as total from source_runs),
    series as (
      select g as i from generate_series(0, ${count}::int - 1) g
    ), picked as (
      select s.i, s.i % ${RECOVERY_ROW_KINDS.length} as kind, r.id as run_id
      from series s cross join run_count c
      join source_runs r on r.n = s.i % greatest(c.total, 1)
    )
    insert into issue_recovery_actions (
      company_id, source_issue_id, kind, status, owner_type, cause, fingerprint, evidence, next_action,
      resolution_note, resolved_at, created_at, updated_at
    )
    select ${companyId}::uuid, ${issueId}::uuid, 'active_run_watchdog',
      case when ${activeOne} and p.i = ${count}::int - 1 then 'active' else 'resolved' end,
      case when p.kind in (0, 2, 3, 5) then 'board' else 'agent' end,
      case p.kind
        when 0 then 'legacy_execution_requires_reconciliation'
        when 1 then 'native_provider_terminal_failed'
        when 2 then 'legacy_execution_requires_reconciliation'
        when 3 then 'native_provider_terminal_failed'
        when 4 then 'adapter_failed'
        when 5 then 'native_workspace_sync_out_unrecoverable'
        when 9 then 'legacy_execution_requires_reconciliation'
        when 11 then 'continuation_evidence_incomplete'
        else 'native_provider_terminal_failed' end,
      'fp-' || p.i || '-' || ${issueId}::text,
      case p.kind
        when 0 then jsonb_build_object('runId', p.run_id::text, 'workspaceRestoreFailure', ${sql.raw(`'${UNSAFE}'`)})
        when 1 then jsonb_build_object('runId', p.run_id::text)
        when 2 then jsonb_build_object('runId', p.run_id::text, 'workspaceRestoreFailure', ${sql.raw(`'${UNSAFE}'`)},
          'systemRecovery', jsonb_build_object('schema', 'paperclip.system-recovery.v1', 'policyVersion', 1,
            'sourceRunId', p.run_id::text, 'state', 'complete', 'preservationOperationIds', jsonb_build_array(p.run_id::text)),
          'workspaceRecovery', jsonb_build_object('schema', 'paperclip.workspace-recovery.v1', 'runId', p.run_id::text,
            'status', 'recovered'))
        when 3 then jsonb_build_object('runId', p.run_id::text, 'workspaceRestoreFailure', 'restore_failed',
          'workspaceRestoreRecovery', jsonb_build_object('schema', ${sql.raw(`'${SCHEMA_RESTORE}'`)}))
        when 4 then jsonb_build_object('runId', p.run_id::text)
        when 5 then jsonb_build_object('runId', p.run_id::text)
        when 6 then jsonb_build_object('runId', 'NOT-A-UUID', 'workspaceRestoreFailure', ${sql.raw(`'${UNSAFE}'`)})
        when 7 then jsonb_build_object('runId', upper(p.run_id::text), 'workspaceRestoreFailure', ${sql.raw(`'${UNSAFE}'`)})
        when 8 then jsonb_build_object('sourceRunId', p.run_id::text, 'workspaceRestoreFailure', ${sql.raw(`'${UNSAFE}'`)})
        when 9 then jsonb_build_object('runId', p.run_id::text)
        when 11 then jsonb_build_object('runId', p.run_id::text, 'deliveryState', 'unknown')
        else jsonb_build_object('workspaceRestoreFailure', ${sql.raw(`'${UNSAFE}'`)}) end,
      'Inspect saved work.',
      case when p.kind = 5 then 'new_source_execution_path' else null end,
      ${startAt.toISOString()}::timestamptz + (p.i * interval '1 minute'),
      ${startAt.toISOString()}::timestamptz + (p.i * interval '1 minute'),
      ${startAt.toISOString()}::timestamptz + (p.i * interval '1 minute')
    from picked p`;
}

export async function seedBlockerHistory(db: Db, shape: BlockerHistoryShape, base: {
  companyId: string; agentId: string; userId: string; foreignCompanyId: string; foreignIssueId: string;
}): Promise<SeededBlockerHistory> {
  const { companyId, agentId, userId } = base;
  const t0 = new Date("2026-10-01T00:00:00.000Z");

  // Unrelated tasks first, so their rows exist when the hot task is read.
  await db.execute(sql`
    insert into issues (company_id, title, status)
    select ${companyId}::uuid, 'Other ' || g, 'done' from generate_series(1, ${shape.otherIssues}::int) g`);

  const [plain, noRecord] = await db.insert(issues).values([
    { companyId, title: "Plain task", status: "in_progress", assigneeAgentId: agentId, createdByUserId: userId },
    { companyId, title: "No-record task", status: "todo", assigneeAgentId: agentId, createdByUserId: userId },
  ]).returning();

  const chatValues = (title: string, slot: number) => ({
    companyId, title, scope: "chat" as const, status: "in_progress" as const, assigneeAgentId: agentId, createdByUserId: userId,
    conversationAgentId: agentId, conversationUserId: userId, conversationSlot: slot, conversationState: "waiting" as const,
  });
  const [long, short] = await db.insert(issues).values([chatValues("Long history chat", 1), chatValues("Short history chat", 2)]).returning();

  // Runs. Hot tasks own 400/6 failed runs, mixed legacy and native. The rest
  // belong to other tasks, with a status/runtime mix typical of the company.
  const hotRuns = (issueId: string, n: number) => db.execute(sql`
    insert into heartbeat_runs (company_id, agent_id, status, runtime_mode, scope_kind, issue_id, native_issue_id,
      context_snapshot, result_json, finished_at, created_at, updated_at, error_code)
    select ${companyId}::uuid, ${agentId}::uuid,
      (array['failed', 'cancelled', 'interrupted'])[1 + g % 3],
      case when g % 2 = 0 then 'native' else 'legacy' end, 'issue',
      case when g % 2 = 0 then null else ${issueId}::uuid end,
      case when g % 2 = 0 then ${issueId}::uuid else null end,
      jsonb_build_object('issueId', ${issueId}::text),
      case when g % 5 = 0 then jsonb_build_object('workspaceRestoreFailure', ${sql.raw(`'${UNSAFE}'`)}) else '{}'::jsonb end,
      ${t0.toISOString()}::timestamptz + (g * interval '1 minute'), ${t0.toISOString()}::timestamptz + (g * interval '1 minute'),
      ${t0.toISOString()}::timestamptz + (g * interval '1 minute'),
      case when g % 4 = 0 then 'process_lost' else 'adapter_failed' end
    from generate_series(0, ${n}::int - 1) g`);
  await hotRuns(long!.id, Math.max(shape.longHistory, 8));
  await hotRuns(short!.id, Math.max(shape.shortHistory, 3));
  await hotRuns(plain!.id, 4);

  const otherRuns = Math.max(shape.runs - Math.max(shape.longHistory, 8) - Math.max(shape.shortHistory, 3) - 4, 0);
  await db.execute(sql`
    with other as (select id, row_number() over (order by id) - 1 as n from issues
      where company_id = ${companyId} and title like 'Other %'), c as (select count(*)::int as total from other)
    insert into heartbeat_runs (company_id, agent_id, status, runtime_mode, scope_kind, issue_id, native_issue_id,
      context_snapshot, result_json, finished_at, created_at, updated_at, error_code)
    select ${companyId}::uuid, ${agentId}::uuid,
      (array['succeeded', 'failed', 'cancelled', 'succeeded', 'interrupted', 'timed_out'])[1 + g % 6],
      case when g % 3 = 0 then 'native' else 'legacy' end, 'issue',
      case when g % 3 = 0 then null else o.id end, case when g % 3 = 0 then o.id else null end,
      jsonb_build_object('issueId', o.id::text, 'source', 'bench', 'padding', repeat('x', 400)),
      case when g % 17 = 0 then jsonb_build_object('workspaceRestoreFailure', ${sql.raw(`'${UNSAFE}'`)}) else '{}'::jsonb end,
      ${t0.toISOString()}::timestamptz + (g * interval '7 seconds'), ${t0.toISOString()}::timestamptz + (g * interval '7 seconds'),
      ${t0.toISOString()}::timestamptz + (g * interval '7 seconds'), 'adapter_failed'
    from generate_series(0, ${otherRuns}::int - 1) g
    join c on true join other o on o.n = g % greatest(c.total, 1)`);

  // Recovery rows: long and short history for the hot tasks, the remainder
  // spread over other tasks.
  const longAt = new Date(t0.getTime());
  await db.execute(recoveryRowsSql({ companyId, issueId: long!.id, count: shape.longHistory, boundaryAt: null, startAt: longAt, activeOne: true }));
  await db.execute(recoveryRowsSql({ companyId, issueId: short!.id, count: shape.shortHistory, boundaryAt: null, startAt: longAt, activeOne: true }));

  const remainder = Math.max(shape.recoveryRows - shape.longHistory - shape.shortHistory, 0);
  await db.execute(sql`
    with per_issue as (
      select coalesce(native_issue_id, issue_id) as issue_id, id as run_id,
        row_number() over (partition by coalesce(native_issue_id, issue_id) order by created_at, id) as n
      from heartbeat_runs where company_id = ${companyId} and status in ('failed', 'cancelled', 'interrupted')
        and coalesce(native_issue_id, issue_id) in (select id from issues where company_id = ${companyId} and title like 'Other %')
    ), picked as (
      select issue_id, run_id, (row_number() over (order by issue_id, n) - 1)::int as i from per_issue
    )
    insert into issue_recovery_actions (company_id, source_issue_id, kind, status, owner_type, cause, fingerprint,
      evidence, next_action, created_at, updated_at)
    select ${companyId}::uuid, issue_id, 'active_run_watchdog', 'resolved', case when i % 4 = 0 then 'board' else 'agent' end,
      (array['legacy_execution_requires_reconciliation', 'native_provider_terminal_failed', 'adapter_failed',
        'native_workspace_sync_out_unrecoverable'])[1 + i % 4],
      'fp-other-' || i, case when i % 3 = 0
        then jsonb_build_object('runId', run_id::text, 'workspaceRestoreFailure', ${sql.raw(`'${UNSAFE}'`)})
        else jsonb_build_object('runId', run_id::text) end,
      'Inspect saved work.', ${t0.toISOString()}::timestamptz + (i * interval '37 seconds'), ${t0.toISOString()}::timestamptz + (i * interval '37 seconds')
    from picked where i < ${remainder}::int`);

  // Tables that the predicates reach through text comparisons.
  await db.execute(sql`
    with sample as (
      select id, native_issue_id, issue_id, row_number() over (order by id) - 1 as rn
      from heartbeat_runs where company_id = ${companyId} limit 5000
    ), c as (select count(*)::int as total from sample)
    insert into workspace_operations (company_id, heartbeat_run_id, issue_id, phase, status, metadata, created_at, updated_at)
    select ${companyId}::uuid, r.id, coalesce(r.native_issue_id, r.issue_id),
      (array['workspace_recovery', 'workspace_finalize', 'workspace_prepare', 'workspace_recovery_snapshot'])[1 + g % 4],
      'succeeded', jsonb_build_object('recoveryActionId', gen_random_uuid()::text, 'owningService', 'workspace_recovery'),
      ${t0.toISOString()}::timestamptz, ${t0.toISOString()}::timestamptz
    from generate_series(0, ${shape.workspaceOperations}::int - 1) g
    join c on true join sample r on r.rn = g % greatest(c.total, 1)`);
  await db.execute(sql`
    insert into agent_wakeup_requests (company_id, agent_id, source, status, payload, requested_by_actor_type,
      requested_by_actor_id, requested_at, created_at, updated_at)
    select ${companyId}::uuid, ${agentId}::uuid, 'automation', (array['completed', 'failed', 'deferred_issue_execution'])[1 + g % 3],
      jsonb_build_object('issueId', (select id::text from issues where company_id = ${companyId} and title = 'Plain task'),
        'commentId', gen_random_uuid()::text), 'user', ${userId},
      ${t0.toISOString()}::timestamptz, ${t0.toISOString()}::timestamptz, ${t0.toISOString()}::timestamptz
    from generate_series(0, ${shape.wakeups}::int - 1) g`);

  // Conversation boundary: a comment half way through the long task's history
  // (and the short task's), so older rows are "before the reset".
  const boundaryFor = async (issueId: string, history: number) => {
    const at = new Date(t0.getTime() + Math.floor(history / 2) * 60_000 + 30_000);
    const [comment] = await db.insert(issueComments).values({
      companyId, issueId, authorUserId: userId, authorType: "user", body: "/new", createdAt: at, updatedAt: at,
    }).returning();
    await db.update(issues).set({ conversationBoundaryCommentId: comment!.id }).where(sql`${issues.id} = ${issueId}`);
    return comment!.id;
  };
  await boundaryFor(long!.id, shape.longHistory);
  await boundaryFor(short!.id, shape.shortHistory);

  await db.execute(sql`analyze heartbeat_runs`);
  await db.execute(sql`analyze issue_recovery_actions`);
  await db.execute(sql`analyze workspace_operations`);
  await db.execute(sql`analyze agent_wakeup_requests`);
  await db.execute(sql`analyze issues`);
  await db.execute(sql`analyze issue_comments`);

  return {
    companyId, agentId, userId, longIssueId: long!.id, shortIssueId: short!.id, plainIssueId: plain!.id,
    noRecordIssueId: noRecord!.id, foreignIssueId: base.foreignIssueId, foreignCompanyId: base.foreignCompanyId,
  };
}

export { agents, randomUUID };
