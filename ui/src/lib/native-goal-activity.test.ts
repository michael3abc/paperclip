import { describe, expect, it } from "vitest";
import type { Issue } from "@paperclipai/shared";
import { nativeGoalActivity, nativeGoalKey, type GoalSnapshot } from "./native-goal-activity";

const model = "host/codex/model";
const running: GoalSnapshot = { model, provider: "codex", attached: true, goalKnown: true,
  status: "running", waiting: false, goal: { status: "active" } };

describe("native Goal sidebar projection", () => {
  it("keeps observing an active Goal through idle and permission waits without showing work", () => {
    expect(nativeGoalActivity(running, model)).toBe("working");
    for (const change of [{ status: "idle" }, { waiting: true }, { status: undefined }]) {
      expect(nativeGoalActivity({ ...running, ...change }, model)).toBe("idle");
    }
  });

  it("requires current, attached Codex Goal evidence", () => {
    for (const change of [{ attached: false }, { goalKnown: false }, { model: "host/codex/new" },
      { provider: "claude" }, { goal: null }, ...["paused", "complete", "budgetLimited", "blocked"].map(status => ({ goal: { status } }))]) {
      expect(nativeGoalActivity({ ...running, ...change }, model)).toBe("inactive");
    }
    expect(nativeGoalActivity(null, model)).toBe("inactive");
  });

  it("does not carry working across account, company, agent, slot, reset or model changes", () => {
    const chat = { id: "slot1", companyId: "co", conversationAgentId: "a", conversationUserId: "owner",
      conversationSessionGeneration: 0 } as Issue;
    const key = nativeGoalKey(chat, model);
    for (const change of [{ companyId: "other" }, { conversationUserId: "other" }, { conversationAgentId: "other" },
      { id: "slot2" }, { conversationSessionGeneration: 1 }]) {
      expect(nativeGoalKey({ ...chat, ...change }, model)).not.toEqual(key);
    }
    expect(nativeGoalKey(chat, "host/codex/new")).not.toEqual(key);
  });
});
