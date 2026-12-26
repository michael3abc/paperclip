import type { Agent } from "@paperclipai/shared";
import type { GroupMode } from "@/api/groupChats";

type Member = Pick<Agent, "id" | "name" | "status">;
export type ComposerMode = "chat" | "round" | "note";

export function unavailable(member: Member) {
  return ["terminated", "paused", "pending_approval", "error"].includes(member.status);
}

interface Draft {
  mode: ComposerMode;
  body: string;
  selected: string[];
  limit: number;
  active: boolean;
}

interface Recipients {
  mode: GroupMode;
  agentIds: string[];
  directed: boolean;
  warning?: string;
}

// Match whole names (including spaces), longest first. An unresolved address
// must never turn a directed request into a broadcast.
function mentions(body: string, people: Member[]) {
  const ids = new Set<string>();
  const names = people.map(({ id, name }) => ({
    id, name, pattern: new RegExp("^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?=$|[\\s，、。,:：！!?？.;；])", "iu"),
  })).sort((a, b) => b.name.length - a.name.length);
  for (const at of body.matchAll(/(?<![a-z0-9._%+-])@(?=\S)/giu)) {
    const rest = body.slice(at.index + 1);
    const matches = names.filter(member => member.pattern.test(rest));
    const first = matches[0];
    if (!first || matches[1]?.name.length === first.name.length) return null;
    ids.add(first.id);
  }
  return ids;
}

export function groupRecipients(memberIds: string[], people: Member[], draft: Draft): Recipients {
  const { mode, body, selected, limit, active } = draft;
  const empty: Recipients = { mode: "mention", agentIds: [], directed: false };
  if (mode === "note") return empty;
  if (active) return { ...empty, warning: "Wait for replies, stop the discussion, or choose Note to add context." };

  const available = memberIds.filter(id => people.some(member => member.id === id && !unavailable(member)));
  const typed = mode === "chat" ? mentions(body, people) : [];
  if (!typed) return { ...empty, warning: "Check the @name or remove it and select a member below." };
  const ids = Array.from(new Set([...selected, ...typed]));
  if (ids.some(id => !available.includes(id))) {
    return { ...empty, agentIds: ids, directed: true, warning: "A selected member is unavailable. Update your selection or @mentions." };
  }
  if (mode === "round") {
    return { mode, agentIds: ids, directed: true,
      warning: ids.length < 2 || ids.length > limit ? `Select 2 to ${limit} members in speaking order.` : undefined };
  }
  if (ids.length) return { mode: "mention", agentIds: ids, directed: true };
  if (!available.length) return { ...empty, warning: "No members are available. Choose Note to save without requesting replies." };
  // The server expands "everyone" to the full roster and rejects suspended
  // speakers. Address a subset explicitly when a member cannot receive work.
  return { mode: available.length === memberIds.length ? "everyone" : "mention", agentIds: available, directed: false };
}
