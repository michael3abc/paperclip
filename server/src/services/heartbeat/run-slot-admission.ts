import { agents, heartbeatRuns, type Db } from "@paperclipai/db";
import { pmWorkerPolicySchema, isUuidLike } from "@paperclipai/shared";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { maxConcurrentRunsSql } from "./timer-policy.js";

export class MainWorkerSlotsFull extends Error {
  constructor(readonly mainAgentId: string) { super("The main agent has reached its concurrent worker limit."); this.name = "MainWorkerSlotsFull"; }
}

export class AgentRunSlotsFull extends Error {
  constructor(readonly agentId: string, readonly running: number, readonly limit: number) {
    super("The agent already runs as many runs at once as it allows.");
    this.name = "AgentRunSlotsFull";
  }
}

type ClaimingRun = Pick<typeof heartbeatRuns.$inferSelect, "id" | "companyId" | "agentId" | "retryOfRunId" | "contextSnapshot" | "nativeIssueId" | "issueId">;

export async function assertAgentRunSlotFree(tx: Pick<Db, "select">, run: ClaimingRun) {
  const previousRunId = (run.contextSnapshot as Record<string, unknown> | null)?.previousRunId;
  const replaced = [run.id, run.retryOfRunId, typeof previousRunId === "string" ? previousRunId : null]
    .filter((id): id is string => typeof id === "string" && isUuidLike(id));
  const [running] = await tx.select({ count: sql<number>`count(*)::int` }).from(heartbeatRuns).where(and(
    eq(heartbeatRuns.companyId, run.companyId), eq(heartbeatRuns.agentId, run.agentId), eq(heartbeatRuns.status, "running"),
    notInArray(heartbeatRuns.id, replaced)));
  const issueId = run.nativeIssueId ?? run.issueId ?? (run.contextSnapshot as Record<string, unknown> | null)?.issueId;
  const [agent] = await tx.select({ limit: maxConcurrentRunsSql(), dispatchOwnerId: sql<string | null>`(
    select owner.id from issues task join agents owner on owner.id = task.created_by_agent_id and owner.company_id = task.company_id
    where task.id = ${typeof issueId === "string" && isUuidLike(issueId) ? issueId : null}::uuid
      and task.company_id = ${run.companyId} and task.assignee_agent_id = ${run.agentId}
      and task.assignee_adapter_overrides->>'workerSelectionId' is not null
      and owner.id <> ${run.agentId} and owner.adapter_type = 'ccpocket_bridge' and owner.adapter_config->>'role' = 'main'
      and owner.runtime_config->'pmDelegation'->>'maxConcurrentWorkers' is not null
  )` }).from(agents)
    .where(and(eq(agents.id, run.agentId), eq(agents.companyId, run.companyId)));
  if (!agent) return;
  const count = Number(running?.count ?? 0);
  const limit = Number(agent.limit);
  if (count >= limit) throw new AgentRunSlotsFull(run.agentId, count, limit);
  if (!agent.dispatchOwnerId) return;
  // Claims from every provider serialize on their main, before counting.
  const [owner] = await tx.select({ runtimeConfig: agents.runtimeConfig }).from(agents).where(and(
    eq(agents.id, agent.dispatchOwnerId), eq(agents.companyId, run.companyId))).for("no key update");
  if (!owner) return;
  const policy = pmWorkerPolicySchema.parse(owner.runtimeConfig?.pmDelegation);
  if (policy.maxConcurrentWorkers === undefined) return;
  const [workers] = await tx.select({ count: sql<number>`count(distinct coalesce(${heartbeatRuns.nativeIssueId}::text, ${heartbeatRuns.issueId}::text, ${heartbeatRuns.contextSnapshot}->>'issueId'))::int` }).from(heartbeatRuns).where(and(
    eq(heartbeatRuns.companyId, run.companyId), eq(heartbeatRuns.status, "running"), notInArray(heartbeatRuns.id, replaced),
    sql`exists (select 1 from issues task where task.company_id = ${run.companyId}
      and task.id::text = coalesce(${heartbeatRuns.nativeIssueId}::text, ${heartbeatRuns.issueId}::text, ${heartbeatRuns.contextSnapshot}->>'issueId')
      and task.created_by_agent_id = ${agent.dispatchOwnerId} and task.assignee_agent_id = ${heartbeatRuns.agentId}
      and task.assignee_agent_id <> ${agent.dispatchOwnerId} and task.assignee_adapter_overrides->>'workerSelectionId' is not null)`,
  ));
  if (Number(workers?.count ?? 0) >= policy.maxConcurrentWorkers) throw new MainWorkerSlotsFull(agent.dispatchOwnerId);
}
