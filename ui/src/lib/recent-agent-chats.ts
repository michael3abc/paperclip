import { useCallback, useSyncExternalStore } from "react";
import type { Agent, Issue } from "@paperclipai/shared";
const eventName = "paperclip:recent-agent-chats";
const key = (company: string, user?: string | null) =>
  `paperclip.recentAgentChats:${company}:${user ?? "__local_board__"}`;
const memory = new Map<string, string>();
const issueKey = (company: string, user: string | null | undefined, agentId: string) =>
  `paperclip.recentAgentChatIssue:${company}:${user ?? "__local_board__"}:${agentId}`;
const rememberedIssues = new Map<string, string>();
function read(storageKey: string): string {
  try {
    return (
      window.localStorage.getItem(storageKey) ?? memory.get(storageKey) ?? "[]"
    );
  } catch {
    return memory.get(storageKey) ?? "[]";
  }
}
export function parseRecentAgentChats(raw: string): string[] {
  try {
    const ids: unknown = JSON.parse(raw);
    return Array.isArray(ids)
      ? [
          ...new Set(ids.filter((id): id is string => typeof id === "string")),
        ].slice(0, 50)
      : [];
  } catch {
    return [];
  }
}
export function recordAgentChatVisit(
  company: string,
  user: string | null | undefined,
  agentId: string,
  issueId?: string | null,
  slot = 1,
) {
  const storageKey = key(company, user);
  const value = JSON.stringify(
    [
      agentId,
      ...parseRecentAgentChats(read(storageKey)).filter((id) => id !== agentId),
    ].slice(0, 50),
  );
  memory.set(storageKey, value);
  try {
    window.localStorage.setItem(storageKey, value);
  } catch {
    /* In-tab navigation still works without storage. */
  }
  if (issueId !== undefined) {
    const storageIssueKey = issueKey(company, user, agentId);
    try {
      if (issueId) window.localStorage.setItem(storageIssueKey, issueId);
      else window.localStorage.removeItem(storageIssueKey);
      // Storage is authoritative when available, including when another tab
      // removes this key. Only retain a fallback after a failed write.
      rememberedIssues.delete(storageIssueKey);
    } catch {
      if (issueId) rememberedIssues.set(storageIssueKey, issueId);
      else rememberedIssues.delete(storageIssueKey);
    }
  }
  const slotKey = `${issueKey(company, user, agentId)}:slot`;
  try { window.localStorage.setItem(slotKey, String(slot)); memory.delete(slotKey); } catch { memory.set(slotKey, String(slot)); }
  window.dispatchEvent(new Event(eventName));
}
export function recordedAgentChatIssueId(company: string, user: string | null | undefined, agentId: string): string | null {
  const storageIssueKey = issueKey(company, user, agentId);
  try {
    return window.localStorage.getItem(storageIssueKey) ?? rememberedIssues.get(storageIssueKey) ?? null;
  } catch {
    return rememberedIssues.get(storageIssueKey) ?? null;
  }
}
function subscribe(callback: () => void) {
  window.addEventListener(eventName, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(eventName, callback);
    window.removeEventListener("storage", callback);
  };
}
export function useRecentAgentChats(company: string, user?: string | null) {
  const getSnapshot = useCallback(
    () => read(key(company, user)),
    [company, user],
  );
  return parseRecentAgentChats(
    useSyncExternalStore(subscribe, getSnapshot, () => "[]"),
  );
}
export function orderChatAgents<T extends Pick<Agent, "id" | "name" | "createdAt">>(
  agents: T[],
  stars: string[],
  recent: string[],
) {
  const firstAgent = [...agents].sort((a, b) =>
    new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id.localeCompare(b.id),
  )[0];
  return [
    ...agents
      .filter((agent) => stars.includes(agent.id))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    ...(firstAgent && !stars.includes(firstAgent.id) ? [firstAgent] : []),
    ...[...new Set(recent)]
      .filter((id) => !stars.includes(id) && id !== firstAgent?.id)
      .flatMap((id) => agents.filter((agent) => agent.id === id))
      .slice(0, 4),
  ];
}

/** A closed issue is never reopened by a recent visit; choose the default Chat instead. */
export function preferredAgentChatSlot(company: string, user: string | null | undefined, agentId: string, chats: readonly Issue[]): number {
  const issueId = recordedAgentChatIssueId(company, user, agentId);
  if (issueId) return chats.find(chat => chat.id === issueId && chat.conversationAgentId === agentId)?.conversationSlot ?? 1;
  const slotKey = `${issueKey(company, user, agentId)}:slot`;
  let raw: string | null;
  try { raw = window.localStorage.getItem(slotKey) ?? memory.get(slotKey) ?? null; } catch { raw = memory.get(slotKey) ?? null; }
  const slot = Number(raw);
  return Number.isSafeInteger(slot) && slot > 0 ? slot : 1;
}

/** Most recently visited saved Chats, at most one preferred slot per agent. Never creates a draft. */
export function recentAgentChatWarmupTargets(company: string, user: string | null, chats: readonly Issue[], recent: readonly string[]) {
  const byAgent = new Map<string, Map<number, Issue>>();
  for (const chat of chats) {
    if (chat.companyId !== company || !chat.conversationAgentId) continue;
    let slots = byAgent.get(chat.conversationAgentId);
    if (!slots) byAgent.set(chat.conversationAgentId, slots = new Map());
    slots.set(chat.conversationSlot ?? 1, chat);
  }
  const targets: Issue[] = [];
  for (const agentId of new Set(recent)) {
    const slots = byAgent.get(agentId);
    if (!slots) continue;
    const slot = preferredAgentChatSlot(company, user, agentId, [...slots.values()]);
    const chat = slots.get(slot);
    if (chat) targets.push(chat);
    if (targets.length === 5) break;
  }
  return targets;
}
