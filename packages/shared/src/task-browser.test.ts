import { expect, it } from "vitest";
import { taskBrowserControlSchema, taskBrowserOpenSchema, taskBrowserStatusSchema } from "./task-browser.js";
import { agentRuntimeConfigSchema } from "./validators/agent.js";

it("preserves the three per-agent browser policies and rejects unsafe or repeated choices", () => {
  const configured = [{ profile: "owner-chrome", chromeProfile: "Profile 2" }, { profile: "owner-chrome", chromeProfile: "Default" }, { profile: "inanalysis" }];
  for (const value of [undefined, [], configured]) {
    expect(agentRuntimeConfigSchema.parse({ taskBrowserProfiles: value }).taskBrowserProfiles).toEqual(value);
  }
  for (const value of [null, [{ profile: "../outside" }], [{ profile: "owner", chromeProfile: "Profile 01" }],
    [{ profile: "owner", chromeProfile: "../Default" }], [{ profile: "owner", label: "suo" }], [configured[0], configured[0]]]) {
    expect(agentRuntimeConfigSchema.safeParse({ taskBrowserProfiles: value }).success).toBe(false);
  }
});

it("defaults legacy status fields without treating an unmarked browser as consent", () => {
  const status = taskBrowserStatusSchema.parse({
    configured: true,
    session: {
      id: "session", state: "ready", control: { mode: "agent", isMe: false, since: "now" },
      takeoverRequest: null, createdAt: "now", pageTitle: null,
    },
  });
  expect(status.personalProfile).toBeNull();
  expect(status.session).toMatchObject({ profile: null, consent: false, backend: "linux", label: null, backendStatus: null });
});

it("keeps the holder description and validates configured profile names", () => {
  const personalProfile = {
    name: "owner-fixture",
    holder: { issueId: "11111111-1111-4111-8111-111111111111", identifier: "HOM-2", title: "Holder task", state: "ready" },
  };
  expect(taskBrowserStatusSchema.parse({ configured: true, session: null, personalProfile }).personalProfile).toEqual({
    ...personalProfile, backend: "linux", label: "Linux Chrome",
    holder: { ...personalProfile.holder, backend: "linux", label: null, backendStatus: null },
  });
  const unsafe = { ...personalProfile, name: "../owner" };
  expect(taskBrowserStatusSchema.safeParse({ configured: true, session: null, personalProfile: unsafe }).success).toBe(false);
  expect(taskBrowserOpenSchema.safeParse({ profile: "owner-fixture" }).success).toBe(false);
});

it("preserves Tiny11 backend status and rejects unrecognized lock holders", () => {
  const browser = { backend: "tiny11", label: "Tiny11 Chrome", backendStatus: { state: "offline", holder: "external" } };
  const payload = {
    configured: true,
    session: {
      id: "session", state: "ready", control: { mode: "agent", isMe: false, since: "now" },
      takeoverRequest: null, createdAt: "now", pageTitle: null, profile: "tiny11", consent: true, ...browser,
    },
    personalProfile: { name: "tiny11", backend: "tiny11", label: "Tiny11 Chrome", holder: null },
  };
  expect(taskBrowserStatusSchema.parse(payload)).toEqual(payload);
  expect(taskBrowserStatusSchema.safeParse({
    ...payload, session: { ...payload.session, backendStatus: { state: "online", holder: "unknown" } },
  }).success).toBe(false);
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
