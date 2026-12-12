import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { agents, companies, companyMemberships, heartbeatRuns, issues, projects, principalPermissionGrants, type Db } from "@paperclipai/db";
import {
  DECISION_DELEGATION_PERMISSION, delegatedDecisionScopeSchema,
  type DecisionDelegationScope, type DelegatedDecisionContext,
  type HumanReservedDecisionReason, isUuidLike,
} from "@paperclipai/shared";
import { conflict, forbidden } from "../errors.js";
import { mainAgentProjectId } from "./main-agent-workers.js";
import { persistActivity, publishActivity } from "./activity-log.js";

export type ActiveDecisionDelegation = {
  id: string; companyId: string; agentId: string; ownerUserId: string;
  scope: DecisionDelegationScope;
};

export function decisionFingerprint(value: unknown): string {
  const canonical = (input: unknown): unknown => Array.isArray(input) ? input.map(canonical)
    : input !== null && typeof input === "object"
      ? Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]))
      : input;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

/** A request may add a restriction; omission can never remove a platform gate. */
export function approvalReservedReasons(type: string, payload: Record<string, unknown>): HumanReservedDecisionReason[] {
  const reasons = new Set<HumanReservedDecisionReason>();
  if (payload.humanOnly === true || payload.ownerOnly === true || payload.resolverPolicy === "human_only") reasons.add("explicit_human");
  if (payload.sensitiveDataExport === true) reasons.add("sensitive_data_export");
  if (payload.irreversible === true || payload.destructive === true) reasons.add("major_irreversible_destruction");
  // These are capability-bearing fields consumed by platform operations, not a
  // model's assertion that an operation is low risk.
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (["permissionKey", "permissions", "grants", "membershipRole", "toolPolicy", "accessPolicy", "secretProposal", "securityPolicy"].includes(key)) reasons.add("account_security_expansion");
      if (["decisionDelegation", "delegateAgentId", "delegationScope"].includes(key)) reasons.add("delegation_change");
      visit(child);
    }
  };
  visit(payload);
  if (!["hire_agent", "approve_ceo_strategy", "budget_override_required", "request_board_approval"].includes(type)) reasons.add("explicit_human");
  return [...reasons];
}

export async function assertDecisionDelegationOwner(db: Db, companyId: string, userId: string) {
  const [membership] = await db.select({ id: companyMemberships.id }).from(companyMemberships).where(and(
    eq(companyMemberships.companyId, companyId), eq(companyMemberships.principalType, "user"),
    eq(companyMemberships.principalId, userId), eq(companyMemberships.status, "active"),
    eq(companyMemberships.membershipRole, "owner"),
  )).limit(1);
  if (!membership) throw forbidden("Only the human company Owner may change decision delegation");
}

export async function readDecisionDelegation(db: Db, companyId: string, options: { includeDisabled?: boolean; lock?: boolean } = {}): Promise<ActiveDecisionDelegation | null> {
  const query = db.select().from(principalPermissionGrants).where(and(
    eq(principalPermissionGrants.companyId, companyId), eq(principalPermissionGrants.permissionKey, DECISION_DELEGATION_PERMISSION),
  ));
  const rows = await (options.lock ? query.for("share") : query);
  if (!rows.length) return null;
  if (rows.length !== 1) throw conflict("Ambiguous company decision delegation");
  const row = rows[0]!;
  const parsed = delegatedDecisionScopeSchema.safeParse(row.scope);
  if (!parsed.success || row.principalType !== "agent" || !row.grantedByUserId) throw forbidden("Invalid Owner decision delegation");
  if (!options.includeDisabled && (!parsed.data.enabled || Date.parse(parsed.data.activatedAt) > Date.now())) return null;
  await assertDecisionDelegationOwner(db, companyId, row.grantedByUserId);
  const [agent] = await db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, row.principalId), eq(agents.companyId, companyId))).limit(1);
  if (!agent) throw conflict("The delegated agent is unavailable; the request remains pending");
  return { id: row.id, companyId, agentId: row.principalId, ownerUserId: row.grantedByUserId, scope: parsed.data };
}

export async function saveDecisionDelegation(db: Db, input: {
  companyId: string; ownerUserId: string; agentId: string; baseRevision: string | null;
  enabled: boolean; allowSelfApproval: boolean; scopes: DecisionDelegationScope["scopes"];
  reason?: string;
}) {
  let publication: Parameters<typeof publishActivity>[0] | undefined;
  const result = await db.transaction(async tx => {
    const database = tx as unknown as Db;
    await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, input.companyId)).for("update");
    await assertDecisionDelegationOwner(database, input.companyId, input.ownerUserId);
    const rows = await tx.select().from(principalPermissionGrants).where(and(
      eq(principalPermissionGrants.companyId, input.companyId), eq(principalPermissionGrants.permissionKey, DECISION_DELEGATION_PERMISSION),
    )).for("update");
    if (rows.length > 1) throw conflict("Ambiguous company decision delegation");
    const previous = rows[0];
    const oldScope = previous ? delegatedDecisionScopeSchema.parse(previous.scope) : null;
    if ((oldScope?.revision ?? null) !== input.baseRevision) throw conflict("Decision delegation changed; reload its current revision");
    if (previous?.grantedByUserId && previous.grantedByUserId !== input.ownerUserId) throw forbidden("Only the granting Owner may change this delegation");
    const [agent] = await tx.select().from(agents).where(and(eq(agents.id, input.agentId), eq(agents.companyId, input.companyId))).limit(1);
    if (!agent || agent.status === "terminated") throw forbidden("The delegate must be a company agent available for delegation");
    const scope: DecisionDelegationScope = { version: 1, revision: randomUUID(),
      activatedAt: new Date().toISOString(), enabled: input.enabled, allowSelfApproval: input.allowSelfApproval, scopes: input.scopes };
    const values = { principalType: "agent", principalId: input.agentId, scope, grantedByUserId: input.ownerUserId, updatedAt: new Date() };
    const [saved] = previous
      ? await tx.update(principalPermissionGrants).set(values).where(eq(principalPermissionGrants.id, previous.id)).returning()
      : await tx.insert(principalPermissionGrants).values({ ...values, companyId: input.companyId, permissionKey: DECISION_DELEGATION_PERMISSION }).returning();
    const activity = await persistActivity(database, { companyId: input.companyId, actorType: "user", actorId: input.ownerUserId,
      action: "delegation.updated", entityType: "agent", entityId: input.agentId,
      details: { grantId: saved!.id, previousRevision: input.baseRevision, scope, reason: input.reason ?? "Owner delegation configuration" } });
    publication = activity.publication;
    return saved!;
  });
  if (publication) publishActivity(publication);
  return result;
}


export async function readDecisionAuthority(db: Db, companyId: string, context: DelegatedDecisionContext, options: { lock?: boolean } = {}) {
  if ("authority" in context) throw forbidden("Retired project PM decision authority", { code: "legacy_pm_removed" });
  return readDecisionDelegation(db, companyId, options);
}

/** Facts here come from the persisted request/issue, never an agent-supplied risk rating. */
export async function routeDelegatedDecision(db: Db, input: {
  companyId: string; issueId?: string | null; requesterAgentId: string | null;
  sourceRunId: string | null; fingerprint: string; createdAt: Date;
  category: "interaction" | "approval" | "runtime";
  reservedReasons: HumanReservedDecisionReason[];
  /** The worker's audience preference alone, without an independent human gate. */
  agentRequestedHumanOnly?: boolean;
  requiredScopes?: DecisionDelegationScope["scopes"];
}): Promise<DelegatedDecisionContext | null> {
  const requiredScopes: DecisionDelegationScope["scopes"] = [...new Set([
    input.category === "approval" ? "general_approvals" as const : "task_decisions" as const,
    ...(input.requiredScopes ?? []),
  ])];
  const [requester] = input.requesterAgentId ? await db.select().from(agents).where(and(eq(agents.id, input.requesterAgentId), eq(agents.companyId, input.companyId))).limit(1) : [];
  if (input.requesterAgentId && !requester || !requester && input.category !== "approval") throw forbidden("Decision requester is outside the company");
  const [sourceRun] = input.sourceRunId ? await db.select().from(heartbeatRuns).where(and(eq(heartbeatRuns.id, input.sourceRunId), eq(heartbeatRuns.companyId, input.companyId))).limit(1) : [];
  if (input.sourceRunId && (!sourceRun || sourceRun.agentId !== input.requesterAgentId)) throw forbidden("Decision source run is outside the requester");
  const runIssueId = sourceRun?.nativeIssueId ?? sourceRun?.issueId ??
    (typeof sourceRun?.contextSnapshot?.issueId === "string" ? sourceRun.contextSnapshot.issueId : null);
  const sourceIssueId = input.issueId ?? runIssueId;
  const [issue] = sourceIssueId ? await db.select().from(issues).where(and(eq(issues.id, sourceIssueId), eq(issues.companyId, input.companyId))).limit(1) : [];
  const isOwnConversation = requester && issue?.conversationAgentId === requester.id;
  if (runIssueId && input.issueId && runIssueId !== input.issueId && !isOwnConversation) {
    throw forbidden("Decision task differs from the source run");
  }
  if (sourceIssueId && !issue) throw forbidden("Decision task is outside the company");
  const grant = await readDecisionDelegation(db, input.companyId, { lock: true });
  if (!grant || input.createdAt.getTime() < Date.parse(grant.scope.activatedAt)
    || !requiredScopes.every(scope => grant.scope.scopes.includes(scope))) return null;
  // Owner 2026-11-14 「直接把 PM 這個邏輯拔掉，就留 main 有所有權限」: project mains hold
  // decision authority. Agent Chat requests and a main's own questions stay with the Owner.
  const requesterMainProjectId = requester ? mainAgentProjectId(requester) : null;
  if (issue?.conversationAgentId || (requesterMainProjectId && input.category !== "approval")) return null;
  // Owner 2026-11-14 「為啥要給 michael ? 直接給 mian 自己處理」: the relevant main decides.
  // A main approves its own requests; any other request goes to the project's lead, else
  // the task's own main.
  const recipient = requester && requesterMainProjectId ? { agentId: requester.id, projectId: requesterMainProjectId }
    : await taskMainRecipient(db, input.companyId, issue ?? null, requester?.id ?? null);
  const base = {
    version: 1 as const, grantId: grant.id, grantRevision: grant.scope.revision, ownerUserId: grant.ownerUserId,
    delegateAgentId: grant.agentId, sourceRunId: input.sourceRunId, sourceFingerprint: input.fingerprint,
    revision: randomUUID(), requiredScopes,
  };
  if (!recipient) {
    // Owner 2026-11-14 「「找不到 main 的卡片」或「預算超額審批」改由 momo 決定」: a request with no
    // main (including budget-threshold approvals, which have no requester or task) goes to
    // the company delegate; any reserved reason keeps it with the Owner.
    const reservedReasons = [...new Set([...input.reservedReasons,
      ...(input.category === "interaction" && input.agentRequestedHumanOnly ? ["explicit_human" as const] : []),
    ])];
    const human = reservedReasons.length > 0 || (requester?.id === grant.agentId && !grant.scope.allowSelfApproval);
    return { ...base, level: human ? "human" : "delegate", recipientAgentId: human ? null : grant.agentId,
      projectId: issue?.projectId ?? null, reservedReasons };
  }
  // Worker audience preferences may go to the main; independent interaction
  // reservations must survive. Approval/runtime authority is unchanged.
  const reservedReasons = input.category === "interaction" ? input.reservedReasons
    : input.reservedReasons.filter(reason => reason === "explicit_human");
  return { ...base, level: reservedReasons.length ? "human" : "pm",
    recipientAgentId: reservedReasons.length ? null : recipient.agentId, projectId: recipient.projectId, reservedReasons };
}

/** The project's lead (unless it asked), else the main that created the task directly or from its run. */
async function taskMainRecipient(db: Db, companyId: string, issue: typeof issues.$inferSelect | null, requesterId: string | null) {
  if (!issue) return null;
  if (issue.projectId) {
    const lead = await projectLeadAgentId(db, companyId, issue.projectId);
    if (lead && lead !== requesterId) return { agentId: lead, projectId: issue.projectId };
  }
  const main = async (agentId: string | null | undefined) => {
    if (!agentId) return null;
    const [agent] = await db.select().from(agents).where(and(eq(agents.id, agentId), eq(agents.companyId, companyId))).limit(1);
    const mainProjectId = agent ? mainAgentProjectId(agent) : null;
    return agent && mainProjectId ? { agentId: agent.id, projectId: issue.projectId ?? mainProjectId } : null;
  };
  const creator = await main(issue.createdByAgentId);
  if (creator || !issue.originRunId || !isUuidLike(issue.originRunId)) return creator;
  const [originRun] = await db.select({ agentId: heartbeatRuns.agentId }).from(heartbeatRuns)
    .where(and(eq(heartbeatRuns.id, issue.originRunId), eq(heartbeatRuns.companyId, companyId))).limit(1);
  return main(originRun?.agentId);
}

export async function assertDelegatedDecisionActor(db: Db, input: {
  companyId: string; context: DelegatedDecisionContext; agentId: string; runId: string;
  revision: string; fingerprint: string;
}) {
  const { context } = input;
  if (context.revision !== input.revision || context.sourceFingerprint !== input.fingerprint) throw conflict("Delegated request has changed; the old answer is stale");
  if (context.level === "human" || context.reservedReasons.length || context.recipientAgentId !== input.agentId) throw forbidden("This request is not delegated to this agent");
  const grant = await readDecisionAuthority(db, input.companyId, context, { lock: true });
  if (!grant || grant.id !== context.grantId || grant.scope.revision !== context.grantRevision || grant.agentId !== context.delegateAgentId) throw forbidden("The delegation is no longer current");
  if (!context.requiredScopes.every(scope => (grant.scope.scopes as string[]).includes(scope))) throw forbidden("This operation is outside the delegation scope");
  const agent = await assertDelegatedDecisionRun(db, input);
  if (context.level === "pm" && !mainAgentProjectId(agent)
    && !(context.projectId && await projectLeadAgentId(db, input.companyId, context.projectId) === agent.id))
    throw forbidden("PM-level decisions are limited to a main or the project's lead");
  return grant;
}

/** Also enforce the run boundary for an empty delegated inbox. */
export async function assertDelegatedDecisionRun(db: Db, input: { companyId: string; agentId: string; runId: string }) {
  const [run] = await db.select().from(heartbeatRuns).where(and(eq(heartbeatRuns.id, input.runId), eq(heartbeatRuns.companyId, input.companyId), eq(heartbeatRuns.agentId, input.agentId))).limit(1).for("share");
  if (!run || run.status !== "running") throw forbidden("A current running agent turn is required to decide");
  const [agent] = await db.select().from(agents).where(and(eq(agents.id, input.agentId), eq(agents.companyId, input.companyId))).limit(1).for("share");
  if (!agent || ["paused", "terminated", "pending_approval"].includes(agent.status)) throw forbidden("The deciding agent is unavailable");
  return agent;
}

/** Escalation goes to the human Owner from either level (Owner 2026-11-14). */
export function nextDelegatedDecision(context: DelegatedDecisionContext, humanReason?: HumanReservedDecisionReason): DelegatedDecisionContext {
  if (context.level === "human") throw conflict("The request is already waiting for the human Owner");
  return { ...context, revision: randomUUID(), level: "human", recipientAgentId: null,
    reservedReasons: [...new Set([...context.reservedReasons, humanReason ?? "uncertain"])] };
}

async function projectLeadAgentId(db: Db, companyId: string, projectId: string): Promise<string | null> {
  const [project] = await db.select({ lead: projects.leadAgentId }).from(projects)
    .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId))).limit(1);
  return project?.lead ?? null;
}
