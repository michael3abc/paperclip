import type { ExecutionProjection } from "@paperclipai/shared";
import type { RunOutputSilenceSummary } from "../modules/active-run-watchdog/index.js";
import { and, desc, eq, inArray } from "drizzle-orm";
import { agents as agentsTable, heartbeatRuns, type Db } from "@paperclipai/db";
import { agentAvatarUrl, resolveAgentAppearance } from "@paperclipai/shared";
import { executionProjectionsForRuns } from "./execution-projection.js";
import {
  buildPreloadedExecutionProjectionRun,
  executionProjectionExtraScalarColumns,
  singlePassLiveRunContextSnapshotSql,
  singlePassLiveRunResultJsonSql,
  stripLiveRunProjectionInternals,
} from "./live-run-projection-columns.js";
import type { IssueLiveRunsReadTiming } from "./live-runs-timing.js";
import type { heartbeatService } from "./heartbeat.js";

type HeartbeatReads = Pick<
  ReturnType<typeof heartbeatService>,
  "decorateActiveRunStatus" | "buildRunOutputSilence" | "getRunIssueSummary" | "getActiveRunIssueSummaryForAgent"
> & Partial<Pick<ReturnType<typeof heartbeatService>, "buildRunOutputSilences">>;

export interface IssueRunPresenceAgentIdentity {
  id: string;
  name: string;
  appearance: ReturnType<typeof resolveAgentAppearance>;
  avatarUrl: string;
  adapterType: string;
}

export interface IssueRunPresenceIssue {
  id: string;
  companyId: string;
  status: string;
  assigneeAgentId: string | null;
  executionRunId?: string | null;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isActiveRunStatus(status: string): boolean {
  return status === "queued" || status === "running";
}

function shouldFallbackToAssigneeActiveRun(issue: IssueRunPresenceIssue): boolean {
  return Boolean(issue.assigneeAgentId && issue.status === "in_progress");
}

/**
 * The run presence a task shows in its chat: queued/running runs and the active
 * run. Callers own resolving the task and authorizing the read; these builders
 * only read. Used by `/issues/:id/live-runs`, `/issues/:id/active-run` and the
 * task chat bootstrap so every path serves the same payload.
 */
export function issueRunPresenceService(
  db: Db,
  deps: {
    heartbeat: HeartbeatReads;
    getAgentIdentityById: (id: string) => Promise<IssueRunPresenceAgentIdentity | null>;
  },
) {
  const { heartbeat, getAgentIdentityById } = deps;

  async function prepareLiveRuns(issue: IssueRunPresenceIssue, timing?: IssueLiveRunsReadTiming) {
    const time = <T>(phase: Parameters<IssueLiveRunsReadTiming["time"]>[0], work: () => Promise<T>) =>
      timing ? timing.time(phase, work) : work();

    const rawRows = await time("query", () => db
      .select({
        id: heartbeatRuns.id,
        runtimeMode: heartbeatRuns.runtimeMode,
        wakeupRequestId: heartbeatRuns.wakeupRequestId,
        status: heartbeatRuns.status,
        invocationSource: heartbeatRuns.invocationSource,
        triggerDetail: heartbeatRuns.triggerDetail,
        startedAt: heartbeatRuns.startedAt,
        finishedAt: heartbeatRuns.finishedAt,
        createdAt: heartbeatRuns.createdAt,
        agentId: heartbeatRuns.agentId,
        agentName: agentsTable.name,
        agentAppearance: agentsTable.appearance,
        adapterType: agentsTable.adapterType,
        logBytes: heartbeatRuns.logBytes,
        livenessState: heartbeatRuns.livenessState,
        livenessReason: heartbeatRuns.livenessReason,
        continuationAttempt: heartbeatRuns.continuationAttempt,
        lastUsefulActionAt: heartbeatRuns.lastUsefulActionAt,
        nextAction: heartbeatRuns.nextAction,
        lastOutputAt: heartbeatRuns.lastOutputAt,
        lastOutputSeq: heartbeatRuns.lastOutputSeq,
        lastOutputStream: heartbeatRuns.lastOutputStream,
        lastOutputBytes: heartbeatRuns.lastOutputBytes,
        processStartedAt: heartbeatRuns.processStartedAt,
        ...executionProjectionExtraScalarColumns,
        _ctx: singlePassLiveRunContextSnapshotSql({ includeQueuedCommentSourceWakeIds: true }).as("_ctx"),
        _result: singlePassLiveRunResultJsonSql().as("_result"),
      })
      .from(heartbeatRuns)
      .innerJoin(agentsTable, eq(heartbeatRuns.agentId, agentsTable.id))
      .where(
        and(
          eq(heartbeatRuns.companyId, issue.companyId),
          inArray(heartbeatRuns.status, ["queued", "running"]),
          eq(heartbeatRuns.issueId, issue.id),
        ),
      )
      .orderBy(desc(heartbeatRuns.createdAt)));


    const rows = rawRows.map((row) => {
      const publicFields = stripLiveRunProjectionInternals(row);
      const ctx = row._ctx ?? {};
      return {
        ...publicFields,
        queuedCommentSourceWakeIds: (ctx.queuedCommentSourceWakeIds as string[] | null | undefined) ?? null,
        contextCommentId: typeof ctx.commentId === "string" ? ctx.commentId : null,
        contextWakeCommentId: typeof ctx.wakeCommentId === "string" ? ctx.wakeCommentId : null,
      };
    });
    const preloadedRuns = rawRows.map(buildPreloadedExecutionProjectionRun);
    const silenceInputs = rows.map((run) => ({ ...run, companyId: issue.companyId }));
    return {
      runIds: rows.map(run => run.id), preloadedRuns, silenceInputs,
      build: (projections: ReadonlyMap<string, ExecutionProjection>, silences: ReadonlyMap<string, RunOutputSilenceSummary>) => rows.map((run) => ({
        ...heartbeat.decorateActiveRunStatus(run, { companyId: issue.companyId, issueId: issue.id }),
        agentAppearance: resolveAgentAppearance(run.agentAppearance, run.agentId),
        avatarUrl: agentAvatarUrl(resolveAgentAppearance(run.agentAppearance, run.agentId), 512),
        execution: projections.get(run.id) ?? null,
        outputSilence: silences.get(run.id)!,
      })),
    };
  }

  async function prepareActiveRun(issue: IssueRunPresenceIssue) {
    let run = issue.executionRunId ? await heartbeat.getRunIssueSummary(issue.executionRunId) : null;
    if (run && (!isActiveRunStatus(run.status) || run.issueId !== issue.id)) {
      run = null;
    }

    if (!run && shouldFallbackToAssigneeActiveRun(issue) && issue.assigneeAgentId) {
      const candidateRun = await heartbeat.getActiveRunIssueSummaryForAgent(issue.assigneeAgentId);
      const candidateIssueId = asNonEmptyString(candidateRun?.issueId);
      if (candidateRun && candidateIssueId === issue.id) {
        run = candidateRun;
      }
    }
    if (!run) return null;

    const agent = await getAgentIdentityById(run.agentId);
    if (!agent) return null;

    const decoratedRun = heartbeat.decorateActiveRunStatus(run, { companyId: issue.companyId, issueId: issue.id });
    const silenceInputs = [{ ...run, companyId: issue.companyId }];
    return {
      runIds: [run.id], silenceInputs,
      build: (projections: ReadonlyMap<string, ExecutionProjection>, silences: ReadonlyMap<string, RunOutputSilenceSummary>) => ({
        ...decoratedRun,
        execution: projections.get(decoratedRun.id) ?? null,
        agentId: agent.id,
        agentName: agent.name,
        agentAppearance: agent.appearance,
        avatarUrl: agent.avatarUrl,
        adapterType: agent.adapterType,
        outputSilence: silences.get(decoratedRun.id)!,
      }),
    };
  }

  async function liveRuns(issue: IssueRunPresenceIssue, timing?: IssueLiveRunsReadTiming) {
    const prepared = await prepareLiveRuns(issue, timing);
    const time = <T>(phase: Parameters<IssueLiveRunsReadTiming["time"]>[0], work: () => Promise<T>) =>
      timing ? timing.time(phase, work) : work();
    const [projections, silences] = await Promise.all([
      time("projections", () => executionProjectionsForRuns(db, issue.companyId, prepared.runIds, new Date(), { preloadedRuns: prepared.preloadedRuns })),
      time("output_silence", () => heartbeat.buildRunOutputSilences
        ? heartbeat.buildRunOutputSilences(prepared.silenceInputs)
        : Promise.all(prepared.silenceInputs.map(run => heartbeat.buildRunOutputSilence(run)))),
    ]);
    return prepared.build(projections, new Map(prepared.runIds.map((id, i) => [id, silences[i]!])));
  }

  async function activeRun(issue: IssueRunPresenceIssue) {
    const prepared = await prepareActiveRun(issue);
    if (!prepared) return null;
    const [projections, outputSilence] = await Promise.all([
      executionProjectionsForRuns(db, issue.companyId, prepared.runIds),
      heartbeat.buildRunOutputSilence(prepared.silenceInputs[0]!),
    ]);
    return prepared.build(projections, new Map([[prepared.runIds[0]!, outputSilence]]));
  }

  return { liveRuns, activeRun, prepareLiveRuns, prepareActiveRun };
}
