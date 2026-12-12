import { sql, type SQL } from "drizzle-orm";
import { issues, issueThreadInteractions } from "@paperclipai/db";
import { PROVIDER_QUOTA_MONITOR_SERVICE_NAME, type IssueDisplayStatus } from "@paperclipai/shared";
import { externalWaitPathSql } from "./issue-external-wait-path.js";
import { activeIssueInteractionCondition } from "./issue-question-context.js";

// Liveness-first (626103b85a): only an active/escalated recovery action shows a task
// as Blocked. A resolved no-replay record is history and admits wakes, so it must not
// (upstream #22215 assumed it still held every wake).
/** Read-only projection shared by task reads, search, filters and counts.
 * Lifecycle status and locks remain admission/recovery inputs. Neither alone
 * proves that an agent still has active execution.
 *
 * A waiting external wait (HOM-543, e.g. a long-running-harness run) for the
 * current assignee is background work that wakes that agent when it ends, so it
 * shows as Monitoring rather than the not-running Todo glyph. Live runs,
 * recovery and review keep their precedence; the wait itself is unchanged.
 */
export function issueDisplayStatusSql(): SQL<IssueDisplayStatus> {
  // Drizzle removes column qualifiers in a single-table SELECT. Keep these
  // outer references explicitly qualified so correlated reads cannot bind to
  // the run/recovery table's own id or company_id instead.
  const issueId = sql`"issues"."id"`;
  const companyId = sql`"issues"."company_id"`;
  return sql<IssueDisplayStatus>`CASE
    WHEN ${issues.status} <> 'in_progress'
      OR ${issues.assigneeAgentId} IS NULL OR ${issues.assigneeUserId} IS NOT NULL
      THEN ${issues.status}
    WHEN EXISTS (
      SELECT 1 FROM heartbeat_runs display_run
      WHERE display_run.company_id = ${companyId}
        AND display_run.issue_id = ${issueId}
        AND display_run.status IN ('queued', 'running')
    ) THEN 'in_progress'
    WHEN EXISTS (
      SELECT 1 FROM issue_recovery_actions display_recovery
      WHERE display_recovery.company_id = ${companyId}
        AND display_recovery.source_issue_id = ${issueId}
        AND display_recovery.status IN ('active', 'escalated')
    ) THEN 'blocked'
    WHEN (${issues.executionState}->>'status' = 'pending'
      AND ${issues.executionState}->>'currentParticipant' IS NOT NULL)
      OR EXISTS (
        SELECT 1 FROM ${issueThreadInteractions}
        WHERE ${issueThreadInteractions.companyId} = ${companyId}
          AND ${issueThreadInteractions.issueId} = ${issueId}
          AND ${issueThreadInteractions.status} = 'pending'
          AND ${activeIssueInteractionCondition()}
      ) THEN 'in_review'
    WHEN ${issues.monitorNextCheckAt} IS NOT NULL
      AND ${issues.executionRunId} IS NULL AND ${issues.checkoutRunId} IS NULL
      AND COALESCE(${issues.executionState}#>>'{monitor,status}', 'scheduled') = 'scheduled'
      AND ${issues.executionPolicy}->'monitor' IS NOT NULL
      AND COALESCE(${issues.executionPolicy}#>>'{monitor,serviceName}', '') <> ${PROVIDER_QUOTA_MONITOR_SERVICE_NAME}
      THEN 'monitoring'
    WHEN ${externalWaitPathSql({
      id: issueId, companyId, status: issues.status, assigneeAgentId: issues.assigneeAgentId,
    })} THEN 'monitoring'
    ELSE 'todo' END`;
}
