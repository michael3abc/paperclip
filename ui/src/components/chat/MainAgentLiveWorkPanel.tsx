import { RunCancelButton } from "../RunCancelButton";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bot, CheckCircle2, CircleDashed, CircleX, Loader2, Wrench } from "lucide-react";
import type { HeartbeatRun } from "@paperclipai/shared";
import { agentsApi } from "@/api/agents";
import { heartbeatsApi } from "@/api/heartbeats";
import { issuesApi } from "@/api/issues";
import { StatusBadge } from "@/components/StatusBadge";
import { useLiveRunTranscripts, type RunTranscriptSource } from "@/components/transcript/useLiveRunTranscripts";
import { deriveMainAgentWork, runtimeIdentityLabel, type MainAgentSubagent, type MainAgentWorkStatus } from "@/lib/main-agent-work";
import { useVisibilityRefetchInterval } from "@/lib/polling";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";
import { cn, formatDurationMs, formatTokens, relativeTime } from "@/lib/utils";

/**
 * Live view of what a chat agent is doing: the top card is the agent's current
 * (or most recent) run — its task, checklist step, last tool and elapsed time —
 * and the cards below are the native subagents that run opened. It reads the
 * same run transcript as the chat, so any adapter that emits `plan` and
 * `delegation` provider activities is supported.
 */

const RECENT_RUN_LIMIT = 5;
const MAIN_AGENT_LOG_READ_LIMIT_BYTES = 2_000_000;
const ACTIVE_STATUSES = new Set(["queued", "running"]);

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.toISOString();
}

export function pickMainAgentRun(runs: readonly HeartbeatRun[]): HeartbeatRun | null {
  const byNewest = [...runs].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  return byNewest.find((run) => ACTIVE_STATUSES.has(run.status)) ?? byNewest[0] ?? null;
}

function useElapsed(startedAt: string | null, running: boolean, finishedAt: string | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  if (!startedAt) return null;
  const end = running ? now : finishedAt ? new Date(finishedAt).getTime() : null;
  return end === null ? null : formatDurationMs(end - new Date(startedAt).getTime());
}

function SubagentStatusIcon({ status }: { status: MainAgentWorkStatus }) {
  if (status === "running") return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400" aria-label="Running" />;
  if (status === "completed") return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="Completed" />;
  if (status === "failed") return <CircleX className="h-3.5 w-3.5 shrink-0 text-destructive" aria-label="Failed" />;
  return <CircleDashed className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Interrupted" />;
}

function SubagentCard({ subagent }: { subagent: MainAgentSubagent }) {
  const meta = [
    subagent.runtime ? null : subagent.subagentType,
    subagent.toolUses ? `${subagent.toolUses} tools` : null,
    subagent.totalTokens ? `${formatTokens(subagent.totalTokens)} tokens` : null,
  ].filter(Boolean).join(" · ");
  return (
    <li data-testid="main-agent-subagent" className="rounded-lg border border-border bg-card p-3">
      <div className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5"><SubagentStatusIcon status={subagent.status} /></span>
        <span className="min-w-0 flex-1"><span className="block text-xs font-medium text-muted-foreground">Subagent</span><span className="line-clamp-2 text-sm font-medium">{subagent.title}</span></span>
      </div>
      {meta && <div className="mt-1 pl-5.5 text-xs text-muted-foreground">{meta}</div>}
      {subagent.runtime && <div data-testid="subagent-runtime" className="mt-1 break-words pl-5.5 text-xs text-muted-foreground"
        title={subagent.runtime.metadataError ?? subagent.runtime.model ?? undefined}>{runtimeIdentityLabel(subagent.runtime)}</div>}
      {subagent.runtime?.metadataError && <p role="status" className="mt-1 pl-5.5 text-xs text-muted-foreground">{subagent.runtime.metadataError}</p>}
      {subagent.status === "running" && subagent.activity && (
        <p data-testid="main-agent-subagent-activity" className="mt-1 line-clamp-2 pl-5.5 text-xs text-foreground/80">{subagent.activity}</p>
      )}
      {subagent.status === "running" && subagent.lastToolName && (
        <div className="mt-1 flex items-center gap-1 pl-5.5 text-xs text-muted-foreground">
          <Wrench className="h-3 w-3" /> <span className="font-mono">{subagent.lastToolName}</span>
        </div>
      )}
      {subagent.summary && (
        <details className="mt-1 pl-5.5 text-xs">
          <summary className="cursor-pointer text-muted-foreground">Result</summary>
          <p className="mt-1 whitespace-pre-wrap break-words text-foreground/90">{subagent.summary}</p>
        </details>
      )}
    </li>
  );
}

export function MainAgentLiveWorkPanel({ companyId, agentId, renderSlots }: {
  companyId: string;
  agentId: string;
  /** One query/transcript owner places current and historical cards in separate sections. */
  renderSlots?: (slots: { working: ReactNode; finished: ReactNode }) => ReactNode;
}) {
  const refetchInterval = useVisibilityRefetchInterval({ visibleMs: 3000 });
  const agentQuery = useQuery({
    queryKey: queryKeys.agents.detail(agentId),
    queryFn: () => agentsApi.get(agentId, companyId),
  });
  const runsQuery = useQuery({
    queryKey: [...queryKeys.heartbeats(companyId, agentId), "main-agent-live-work"],
    queryFn: () => heartbeatsApi.list(companyId, agentId, RECENT_RUN_LIMIT),
    refetchInterval,
  });
  const run = useMemo(() => pickMainAgentRun(runsQuery.data ?? []), [runsQuery.data]);
  const adapterType = agentQuery.data?.adapterType ?? null;
  const sources = useMemo<RunTranscriptSource[]>(() => (run && adapterType ? [{
    id: run.id,
    status: run.status,
    adapterType,
    createdAt: toIso(run.createdAt) ?? undefined,
    logBytes: run.logBytes,
    lastOutputBytes: run.lastOutputBytes,
    logRef: run.logRef,
  }] : []), [adapterType, run]);
  // Read the run from its start (up to 2 MB) so the checklist and subagent names come from their creating events.
  const { transcriptByRun } = useLiveRunTranscripts({ runs: sources, companyId, logReadLimitBytes: MAIN_AGENT_LOG_READ_LIMIT_BYTES });
  const transcript = run ? transcriptByRun.get(run.id) ?? [] : [];
  const work = useMemo(() => deriveMainAgentWork(transcript), [transcript]);
  const issueQuery = useQuery({
    queryKey: queryKeys.issues.detail(run?.issueId ?? ""),
    queryFn: () => issuesApi.get(run!.issueId!),
    enabled: !!run?.issueId,
    staleTime: 30_000,
  });

  const active = !!run && ACTIVE_STATUSES.has(run.status);
  const elapsed = useElapsed(toIso(run?.startedAt), run?.status === "running", toIso(run?.finishedAt));
  const place = (working: ReactNode, finished: ReactNode = null) => renderSlots ? renderSlots({ working, finished }) : working ?? finished;
  if (runsQuery.isPending) return place(<p role="status" className="text-sm text-muted-foreground">Loading agent activity…</p>);
  if (runsQuery.isError && !run) return place(<p role="alert" className="text-sm text-destructive">Could not load agent activity.</p>);
  if (!run) return place(null);

  const issue = issueQuery.data;
  const doing = active
    ? work.currentStep ?? run.currentStatusMessage ?? (work.lastToolName ? `Using ${work.lastToolName}` : "Working…")
    : work.lastAssistantText ?? run.error ?? null;
  const lastTool = active ? run.currentToolName ?? work.lastToolName : null;
  const doneSteps = work.steps.filter((step) => step.status === "completed").length;
  const runningSubagents = work.subagents.filter((subagent) => subagent.status === "running").length;

  const panel = (
    <section aria-label="Agent live work" className="space-y-3">
      <div
        data-testid="main-agent-current"
        className={cn("rounded-xl border p-3", active ? "border-blue-500/30 bg-blue-500/[0.04]" : "border-border bg-card")}
      >
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Bot className="h-3.5 w-3.5" />
          <span className="font-medium uppercase tracking-(--tracking-caps)">{active ? "Now" : "Last run"}</span>
          <span>Main agent</span>
          <StatusBadge status={run.status} />
          {(active || run.status === "scheduled_retry" || (Boolean(run.stopSettlement) || ["cancelled", "timed_out"].includes(run.status))) &&
            <RunCancelButton key={run.id} runId={run.id} issueId={run.issueId} companyId={companyId}
              agentId={agentId} finishCancellation={(Boolean(run.stopSettlement) || ["cancelled", "timed_out"].includes(run.status))} resultJson={run.resultJson} settlement={run.stopSettlement} />}
          {elapsed && <span>{elapsed}</span>}
          {!active && run.finishedAt && <span>· {relativeTime(run.finishedAt)}</span>}
        </div>
        {issue && (
          <Link
            to={`/issues/${issue.identifier ?? issue.id}`}
            disableIssueQuicklook
            className="mt-2 block text-sm font-medium hover:underline"
          >
            <span className="font-mono text-xs text-muted-foreground">{issue.identifier ?? issue.id.slice(0, 8)}</span>{" "}
            {issue.title}
          </Link>
        )}
        {doing && <p className={cn("mt-1 text-sm", active ? "text-foreground" : "line-clamp-4 text-muted-foreground")}>{doing}</p>}
        {work.runtime && <p data-testid="main-agent-runtime" className="mt-1 break-words text-xs text-muted-foreground"
          title={work.runtime.model ?? undefined}>{runtimeIdentityLabel(work.runtime)}</p>}
        {work.runtime?.routeDescription && <p data-testid="main-agent-route" className="mt-0.5 break-words text-xs text-muted-foreground">
          {work.runtime.routeDescription}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {work.steps.length > 0 && <span>{doneSteps}/{work.steps.length} steps</span>}
          {lastTool && <span className="inline-flex items-center gap-1"><Wrench className="h-3 w-3" /><span className="font-mono">{lastTool}</span></span>}
          {work.context && (
            <span data-testid="main-agent-context" title={`${work.context.used.toLocaleString()} / ${work.context.window.toLocaleString()} tokens`}>
              Context {formatTokens(work.context.used)} / {formatTokens(work.context.window)} ({work.context.percent}%)
            </span>
          )}
          {work.subagents.length > 0 && <span>{runningSubagents > 0 ? `${runningSubagents} subagents running` : `${work.subagents.length} subagents`}</span>}
          <Link to={`/agents/${agentId}/runs/${run.id}`} className="font-mono hover:underline">{run.id.slice(0, 8)}</Link>
        </div>
      </div>
      {work.subagents.length > 0 && (
        <ul aria-label="Subagents" className="space-y-2 pl-3">
          {work.subagents.map((subagent) => <SubagentCard key={subagent.id} subagent={subagent} />)}
        </ul>
      )}
    </section>
  );
  return place(active ? panel : null, active ? null : panel);
}
