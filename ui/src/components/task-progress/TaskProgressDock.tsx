import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useIssueProgress } from "@/hooks/useIssueProgress";
import { TaskProgressTracks } from "./TaskProgressPanel";
import { progressEta, progressFinished, progressSourceComplete, useProgressClock } from "./progress-display";

export function TaskProgressDock({ issueRef, onOpenProgress }: { issueRef: string; onOpenProgress?: () => void }) {
  const query = useIssueProgress(issueRef);
  const [expanded, setExpanded] = useState(false);
  const tracks = query.data?.tracks.filter(track => ["running", "queued", "paused"].includes(track.live.state) && !progressFinished(track.live)) ?? [];
  const now = useProgressClock(tracks.length > 0);
  if (!tracks.length) return query.isError ? <p role="alert" className="text-xs text-destructive">Could not load progress.</p> : null;
  const first = tracks.find(track => track.live.state === "running") ?? tracks[0]!;
  const sourceComplete = progressSourceComplete(first.live);
  const eta = progressEta(first.live.etaAt, now);
  const stale = first.live.state === "running" && first.live.sourceUpdatedAt !== null && now - Date.parse(first.live.sourceUpdatedAt) > first.staleMinutes * 60000;
  // The dock sits above the composer and opens upward: up expands, down collapses.
  const Icon = expanded ? ChevronDown : ChevronUp;
  return <div className="min-w-0 rounded-xl border bg-card px-3 py-2" data-testid="progress-dock">
    <div className="flex min-w-0 items-center gap-2">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs focus-visible:outline-ring"
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{tracks.length} active · {first.label} {first.live.percent !== null ? `${Math.round(first.live.percent)}%` : ""}{eta ? ` · ETA ${eta}` : ""}{first.live.error ? " · Source error" : ""}{sourceComplete ? " · Source finished, awaiting agent" : stale ? " · Stale" : ""}</span>
      </button>
      {onOpenProgress && <button type="button" className="shrink-0 text-xs text-muted-foreground underline underline-offset-2 focus-visible:outline-ring" onClick={onOpenProgress}>Progress</button>}
    </div>
    {query.isError && <p role="alert" className="mt-2 text-xs text-destructive">Could not refresh progress.</p>}
    {expanded && <div className="mt-3 max-h-48 overflow-y-auto"><TaskProgressTracks tracks={tracks} now={now} /></div>}
  </div>;
}
