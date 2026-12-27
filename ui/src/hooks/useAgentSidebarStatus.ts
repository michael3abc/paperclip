import { useEffect, useMemo } from "react";
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { agentsApi } from "@/api/agents";
import { agentChatsApi } from "@/api/agentChats";
import { api } from "@/api/client";
import { chatModelOf } from "@/components/task-chat/chat-model";
import { isBridgeMainAgent } from "@/components/task-chat/main-agent-model";
import { nativeGoalActivity, nativeGoalKey, type GoalSnapshot } from "@/lib/native-goal-activity";
import { queryKeys } from "@/lib/queryKeys";
import { attentionApi } from "@/api/attention";
import type { LiveRunForIssue } from "@/api/heartbeats";
import { useToastActions } from "@/context/ToastContext";
import { deriveAgentSidebarStatus } from "@/lib/agent-sidebar-status";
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

// Share navigation's lists. Opening a chat is optional: a Goal can continue in another slot.
function useWorkingGoals(companyId: string | null | undefined, userId: string | null | undefined,
  ids: readonly string[] | undefined, liveRuns: readonly LiveRunForIssue[] | undefined) {
  const agents = useQuery({ queryKey: queryKeys.agents.list(companyId!), enabled: false,
    queryFn: () => agentsApi.list(companyId!) });
  const chats = useQuery({ queryKey: queryKeys.agentChats.list(companyId ?? null, userId), enabled: false,
    queryFn: () => agentChatsApi.list(companyId!) });
  const targets = useMemo(() => {
    if (!companyId || !userId || !ids?.length || !agents.data || !chats.data) return [];
    const listed = new Map(agents.data.filter(a => a.companyId === companyId && ids.includes(a.id)
      && a.status !== "terminated" && isBridgeMainAgent(a)).map(a => [a.id, a]));
    return chats.data.flatMap(chat => {
      const agent = chat.conversationAgentId && listed.get(chat.conversationAgentId);
      if (!agent || chat.companyId !== companyId || chat.conversationUserId !== userId ||
        chat.conversationSessionGeneration == null || chat.status === "done" || chat.status === "cancelled") return [];
      const model = chatModelOf(chat)?.selection?.model ?? agent.adapterConfig?.model;
      return typeof model === "string" && model.split("/")[1] === "codex" ? [{ agentId: agent.id, chat, model }] : [];
    });
  }, [companyId, userId, ids, agents.data, chats.data]);

  // At most two background reads at once, even on a cold load with many slots.
  const lanes = useMemo(() => [Promise.resolve(), Promise.resolve()], []);
  return useQueries({
    queries: targets.map(({ chat, model }, index) => queryOptions({
      queryKey: nativeGoalKey(chat, model),
      queryFn: ({ signal }) => {
        const lane = index % lanes.length;
        const read = lanes[lane]!.then(async () => {
          signal.throwIfAborted();
          const snapshot = await api.get<GoalSnapshot>(`/issues/${chat.id}/chat-commands`,
            { signal, fresh: true, timeoutMs: 12_000, cache: "no-store" });
          return nativeGoalActivity(snapshot, model);
        });
        lanes[lane] = read.then(() => {}, () => {});
        return read;
      },
      retry: false,
      staleTime: query => query.state.data === "inactive" ? 300_000 : 35_000,
      // The open composer publishes every 15s, resetting this timer. Only
      // continue observing a known active Goal when its chat is off screen.
      refetchInterval: query => query.state.data === "working" || query.state.data === "idle" ? 20_000 : false,
    })),
    combine: results => results.flatMap((q, i) =>
      q.isSuccess && !q.isStale && q.data === "working" &&
        !liveRuns?.some(run => run.issueId === targets[i]!.chat.id && run.status === "running")
        ? [targets[i]!.agentId] : []),
  });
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

  const workingGoals = useWorkingGoals(companyId, userId, selfRunAgentIds, liveRuns);
  return useMemo(() => {
    const statuses = deriveAgentSidebarStatus({ liveRuns, attentionItems: attention.data?.items,
      selfRunAgentIds: userId ? selfRunAgentIds : [] });
    for (const id of workingGoals) if (!statuses.has(id)) statuses.set(id, "working");
    return statuses;
  }, [userId, attention.data, attention.dataUpdatedAt, liveRuns, selfRunAgentIds, workingGoals]);
}
