import { bindAccount } from "@/lib/account-scope";
import { createContext, useContext, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Agent, Issue } from "@paperclipai/shared";
import { agentChatsApi, type ChatModel, type ChatSelection } from "@/api/agentChats";
import { nativeGoalActivity, nativeGoalKey, type GoalSnapshot } from "@/lib/native-goal-activity";
import { queryKeys } from "@/lib/queryKeys";

export interface ChatModelControl {
  key: string;
  generation?: number;
  selection: ChatSelection | null;
  publishGoal?: (snapshot: GoalSnapshot | null, model: string) => void;
  save: (next: ChatSelection | null) => Promise<void>;
  barrier: { flush?: () => void; pending?: Promise<void> };
}

export const ChatModelContext = createContext<ChatModelControl | null>(null);

export function useChatAgent(agent?: Agent | null) {
  const model = useContext(ChatModelContext);
  return agent && model?.selection ? { ...agent, adapterConfig: { ...agent.adapterConfig, ...model.selection } } : agent;
}

export function chatModelOf(issue?: Issue | null) {
  return (issue?.assigneeAdapterOverrides as { chatModel?: ChatModel } | null)?.chatModel;
}

// A returning tab waits for an earlier mount's pending write. Query eviction releases the entry.
const barriers = new WeakMap<object, Pick<ChatModelControl, "key" | "barrier">>();

export function useChatModel(companyId: string | null, userId: string | null, agentId: string | undefined,
  slot: number, issue: Issue | null | undefined) {
  const client = useQueryClient();
  const key = JSON.stringify([companyId, userId, agentId, slot, issue?.id]);
  const { isCurrentScope } = bindAccount(client);
  const detail = queryKeys.agentChats.detail(companyId, userId, agentId, slot);
  const [, render] = useState(0);
  const session = useMemo(() => {
    const query = client.getQueryCache().find({ queryKey: detail, exact: true });
    const previous = query && barriers.get(query);
    const barrier: ChatModelControl["barrier"] = previous?.key === key ? previous.barrier : {};
    if (query) barriers.set(query, { key, barrier });
    return { barrier, draft: null as ChatSelection | null, creating: null as Promise<Issue> | null };
  }, [key, client]);
  const selection = issue ? chatModelOf(issue)?.selection ?? null : session.draft;
  // A queued save may advance only from this render or its own successful predecessor.
  let expectedRevision = chatModelOf(issue)?.revision ?? null;
  const control: ChatModelControl = {
    key, generation: issue?.conversationSessionGeneration, selection, barrier: session.barrier,
    publishGoal(snapshot, model) {
      if (!issue || !userId || !isCurrentScope() || issue.companyId !== companyId ||
        issue.conversationUserId !== userId || issue.conversationAgentId !== agentId || model.split("/")[1] !== "codex") return;
      const queryKey = nativeGoalKey(issue, model);
      // A slow background read must not turn a paused or cleared Goal blue again.
      void client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(queryKey, nativeGoalActivity(snapshot, model));
    },
    async save(next) {
      if (!companyId || !agentId || !isCurrentScope()) throw new Error("Missing Chat identity");
      if (!issue) {
        if (session.creating) throw new Error("Chat creation in progress. Choose again after it opens.");
        session.draft = next;
        render(n => n + 1);
        return;
      }
      const current = client.getQueryData<Issue | null>(detail);
      if (current?.id !== issue.id) throw new Error("This Chat is no longer open");
      try {
        const model = await agentChatsApi.saveModel(companyId, agentId, slot, {
          issueId: issue.id, revision: expectedRevision, selection: next,
        });
        expectedRevision = model.revision;
        if (!isCurrentScope()) return;
        const merge = (row: Issue) => row.id === issue.id && chatModelOf(row)?.revision === chatModelOf(current)?.revision
          ? { ...row, assigneeAdapterOverrides: { ...row.assigneeAdapterOverrides, chatModel: model } } : row;
        if (client.getQueryData<Issue>(detail)?.id === issue.id) {
          await client.cancelQueries({ queryKey: detail, exact: true });
          client.setQueryData<Issue>(detail, row => row && merge(row));
        }
        client.setQueryData<Issue[]>(queryKeys.agentChats.list(companyId, userId), rows => rows?.map(merge));
        client.setQueryData<Issue>(queryKeys.issues.detail(issue.id), row => row && merge(row));
      } catch (error) {
        if (isCurrentScope()) await client.invalidateQueries({ queryKey: detail, exact: true });
        throw error;
      }
    },
  };
  async function ensureIssue() {
    if (!agentId || !companyId) throw new Error("Agent not found");
    session.barrier.flush?.();
    while (session.barrier.pending) await session.barrier.pending;
    if (!isCurrentScope()) throw new Error("Chat account changed");
    if (issue) {
      // Navigation may evict an inactive slot while its send is waiting for a write.
      const cached = client.getQueryData<Issue | null>(detail);
      const active = cached === undefined ? await agentChatsApi.get(companyId, agentId, slot) : cached;
      if (!isCurrentScope() || active?.id !== issue.id) throw new Error("This Chat is no longer open");
      return active;
    }
    session.creating ??= session.draft ? agentChatsApi.ensure(companyId, agentId, slot, session.draft)
      : agentChatsApi.ensure(companyId, agentId, slot);
    try {
      const created = await session.creating;
      const active = client.getQueryData<Issue>(detail);
      if (!isCurrentScope() || (active && active.id !== created.id)) throw new Error("Chat changed during creation");
      client.setQueryData(queryKeys.issues.detail(created.id), created);
      client.setQueryData<Issue | null>(detail, row => row ?? created);
      void client.invalidateQueries({ queryKey: queryKeys.agentChats.list(companyId, userId) });
      return created;
    } catch (error) {
      session.creating = null;
      throw error;
    }
  }
  return { control, ensureIssue };
}
