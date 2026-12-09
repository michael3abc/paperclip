import { expect, it } from "vitest";
import { taskBrowserOpenSchema, taskBrowserStatusSchema } from "./task-browser.js";

it("defaults legacy status fields without treating an unmarked browser as consent", () => {
  const status = taskBrowserStatusSchema.parse({
    configured: true,
    session: {
      id: "session", state: "ready", control: { mode: "agent", isMe: false, since: "now" },
      takeoverRequest: null, createdAt: "now", pageTitle: null,
    },
  });
  expect(status.personalProfile).toBeNull();
  expect(status.session).toMatchObject({ profile: null, consent: false });
});

it("keeps the holder description and validates configured profile names", () => {
  const personalProfile = {
    name: "owner-fixture",
    holder: { issueId: "11111111-1111-4111-8111-111111111111", identifier: "HOM-2", title: "Holder task", state: "ready" },
  };
  expect(taskBrowserStatusSchema.parse({ configured: true, session: null, personalProfile }).personalProfile).toEqual(personalProfile);
  const unsafe = { ...personalProfile, name: "../owner" };
  expect(taskBrowserStatusSchema.safeParse({ configured: true, session: null, personalProfile: unsafe }).success).toBe(false);
  expect(taskBrowserOpenSchema.safeParse({ profile: "owner-fixture" }).success).toBe(false);
});
