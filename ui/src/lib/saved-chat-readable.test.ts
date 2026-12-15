import { describe, expect, it } from "vitest";
import { hasReadableSavedMessages } from "./saved-chat-readable";

const scope = { issueId: "chat-1", companyId: "company-1", conversationMode: true };
const saved = (overrides: Record<string, unknown> = {}) => ({ issueId: "chat-1", companyId: "company-1", body: "Hello", ...overrides });

describe("hasReadableSavedMessages", () => {
  it("accepts a confirmed saved message of this Chat", () => {
    expect(hasReadableSavedMessages([saved()], scope)).toBe(true);
    expect(hasReadableSavedMessages([saved({ body: " " }), saved()], scope)).toBe(true);
  });

  it.each([
    ["no comments", []],
    ["an empty body", [saved({ body: "  " })]],
    ["a missing body", [saved({ body: null })]],
    ["an optimistic comment", [saved({ clientStatus: "pending" })]],
    ["a queued comment", [saved({ queueState: "queued" })]],
    ["another task's comment", [saved({ issueId: "chat-2" })]],
    ["another company's comment", [saved({ companyId: "company-2" })]],
  ])("rejects %s", (_label, comments) => {
    expect(hasReadableSavedMessages(comments, scope)).toBe(false);
  });

  it("requires conversation mode and a known task", () => {
    expect(hasReadableSavedMessages([saved()], { ...scope, conversationMode: false })).toBe(false);
    expect(hasReadableSavedMessages([saved()], { ...scope, issueId: null })).toBe(false);
    expect(hasReadableSavedMessages(undefined, scope)).toBe(false);
  });

  it("does not require a company when the surface has none", () => {
    expect(hasReadableSavedMessages([saved({ companyId: "x" })], { issueId: "chat-1", conversationMode: true })).toBe(true);
  });
});
