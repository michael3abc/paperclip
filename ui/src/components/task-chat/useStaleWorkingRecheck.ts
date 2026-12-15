import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getPageVisibility, usePageVisibility } from "@/lib/page-visibility";
import { queryKeys } from "@/lib/queryKeys";

const RECHECK_INTERVAL_MS = 5_000;
const MAX_RECHECKS = 6;

/** Reconcile a Working placeholder after a missed or racing completion event. */
export function useStaleWorkingRecheck(issueId: string | null | undefined, enabled: boolean, refreshLinkedRuns = false) {
  const client = useQueryClient();
  const { visible } = usePageVisibility();
  const attempts = useRef(0);

  useEffect(() => { attempts.current = 0; }, [issueId, enabled]);

  useEffect(() => {
    if (!issueId || !enabled || !visible) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      if (!cancelled && attempts.current < MAX_RECHECKS) {
        timer = setTimeout(() => { void recheck(); }, RECHECK_INTERVAL_MS);
      }
    };
    const recheck = async () => {
      if (cancelled || !getPageVisibility().visible) return;
      attempts.current += 1;
      const refs = new Set([issueId]);
      for (const [key, detail] of client.getQueriesData<{ id: string }>({ queryKey: ["issues", "detail"] })) {
        if (detail?.id === issueId && typeof key[2] === "string") refs.add(key[2]);
      }
      // Use the owning queries so errors remain visible and aliases retain
      // their normal canonical detail read. Do not overlap network reads.
      await Promise.all([...refs].flatMap((ref) => [
        queryKeys.issues.detail(ref),
        queryKeys.issues.liveRuns(ref),
        queryKeys.issues.activeRun(ref),
        ...(refreshLinkedRuns ? [queryKeys.issues.runs(ref)] : []),
      ]).map((queryKey) => client.invalidateQueries({ queryKey }, { cancelRefetch: false })));
      schedule();
    };
    schedule();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client, issueId, enabled, visible, refreshLinkedRuns]);
}
