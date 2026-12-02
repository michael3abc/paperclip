// @vitest-environment jsdom
import { clearLegacyChatMessageRequests } from "./chat-message-request";
import { describe, expect, it, vi } from "vitest";
import {
  recentAgentChatWarmupTargets,
  preferredAgentChatSlot,
  orderChatAgents,
  parseRecentAgentChats,
  recordedAgentChatIssueId,
  recordAgentChatVisit,
} from "./recent-agent-chats";
import { commentsToTaskChatItems } from "@/components/task-chat/task-chat-adapter";
import type { IssueChatComment } from "./issue-chat-messages";

describe("agent chat navigation and session markers", () => {
  it("sorts stars alphabetically, then limits recent unstarred agents to four", () => {
    const agents = [
      "Zulu",
      "Alpha",
      "Three",
      "Four",
      "Five",
      "Six",
      "Seven",
    ].map((name, i) => ({ id: String(i), name, createdAt: new Date(i * 1000) }));
    expect(
      orderChatAgents(agents, ["0", "1"], ["0", "6", "5", "4", "3", "2"]).map(
        (agent) => agent.name,
      ),
    ).toEqual(["Alpha", "Zulu", "Seven", "Six", "Five", "Four"]);
    expect(parseRecentAgentChats('["a","a",null,1,"b"]')).toEqual(["a", "b"]);
    expect(parseRecentAgentChats("broken")).toEqual([]);
  });
  it("always includes the first-created agent, with deterministic ties and no duplicates", () => {
    const agents = [
      { id: "new", name: "New", createdAt: new Date("2026-09-12") },
      { id: "first", name: "First", createdAt: new Date("2026-09-01") },
      { id: "tie", name: "Tie", createdAt: new Date("2026-09-01") },
    ];
    expect(orderChatAgents(agents, [], []).map((a) => a.id)).toEqual(["first"]);
    expect(orderChatAgents(agents, ["new"], ["first", "new", "tie", "tie", "missing"]).map((a) => a.id)).toEqual(["new", "first", "tie"]);
    expect(orderChatAgents(agents, ["first"], ["first"]).map((a) => a.id)).toEqual(["first"]);
    expect(orderChatAgents([], ["missing"], ["missing"])).toEqual([]);
    expect(orderChatAgents(agents.slice(0, 1), [], []).map((a) => a.id)).toEqual(["new"]);
  });
  it("keeps visits personal and company scoped and moves only the visited agent", () => {
    localStorage.clear();
    recordAgentChatVisit("a", "user1", "agent1");
    recordAgentChatVisit("a", "user1", "agent2");
    recordAgentChatVisit("a", "user1", "agent1");
    recordAgentChatVisit("b", "user1", "agent3");
    recordAgentChatVisit("a", "user2", "agent4");
    expect(
      JSON.parse(localStorage.getItem("paperclip.recentAgentChats:a:user1")!),
    ).toEqual(["agent1", "agent2"]);
    expect(
      JSON.parse(localStorage.getItem("paperclip.recentAgentChats:b:user1")!),
    ).toEqual(["agent3"]);
    expect(
      JSON.parse(localStorage.getItem("paperclip.recentAgentChats:a:user2")!),
    ).toEqual(["agent4"]);
  });
  it("remembers an existing conversation and clears its identity for a new empty chat", () => {
    recordAgentChatVisit("company-c", "user1", "agent1", "issue-1");
    expect(recordedAgentChatIssueId("company-c", "user1", "agent1")).toBe("issue-1");
    expect(recordedAgentChatIssueId("company-c", "user2", "agent1")).toBeNull();
    recordAgentChatVisit("company-c", "user1", "agent1", null);
    expect(recordedAgentChatIssueId("company-c", "user1", "agent1")).toBeNull();
  });
  it("recognizes a conversation cleared in another tab while retaining failed-write fallback", () => {
    const storageKey = "paperclip.recentAgentChatIssue:company-d:user1:agent1";
    recordAgentChatVisit("company-d", "user1", "agent1", "issue-1");
    localStorage.removeItem(storageKey);
    expect(recordedAgentChatIssueId("company-d", "user1", "agent1")).toBeNull();

    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    try {
      recordAgentChatVisit("company-d", "user1", "agent1", "issue-2");
      expect(recordedAgentChatIssueId("company-d", "user1", "agent1")).toBe("issue-2");
    } finally {
      setItem.mockRestore();
    }
  });
  it("reopens the last still-open slot and falls back to Chat 1 after close", () => {
    const chats = [{ id: "slot1", conversationAgentId: "main", conversationSlot: 1 }, { id: "slot3", conversationAgentId: "main", conversationSlot: 3 }] as import("@paperclipai/shared").Issue[];
    recordAgentChatVisit("slots", "viewer", "main", "slot3", 3);
    expect(preferredAgentChatSlot("slots", "viewer", "main", chats)).toBe(3);
    expect(preferredAgentChatSlot("slots", "viewer", "main", chats.slice(0, 1))).toBe(1);
    expect(preferredAgentChatSlot("slots", "other", "main", chats)).toBe(1);
    recordAgentChatVisit("slots", "viewer", "main", null, 2);
    expect(preferredAgentChatSlot("slots", "viewer", "main", chats)).toBe(2);
  });
  it("removes legacy plaintext retry records", () => {
    const scope = "company:user:agent";
    const key = `paperclip:agent-chat-pending:${scope}`;
    localStorage.setItem(key, JSON.stringify([{ body: "private text", id: "old" }]));
    clearLegacyChatMessageRequests(scope);
    expect(localStorage.getItem(key)).toBeNull();
  });
  it("renders a processed /new as a divider without discarding earlier messages", () => {
    const comment = {
      id: "old",
      body: "Earlier message",
      authorType: "user",
      createdAt: new Date(),
    } as IssueChatComment;
    const items = commentsToTaskChatItems([
      comment,
      {
        ...comment,
        id: "reset",
        body: "/new",
        conversationSessionGeneration: 1,
      },
      { ...comment, id: "next", body: "Fresh message" },
    ]);
    expect(items.map((item) => item.kind)).toEqual([
      "message",
      "marker",
      "message",
    ]);
    expect(items[1]).toMatchObject({
      label: "New session",
      variant: "session_start",
    });
    expect(
      commentsToTaskChatItems([{ ...comment, body: "/new" }])[0].kind,
    ).toBe("message");
  });
});

it("warms only the five most recent saved chats in visit order, using their preferred slot", () => {
  const company = crypto.randomUUID();
  const chats = Array.from({ length: 8 }, (_, i) => ({ id: `chat-${i}`, companyId: company, conversationAgentId: `agent-${i}`, conversationSlot: 1 })) as import("@paperclipai/shared").Issue[];
  const secondary = { ...chats[0]!, id: "secondary", conversationSlot: 2 };
  recordAgentChatVisit(company, "viewer", "agent-0", secondary.id, 2);
  const targets = recentAgentChatWarmupTargets(company, "viewer", [...chats, secondary], ["draft-agent", "agent-7", "agent-0", "agent-0", "agent-5", "agent-4", "agent-3", "agent-2"]);
  expect(targets.map(chat => chat.id)).toEqual(["chat-7", "secondary", "chat-5", "chat-4", "chat-3"]);
  expect(recentAgentChatWarmupTargets("foreign", "viewer", chats, ["agent-1"])).toEqual([]);
});

it("indexes a large Chat list once before choosing the recent five", () => {
  let reads = 0;
  const count = 2_000;
  const chats = Array.from({ length: count }, (_, i) => ({
    id: `scale-${i}`, companyId: "scale", conversationSlot: 1,
    get conversationAgentId() { if (++reads > count * 3) throw new Error("Repeated Chat scan"); return `agent-${i}`; },
  })) as import("@paperclipai/shared").Issue[];
  const result = recentAgentChatWarmupTargets("scale", "viewer", chats, ["agent-1999", "agent-1998", "agent-1997", "agent-1996", "agent-1995", "agent-1994"]);
  expect(result.map(chat => chat.id)).toEqual(["scale-1999", "scale-1998", "scale-1997", "scale-1996", "scale-1995"]);
  expect(reads).toBeLessThanOrEqual(count * 3);
});
