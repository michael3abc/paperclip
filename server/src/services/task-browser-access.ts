import { and, eq, sql } from "drizzle-orm";
import { agents, companyMemberships, instanceUserRoles, issues, type Db } from "@paperclipai/db";
import { isUuidLike } from "@paperclipai/shared";
import { verifyLocalAgentJwt } from "../agent-auth-jwt.js";
import { agentRunWritesRevoked } from "../agent-run-cancellation.js";
import { forbidden } from "../errors.js";
import { loadAgentRunAuthentication } from "../middleware/agent-run-authentication.js";
import { adapterSessionWriteAllowed } from "./adapter-session-authority.js";
import { boundRunIssueId } from "./run-task-binding.js";
import type { BrowserScope } from "./task-browser.js";

export async function taskBrowserProfilePolicy(db: Db, scope: BrowserScope) {
  const agentId = sql<string | null>`coalesce(${issues.conversationAgentId}, ${issues.assigneeAgentId})`;
  const [row] = await db.select({
    agentId, matchedAgentId: agents.id,
    profiles: sql<unknown>`${agents.runtimeConfig}->'taskBrowserProfiles'`,
    hasPolicy: sql<boolean>`${agents.runtimeConfig} ? 'taskBrowserProfiles'`,
  }).from(issues).leftJoin(agents, and(eq(agents.id, agentId), eq(agents.companyId, issues.companyId)))
    .where(and(eq(issues.id, scope.issueId), eq(issues.companyId, scope.companyId)));
  return row && row.agentId === row.matchedAgentId ? row : null;
}

export async function requireTaskBrowserAgentRun(db: Db, scope: BrowserScope, agentId: string | null, token: string) {
  const claims = verifyLocalAgentJwt(token, { strictRunAuthority: true });
  if (!claims || !isUuidLike(claims.run_id) || claims.company_id !== scope.companyId || claims.sub !== agentId) {
    throw forbidden("A signed run for the task's agent is required");
  }
  const binding = { runId: claims.run_id, companyId: scope.companyId, agentId: claims.sub };
  const [run] = await loadAgentRunAuthentication(db, binding);
  if (run?.status !== "running" || boundRunIssueId({ ...run, contextSnapshot: run.taskContext }) !== scope.issueId
    || agentRunWritesRevoked(run) || !await adapterSessionWriteAllowed(db, binding)) {
    throw forbidden("The run does not own this task");
  }
  return binding;
}

export async function taskBrowserMember(db: Db, userId: string, companyId: string) {
  const [member] = await db.select({ id: companyMemberships.id }).from(companyMemberships).where(and(
    eq(companyMemberships.companyId, companyId), eq(companyMemberships.principalId, userId),
    eq(companyMemberships.principalType, "user"), eq(companyMemberships.status, "active")));
  return Boolean(member);
}
export async function taskBrowserIssue(db: Db, issueId: string) {
  const [issue] = await db.select({ id: issues.id, companyId: issues.companyId }).from(issues).where(eq(issues.id, issueId));
  return issue ?? null;
}
export async function taskBrowserHolderIssue(db: Db, issueId: string, companyId: string) {
  const [issue] = await db.select({ issueId: issues.id, identifier: issues.identifier, title: issues.title })
    .from(issues).where(and(eq(issues.id, issueId), eq(issues.companyId, companyId)));
  return issue ?? null;
}
export async function taskBrowserAdmin(db: Db, userId: string) {
  const [admin] = await db.select({ id: instanceUserRoles.id }).from(instanceUserRoles)
    .where(and(eq(instanceUserRoles.userId, userId), eq(instanceUserRoles.role, "instance_admin")));
  return Boolean(admin);
}
