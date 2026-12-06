import { and, eq, inArray } from "drizzle-orm";
import { approvals, decisions, heartbeatRuns, issueApprovals, issueComments, issues,
  issueThreadInteractions, pushMutes, type Db } from "@paperclipai/db";
import type { PushMuteSettings } from "@paperclipai/shared";
import type { PushSource } from "./web-push-events.js";

/** Event author plus its task's conversation owner, assignee and creator.
 * Persist the union on the receipt so reassignment cannot erase provenance. */
export async function resolvePushAgentIds(db: Db, source: PushSource): Promise<string[]> {
  const agentIds = new Set(source.agentIds ?? []);
  const issueIds = new Set<string>(source.issueId ? [source.issueId] : []);
  const addAgent = (id: string | null | undefined) => { if (id) agentIds.add(id); };
  const addIssue = (id: string | null | undefined) => { if (id) issueIds.add(id); };
  if (source.sourceKind === "comment") {
    const row = await db.query.issueComments.findFirst({ where: and(eq(issueComments.id, source.sourceId), eq(issueComments.companyId, source.companyId)),
      columns: { authorAgentId: true, issueId: true } });
    addAgent(row?.authorAgentId); addIssue(row?.issueId);
  } else if (source.sourceKind === "interaction") {
    const row = await db.query.issueThreadInteractions.findFirst({ where: and(eq(issueThreadInteractions.id, source.sourceId), eq(issueThreadInteractions.companyId, source.companyId)),
      columns: { createdByAgentId: true, issueId: true } });
    addAgent(row?.createdByAgentId); addIssue(row?.issueId);
  } else if (source.sourceKind === "decision") {
    const row = await db.query.decisions.findFirst({ where: and(eq(decisions.id, source.sourceId), eq(decisions.companyId, source.companyId)),
      columns: { originAgentId: true, originIssueId: true } });
    addAgent(row?.originAgentId); addIssue(row?.originIssueId);
  } else if (source.sourceKind === "approval") {
    const row = await db.query.approvals.findFirst({ where: and(eq(approvals.id, source.sourceId), eq(approvals.companyId, source.companyId)),
      columns: { requestedByAgentId: true } });
    addAgent(row?.requestedByAgentId);
    const links = await db.select({ issueId: issueApprovals.issueId }).from(issueApprovals)
      .where(and(eq(issueApprovals.approvalId, source.sourceId), eq(issueApprovals.companyId, source.companyId)));
    for (const link of links) addIssue(link.issueId);
  } else if (source.sourceKind === "run") {
    const row = await db.query.heartbeatRuns.findFirst({ where: and(eq(heartbeatRuns.id, source.sourceId), eq(heartbeatRuns.companyId, source.companyId)),
      columns: { agentId: true, issueId: true, nativeIssueId: true } });
    addAgent(row?.agentId); addIssue(row?.issueId); addIssue(row?.nativeIssueId);
  } else if (source.sourceKind === "issue") addIssue(source.sourceId);
  if (issueIds.size) {
    const tasks = await db.select({ conversationAgentId: issues.conversationAgentId,
      assigneeAgentId: issues.assigneeAgentId, createdByAgentId: issues.createdByAgentId }).from(issues)
      .where(and(eq(issues.companyId, source.companyId), inArray(issues.id, [...issueIds])));
    for (const task of tasks) {
      addAgent(task.conversationAgentId); addAgent(task.assigneeAgentId); addAgent(task.createdByAgentId);
    }
  }
  return [...agentIds];
}

export function pushMuteMatches(mutes: { agentId: string | null }[], agentIds: string[]) {
  return mutes.some(mute => mute.agentId === null || agentIds.includes(mute.agentId));
}

export async function readPushMutes(db: Db, companyId: string, userId: string): Promise<PushMuteSettings> {
  const rows = await db.select({ agentId: pushMutes.agentId }).from(pushMutes)
    .where(and(eq(pushMutes.companyId, companyId), eq(pushMutes.userId, userId)));
  return { userId, companyId, companyMuted: rows.some(r => r.agentId === null),
    agentIds: rows.flatMap(r => r.agentId ? [r.agentId] : []).sort() };
}

export async function isPushSourceMuted(db: Db, source: PushSource, userId: string) {
  const mutes = await db.select({ agentId: pushMutes.agentId }).from(pushMutes)
    .where(and(eq(pushMutes.companyId, source.companyId), eq(pushMutes.userId, userId)));
  if (!mutes.length) return false;
  if (pushMuteMatches(mutes, source.agentIds ?? [])) return true;
  return pushMuteMatches(mutes, await resolvePushAgentIds(db, source));
}
