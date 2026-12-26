import { api } from "./client";

export interface ChatGroup { id: string; name: string; agentIds: string[] }
export interface GroupTopic { id: string; title: string; updatedAt: string }
export type GroupMode = "mention" | "everyone" | "round";
export interface GroupPost {
  requestId: string; body: string; agentIds: string[]; mode: GroupMode; limit: number;
}
export interface GroupMessage {
  id: string; agentId: string | null; body: string; createdAt: string;
  discussion: {
    mode: GroupMode; active: boolean; stopped: boolean;
    turns: { agentId: string; state: "waiting" | "sent" | "working" | "answered" | "failed" | "stopped"; note?: string }[];
  } | null;
}
export function groupChatsApi(company: string) {
  const base = "/companies/" + company + "/chat-groups";
  const threads = (id: string, topic?: string) => base + "/" + id + "/threads" + (topic ? "/" + topic : "");
  return {
    list: () => api.get<ChatGroup[]>(base),
    save: (body: Pick<ChatGroup, "name" | "agentIds">, id?: string) =>
      id ? api.patch<ChatGroup>(base + "/" + id, body) : api.post<ChatGroup>(base, body),
    topics: (id: string) => api.get<GroupTopic[]>(threads(id)),
    messages: (id: string, topic: string) => api.get<GroupMessage[]>(threads(id, topic)),
    send: (id: string, topic: string | undefined, body: GroupPost) => api.post<{ id: string }>(threads(id, topic), body),
    stop: (id: string, topic: string, message: string) => api.post(threads(id, topic) + "/stop/" + message, {}),
  };
}
