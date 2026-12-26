import { describe, expect, it } from "vitest";
import { groupRecipients } from "./groupChatComposer";
import { groupSystemMessage } from "./groupChatCopy";

const a = { id: "a", name: "Aria", status: "idle" } as const;
const b = { id: "b", name: "Lin", status: "running" } as const;
const draft = { mode: "chat", body: "請給我意見", selected: [], limit: 3, active: false } as const;
function send(override: Partial<Parameters<typeof groupRecipients>[2]> = {}) {
  return groupRecipients(["a", "b"], [a, b], { ...draft, selected: [], ...override });
}

describe("group composer", () => {
  it("requests one reply from everyone by default, including when an email appears", () => {
    for (const body of [draft.body, "Send to team@example.com"]) {
      expect(send({ body })).toEqual({ mode: "everyone", agentIds: ["a", "b"], directed: false });
    }
  });
  it("limits replies to selected and mentioned members, deduplicating both", () => {
    expect(send({ body: "請@lIN，看看" })).toEqual({ mode: "mention", agentIds: ["b"], directed: true });
    expect(send({ selected: ["a"] }).agentIds).toEqual(["a"]);
    expect(send({ body: "@Aria @Lin @Aria", selected: ["b"] }).agentIds).toEqual(["b", "a"]);
  });
  it("matches the longest complete name and treats punctuation in names literally", () => {
    expect(groupRecipients(["a", "b"], [a, { ...b, name: "Aria (2)" }],
      { ...draft, selected: [], body: "@Aria (2)?" }).agentIds).toEqual(["b"]);
  });
  it("never broadcasts an unrecognized or ambiguous address", () => {
    expect(send({ body: "@Other can you reply?" }).warning).toBeTruthy();
    expect(send({ body: "@Aria @Other" }).warning).toBeTruthy();
    expect(groupRecipients(["a", "b"], [a, { ...b, name: "Aria" }],
      { ...draft, selected: [], body: "@Aria" }).warning).toBeTruthy();
  });
  it.each(["paused", "terminated", "pending_approval", "error"] as const)("excludes %s members but rejects direct requests to them", status => {
    const people = [a, { ...b, status }];
    const data = { ...draft, selected: [] };
    expect(groupRecipients(["a", "b", "gone"], people, data)).toEqual({ mode: "mention", agentIds: ["a"], directed: false });
    expect(groupRecipients(["a", "b"], people, { ...data, body: "@Lin" }).warning).toBeTruthy();
    expect(groupRecipients(["b"], people.slice(1), data).warning).toBeTruthy();
  });
  it("blocks stale selections and preserves round order and limits", () => {
    expect(send({ selected: ["gone"] }).warning).toBeTruthy();
    expect(send({ mode: "round", selected: ["a"] }).warning).toBeTruthy();
    expect(send({ mode: "round", selected: ["b", "a"] })).toMatchObject({ mode: "round", agentIds: ["b", "a"] });
  });
  it("requires explicit Note while replies are pending, even if the draft mentions someone", () => {
    expect(send({ active: true }).warning).toBeTruthy();
    expect(send({ active: true, mode: "round", selected: ["a", "b"] }).warning).toBeTruthy();
    for (const active of [true, false]) {
      expect(send({ active, mode: "note", body: "@Aria", selected: ["b"] })).toEqual({ mode: "mention", agentIds: [], directed: false });
    }
  });
  it("displays English for stored turn notes, service errors and unknown statuses", () => {
    expect(groupSystemMessage("等候超過 30 分鐘，已停止接話。", "Failed")).toMatch(/Timed out/);
    expect(groupSystemMessage("找不到群組。", "Failed")).toBe("Group not found.");
    expect(groupSystemMessage("舊版提示", "Failed")).toBe("Failed");
    expect(groupSystemMessage("Permission denied", "Failed")).toBe("Permission denied");
  });
});
