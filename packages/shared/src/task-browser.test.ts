import { expect, it } from "vitest";
import { taskBrowserControlSchema, taskBrowserOpenSchema, taskBrowserStatusSchema } from "./task-browser.js";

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

it("keeps the controller's lease and validates take and release bodies (HOM-1173)", () => {
  const status = taskBrowserStatusSchema.parse({
    configured: true,
    session: {
      id: "session", state: "ready", control: { mode: "human", isMe: true, since: "now", lease: "lease-1" },
      takeoverRequest: null, createdAt: "now", pageTitle: null,
    },
  });
  expect(status.session?.control.lease).toBe("lease-1");
  expect(taskBrowserControlSchema.safeParse({ mode: "agent", lease: "../short" }).success).toBe(false);
  expect(taskBrowserControlSchema.safeParse({ mode: "human" }).success).toBe(false);
  expect(taskBrowserControlSchema.safeParse({ mode: "human", viewerId: "a".repeat(32) }).success).toBe(true);
});
