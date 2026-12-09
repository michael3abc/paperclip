import type { ReactNode } from "react";
import type { IssueProgressResponse } from "@paperclipai/shared";
import { useIssueProgress } from "@/hooks/useIssueProgress";
import { SectionTitle } from "@/components/task-side-panel/SectionTitle";
import { minutesSince, progressErrors, progressEta, progressFinished, progressNumber, progressSourceComplete, useProgressClock } from "./progress-display";

export function TaskProgressTracks({ tracks, now }: { tracks: IssueProgressResponse["tracks"]; now: number }) {
  return <div className="space-y-3">
    {tracks.map(track => {
      const live = track.live;
      const sourceComplete = progressSourceComplete(live);
      const minutes = minutesSince(live.sourceUpdatedAt, now);
      const stale = live.state === "running" && minutes !== null && now - Date.parse(live.sourceUpdatedAt!) > track.staleMinutes * 60000;
      const eta = progressEta(live.etaAt, now);
      return <section key={track.id} aria-label={track.label} className="space-y-2 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 break-words text-sm font-medium">{track.label}</span>
          <span className="text-xs text-muted-foreground">{live.state}</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={track.label}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={live.percent ?? undefined}
          aria-valuetext={live.percent === null ? "Progress unknown" : undefined}>
          <span className="block h-full rounded-full bg-(--status-task-done)" style={{ width: `${live.percent ?? 0}%` }} />
        </div>
        <div className="flex flex-wrap justify-between gap-2 text-xs tabular-nums">
          <span>{progressNumber(live.current)}/{progressNumber(live.total)} {track.unit}{live.percent !== null ? ` · ${Math.round(live.percent)}%` : ""}</span>
          {eta && <span title={`ETA source: ${live.etaSource}`}>ETA {eta}</span>}
        </div>
        {live.next && <p className="break-words text-sm"><span className="text-muted-foreground">Next: </span>{live.next}</p>}
        {live.note && <p className="break-words text-xs text-muted-foreground">{live.note}</p>}
        <p className="break-words text-xs text-muted-foreground">
          {track.watch?.host ?? "Agent"} · {minutes === null ? "Update time unknown" : `Updated ${minutes}m ago`}
        </p>
        {sourceComplete ? <p role="status" className="text-xs text-muted-foreground">Source finished ({progressNumber(live.current)}/{progressNumber(live.total)}) · waiting for the agent to confirm</p>
          : stale && <p role="status" className="text-xs text-(--status-task-todo)">No updates for {minutes} minutes</p>}
        {live.error && <p role="alert" className="text-xs text-destructive">{progressErrors[live.error.code]}</p>}
      </section>;
    })}
  </div>;
}

/** Whether the issue has a progress track still running; `pending` until the first read settles. */
export function useActiveIssueProgress(issueRef: string): { pending: boolean; active: boolean } {
  const query = useIssueProgress(issueRef);
  return { pending: query.isPending, active: Boolean(query.data?.tracks.some(track => !progressFinished(track.live))) };
}

/** The same card is used in the Progress tab and at the top of the conversation Tasks tab. */
export function TaskProgressPanel({ issueRef, hideEmpty = false, emptyContent = null }: { issueRef: string; hideEmpty?: boolean; emptyContent?: ReactNode }) {
  const query = useIssueProgress(issueRef);
  const tracks = query.data?.tracks.filter(track => !progressFinished(track.live)) ?? [];
  const now = useProgressClock(tracks.length > 0);
  if (query.isPending) return hideEmpty ? null : <p className="text-sm text-muted-foreground">Loading progress…</p>;
  if (query.isError && !query.data) return <p role="alert" className="text-sm text-destructive">Could not load progress. {query.error.message}</p>;
  const data = query.data;
  if (!data || (!tracks.length && hideEmpty && !data.invalidLines)) return emptyContent;
  const finished = data.tracks.length - tracks.length;
  return <div className="space-y-3" data-testid="progress-panel">
    <SectionTitle>{data.title ?? "Progress"}</SectionTitle>
    {query.isError && <p role="alert" className="text-xs text-destructive">Could not refresh progress.</p>}
    {data.invalidLines > 0 && <p role="status" className="text-xs text-muted-foreground">Skipped {data.invalidLines} invalid progress records.</p>}
    {!data.tracks.length && <p className="text-sm text-muted-foreground">No progress tracks declared.</p>}
    {finished > 0 && !hideEmpty && <p className="text-xs text-muted-foreground">{finished} finished {finished === 1 ? "track" : "tracks"} hidden.</p>}
    <TaskProgressTracks tracks={tracks} now={now} />
  </div>;
}
