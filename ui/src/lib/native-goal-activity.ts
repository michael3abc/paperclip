import type { Issue } from "@paperclipai/shared";
import type { Snapshot } from "@/components/task-chat/NativeChatCommands";

export type GoalSnapshot = Pick<Snapshot, "model" | "provider" | "attached" | "goalKnown" | "status" | "waiting"> & {
  goal?: { status: string } | null;
};

export function nativeGoalKey(chat: Issue, model: string) {
  return ["native-goal-activity", chat.companyId, chat.conversationUserId, chat.conversationAgentId,
    chat.id, chat.conversationSessionGeneration, model] as const;
}

// Cache only this projection. A saved objective or an old report is not evidence of work.
export function nativeGoalActivity(snapshot: GoalSnapshot | null, model: string) {
  if (!snapshot?.attached || snapshot.provider !== "codex" || snapshot.model !== model
    || !snapshot.goalKnown || snapshot.goal?.status !== "active") return "inactive";
  return snapshot.status === "running" && !snapshot.waiting ? "working" : "idle";
}
