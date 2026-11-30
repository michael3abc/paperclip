import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { attentionApi } from "@/api/attention";
import type { LiveRunForIssue } from "@/api/heartbeats";
import { useToastActions } from "@/context/ToastContext";
import { deriveAgentSidebarStatus, type AgentSidebarStatus } from "@/lib/agent-sidebar-status";
import { coordinatorAttentionQueryKey } from "@/lib/coordinator-attention";

function useStatusReadError(companyId: string | null | undefined, source: string, title: string,
  query: { isError: boolean; error: unknown; errorUpdatedAt: number }) {
  const { pushToast } = useToastActions();
  const { isError, error, errorUpdatedAt } = query;
  useEffect(() => {
    if (!isError) return;
    pushToast({
      dedupeKey: `sidebar-agent-status-${source}:${companyId}`,
      title,
      body: error instanceof Error ? error.message : "Agent working and pending status is hidden until they load.",
      tone: "error",
    });
  }, [companyId, source, title, isError, error, errorUpdatedAt, pushToast]);
}

/**
 * Presentation only; callers retain live-run ownership and shared polling.
 * Listed agents show their own working runs and pending Owner requests.
 */
export function useAgentSidebarStatus(
  companyId: string | null | undefined,
  userId: string | null | undefined,
  liveRuns: readonly LiveRunForIssue[] | undefined,
  options: { selfRunAgentIds?: readonly string[] } = {},
) {
  const selfRunAgentIds = options.selfRunAgentIds;
  const hasSelfRunAgents = (selfRunAgentIds?.length ?? 0) > 0;
  // Full-feed navigation exception for listed Agent Chat decisions. Share the page's
  // complete snapshot and invalidation prefix; the count-only key stays separate.
  const attention = useQuery({
    queryKey: coordinatorAttentionQueryKey(companyId!, userId, "mine"),
    queryFn: () => attentionApi.list(companyId!, { all: true, view: "mine" }),
    enabled: !!companyId && !!userId && hasSelfRunAgents,
    // Reuse the page's fresh snapshot when this observer becomes enabled.
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  useStatusReadError(companyId, "attention", "Could not load agent input requests", attention);

  return useMemo(() => deriveAgentSidebarStatus({ liveRuns, attentionItems: attention.data?.items,
    selfRunAgentIds: userId ? selfRunAgentIds : [] }), [userId, attention.data, attention.dataUpdatedAt, liveRuns, selfRunAgentIds]);
}
