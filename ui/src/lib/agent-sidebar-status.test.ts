import { describe, expect, it } from "vitest";
import {
  agentSidebarStatusAnnouncement,
  agentSidebarStatusLabel,
  agentSidebarStatusStyle,
  deriveChatRunningSubagentAgentIds,
  deriveChatWaitingForTaskAgentIds,
  deriveAgentSidebarStatus,
  isOwnerInputRequest,
  isWorkingLiveRun,
} from "./agent-sidebar-status";

const NOW = Date.parse("2026-11-08T00:00:00Z");

type RunInput = Parameters<typeof deriveAgentSidebarStatus>[0]["liveRuns"];
type ItemInput = Parameters<typeof deriveAgentSidebarStatus>[0]["attentionItems"];

function run(overrides: Record<string, unknown> = {}) {
  return {
    agentId: "worker-1",
    status: "running",
    projectId: "project-a",
    ...overrides,
  } as NonNullable<RunInput>[number];
}

function item(overrides: Record<string, unknown> = {}) {
  return {
    sourceKind: "issue_thread_interaction",
    project: { id: "project-a" },
    shelf: false,
    archivedAt: null,
    dismissal: null,
    snoozedUntil: null,
    ...overrides,
  } as NonNullable<ItemInput>[number];
}

describe("isWorkingLiveRun", () => {
  it.each(["working", "waiting_for_provider", "reconnecting", "finishing"])(
    "counts a running run in the %s phase as working",
    (phase) => {
      expect(isWorkingLiveRun({ status: "running", execution: { phase } as never })).toBe(true);
    },
  );

  it.each(["retry_scheduled", "recovery_needed", "waiting_for_access", "waiting_for_answer"])(
    "does not count the %s phase as working",
    (phase) => {
      expect(isWorkingLiveRun({ status: "running", execution: { phase } as never })).toBe(false);
    },
  );

  it("counts a just-started run whose cached projection still says queued", () => {
    // `heartbeat.run.status` only patches `status`; the "queued" projection fetched earlier is stale.
    expect(isWorkingLiveRun({ status: "running", execution: { phase: "queued" } as never })).toBe(true);
  });

  it("does not count a queued run, whatever its projection says", () => {
    expect(isWorkingLiveRun({ status: "queued", execution: { phase: "working" } as never })).toBe(false);
    expect(isWorkingLiveRun({ status: "queued" })).toBe(false);
  });

  it("treats a running run without an execution projection as working", () => {
    expect(isWorkingLiveRun({ status: "running" })).toBe(true);
  });
});

describe("isOwnerInputRequest", () => {
  it.each(["issue_thread_interaction", "approval", "decision"])("accepts %s items", (sourceKind) => {
    expect(isOwnerInputRequest(item({ sourceKind }), NOW)).toBe(true);
  });

  it.each([
    "review",
    "failed_run",
    "blocker_attention",
    "budget_alert",
    "agent_error_alert",
    "join_request",
    "recovery_action",
    "productivity_review",
  ])("rejects %s items, which need attention rather than an answer", (sourceKind) => {
    expect(isOwnerInputRequest(item({ sourceKind }), NOW)).toBe(false);
  });

  it("rejects archived, shelved and actively dismissed items", () => {
    expect(isOwnerInputRequest(item({ archivedAt: "2026-11-01T00:00:00Z" }), NOW)).toBe(false);
    expect(isOwnerInputRequest(item({ shelf: true }), NOW)).toBe(false);
    expect(isOwnerInputRequest(item({ dismissal: { isActive: true } }), NOW)).toBe(false);
  });

  it("keeps items whose dismissal is no longer active", () => {
    expect(isOwnerInputRequest(item({ dismissal: { isActive: false } }), NOW)).toBe(true);
  });

  it("rejects items snoozed into the future and keeps expired snoozes", () => {
    expect(isOwnerInputRequest(item({ snoozedUntil: "2026-11-09T00:00:00Z" }), NOW)).toBe(false);
    expect(isOwnerInputRequest(item({ snoozedUntil: "2026-11-07T00:00:00Z" }), NOW)).toBe(true);
  });

  it("ignores an unparseable snooze instead of hiding the request", () => {
    expect(isOwnerInputRequest(item({ snoozedUntil: "not-a-date" }), NOW)).toBe(true);
  });
});

describe("agent sidebar status presentation", () => {
  it("labels the working and pending states", () => {
    expect(agentSidebarStatusLabel("working")).toBe("working");
    expect(agentSidebarStatusLabel("needs_input")).toBe("pending");
    expect(agentSidebarStatusAnnouncement("working")).toBe("working");
    expect(agentSidebarStatusAnnouncement("needs_input")).toBe("pending");
  });

  it("keeps blue for working and orange for needs_input across frame, text and dot", () => {
    const working = agentSidebarStatusStyle("working");
    const needsInput = agentSidebarStatusStyle("needs_input");

    for (const value of [working.frame, working.text, working.dot]) {
      expect(value).toContain("blue-");
      expect(value).not.toContain("orange-");
    }
    for (const value of [needsInput.frame, needsInput.text, needsInput.dot]) {
      expect(value).toContain("orange-");
      expect(value).not.toContain("blue-");
    }
  });

  it("pulses only the working dot", () => {
    expect(agentSidebarStatusStyle("working").pulse).toContain("animate-pulse");
    expect(agentSidebarStatusStyle("needs_input").pulse).toBeUndefined();
    expect(agentSidebarStatusStyle("waiting_for_task").pulse).toBeUndefined();
  });

  it("frames and tints waiting for task with the violet sidebar tokens only", () => {
    expect(agentSidebarStatusLabel("waiting_for_task")).toBe("waiting for task");
    expect(agentSidebarStatusAnnouncement("waiting_for_task")).toBe("waiting for task");
    const waiting = agentSidebarStatusStyle("waiting_for_task");
    expect(waiting.frame).toBe("ring-1 ring-inset ring-(--sidebar-waiting-frame) bg-(--sidebar-waiting-background)");
    expect(waiting.text).toBe("text-(--sidebar-waiting-accent)");
    expect(waiting.dot).toBe("bg-(--sidebar-waiting-accent)");
    for (const value of [waiting.frame, waiting.text, waiting.dot]) {
      expect(value).not.toMatch(/blue-|orange-|\[/);
    }
  });
});

describe("deriveChatWaitingForTaskAgentIds", () => {
  const chat = (conversationAgentId: string | null, hasLiveChildTasks?: boolean) => ({ conversationAgentId, hasLiveChildTasks });

  it("marks agents whose chat has live tasks", () => {
    expect([...deriveChatWaitingForTaskAgentIds({
      chats: [chat("main-a", true), chat("main-b", false), chat("main-c"), chat(null, true)],
      liveRuns: [],
    })]).toEqual(["main-a"]);
  });

  it("keeps the working indicator while the agent itself works", () => {
    const chats = [chat("main-a", true)];
    expect(deriveChatWaitingForTaskAgentIds({ chats, liveRuns: [run({ agentId: "main-a" })] }).size).toBe(0);
    // A queued own run, or one waiting for an answer, is not work: the chat still waits for its task.
    for (const own of [run({ agentId: "main-a", status: "queued" }), run({ agentId: "main-a", execution: { phase: "waiting_for_answer" } })]) {
      expect([...deriveChatWaitingForTaskAgentIds({ chats, liveRuns: [own] })]).toEqual(["main-a"]);
    }
    // Workers running the chat's tasks never suppress it.
    expect([...deriveChatWaitingForTaskAgentIds({ chats, liveRuns: [run({ agentId: "worker-1" })] })]).toEqual(["main-a"]);
  });

  it("tolerates missing chats and live runs", () => {
    expect(deriveChatWaitingForTaskAgentIds({ chats: undefined, liveRuns: undefined }).size).toBe(0);
    expect([...deriveChatWaitingForTaskAgentIds({ chats: [chat("main-a", true)], liveRuns: null })]).toEqual(["main-a"]);
  });
});


describe("Agent Chat Owner decisions", () => {
  const ownRun = run({ agentId: "main", projectId: null });
  const derive = (attentionItems: ItemInput) => deriveAgentSidebarStatus({
    selfRunAgentIds: ["main"], liveRuns: [ownRun], attentionItems, now: NOW,
  }).get("main");
  it.each(["issue_thread_interaction", "approval", "decision"])("attributes %s to its requesting agent without a PM binding", sourceKind => {
    const metadata = sourceKind === "approval" ? { requestedByAgentId: "main" }
      : sourceKind === "decision" ? { originAgentId: "main" } : { createdByAgentId: "main", kind: "request_confirmation" };
    const request = item({ sourceKind, project: null, subject: { status: "pending", metadata } });
    expect(derive([request])).toBe("needs_input");
    expect(agentSidebarStatusLabel("needs_input")).toBe("pending");
    expect(derive([])).toBe("working");
  });
  it.each(["accepted", "rejected", "expired", "cancelled", "draft"])("does not flag a %s decision", status => {
    expect(derive([item({ subject: { status, metadata: { createdByAgentId: "main" } } })])).toBe("working");
  });
  it("excludes expired and agent-addressed requests", () => {
    const subject = { status: "pending", metadata: { createdByAgentId: "main" } };
    expect(derive([item({ subject, expiresAt: "2026-11-07T00:00:00Z" })])).toBe("working");
    expect(derive([item({ subject, resolverAudience: { addresseeAgentId: "delegate" } })])).toBe("working");
  });
});

describe("deriveChatRunningSubagentAgentIds", () => {
  const until = (ms: number) => new Date(NOW + ms).toISOString();
  const chat = (conversationAgentId: string | null, hasRunningSubagents?: boolean, runningSubagentsUntil?: string | null) =>
    ({ conversationAgentId, hasRunningSubagents, runningSubagentsUntil });
  const derive = (chats: Parameters<typeof deriveChatRunningSubagentAgentIds>[0]["chats"], liveRuns: RunInput = []) =>
    [...deriveChatRunningSubagentAgentIds({ chats, liveRuns, now: NOW })];

  it("marks agents whose chat still has running native subagents", () => {
    expect(derive([chat("main-a", true, until(60_000)), chat("main-b", false), chat("main-c"), chat(null, true, until(60_000))]))
      .toEqual(["main-a"]);
  });

  it("stops trusting the flag once the server's bound has passed, without a refetch", () => {
    expect(derive([chat("main-a", true, until(-1))])).toEqual([]);
    expect(derive([chat("main-a", true, "not a date")])).toEqual([]);
    // An older server without the bound still reports the flag.
    expect(derive([chat("main-a", true)])).toEqual(["main-a"]);
  });

  it("leaves an agent that already works itself to its own working indicator", () => {
    expect(derive([chat("main-a", true, until(60_000))], [run({ agentId: "main-a" })])).toEqual([]);
    // A queued own run is not work: the subagents are still the reason to show working.
    expect(derive([chat("main-a", true, until(60_000))], [run({ agentId: "main-a", status: "queued" })])).toEqual(["main-a"]);
  });

  it("tolerates missing chats and live runs", () => {
    expect(derive(undefined, undefined)).toEqual([]);
    expect(derive([chat("main-a", true, until(60_000))], null)).toEqual(["main-a"]);
  });
});
