import { describe, expect, it, vi } from "vitest";
import { groupChatsApi } from "./groupChats";
import { api } from "./client";

vi.mock("./client", () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

describe("group chat requests", () => {
  it("keeps group settings and topic discovery in the selected company", () => {
    const groups = groupChatsApi("one");
    const value = { name: "Design", agentIds: ["b", "a"] };
    groups.save(value);
    groups.save(value, "private");
    groups.topics("private");
    expect(api.post).toHaveBeenCalledWith("/companies/one/chat-groups", value);
    expect(api.patch).toHaveBeenCalledWith("/companies/one/chat-groups/private", value);
    expect(api.get).toHaveBeenCalledWith("/companies/one/chat-groups/private/threads");
  });
  it("keeps the selected order, stable request and exact stop target", () => {
    const groups = groupChatsApi("two");
    const data = { body: "Discuss", agentIds: ["b", "a"], requestId: "one", mode: "round" as const, limit: 3 };
    const path = "/companies/two/chat-groups/private/threads";
    groups.send("private", undefined, data);
    groups.send("private", "topic", data);
    groups.stop("private", "topic", "message");
    expect(api.post).toHaveBeenCalledWith(path, data);
    expect(api.post).toHaveBeenCalledWith(path + "/topic", data);
    expect(api.post).toHaveBeenCalledWith(path + "/topic/stop/message", {});
  });
});
