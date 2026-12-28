// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ConversationTaskHandoff, Issue } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api/client";
import { todoBatchComment, todoCancelComment, parseTodoDocument } from "@/lib/todo-document";
import { ConversationTasksTodoPanel } from "./ConversationTasksTodoPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fixture = vi.hoisted(() => ({
  getDocument: vi.fn(), get: vi.fn(), addComment: vi.fn(), list: vi.fn(), orbit: false,
  handoffs: [] as ConversationTaskHandoff[], active: false, progress: false, hasNextPage: false, fetchNextPage: vi.fn(),
}));
vi.mock("../orbit/OrbitWorkspace", () => ({ useOrbitCompany: () => fixture.orbit ? "company" : null }));
vi.mock("@/api/companies-query", () => ({ useAccountIdentity: () => ({ current: true, userId: "viewer" }) }));
vi.mock("@/context/DialogContext", () => ({ useDialogActions: () => ({ openNewIssue: vi.fn() }) }));
vi.mock("@/api/issues", () => ({ issuesApi: { listCompact: fixture.list, getDocument: fixture.getDocument, get: fixture.get, addComment: fixture.addComment } }));
vi.mock("@/lib/router", () => ({ Link: ({ to, children, ...props }: { to: string; children: ReactNode }) => <a href={to} {...props}>{children}</a> }));
vi.mock("@/components/MarkdownBody", () => ({ MarkdownBody: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/coordinator/CoordinatorChatTaskHandoffs", () => ({ useCoordinatorChatTaskHandoffs: () => ({ handoffs: fixture.handoffs, isPending: false, isError: false, hasNextPage: fixture.hasNextPage, fetchNextPage: fixture.fetchNextPage }) }));
vi.mock("@/components/chat/MainAgentLiveWorkPanel", () => ({ MainAgentLiveWorkPanel: ({ issueId, renderSlots }: { issueId: string; renderSlots: (slots: { working: ReactNode; finished: ReactNode }) => ReactNode }) => renderSlots({
  working: fixture.active ? <div data-chat={issueId}>Now main agent<ul aria-label="Subagents"><li>Subagent audit</li></ul></div> : null,
  finished: fixture.active ? null : <div>Last run</div>,
}) }));
vi.mock("@/components/task-progress/TaskProgressPanel", () => ({
  TaskProgressPanel: () => fixture.progress ? <div data-testid="progress-panel">Live progress</div> : null,
  useActiveIssueProgress: () => ({ pending: false, active: fixture.progress }),
}));

const now = new Date("2026-12-08T00:00:00Z");
const items = [
  { id: 1, text: "Review the blocked task", status: "open", task: "HOM-1" },
  { id: 2, text: "First queued step", status: "open" },
  { id: 3, text: "Choose a direction", status: "open", owner: true },
  { id: 4, text: "Recent result", status: "done", closedAt: "2026-12-07T23:30:00Z" },
  { id: 5, text: "Old result", status: "done", closedAt: "2026-12-06T23:30:00Z" },
  { id: 6, text: "Second reference to blocked work", status: "open", task: "task-1" },
  { id: 7, text: "Settled link stays queued", status: "open", task: "HOM-3" },
];
const body = (rows = items) => [{ type: "todo", v: 1, goal: "Deliver the prototype", stop: "Checks pass", nextId: 20 }, ...rows].map(value => JSON.stringify(value)).join("\n");
function handoff(id: number, status: ConversationTaskHandoff["status"]) {
  return { id: `handoff-${id}`, issueId: `task-${id}`, identifier: `HOM-${id}`, title: `Task ${id}`, status, displayStatus: status, createdAt: now.toISOString() } as ConversationTaskHandoff;
}
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)); });
async function render() {
  await act(async () => root.render(<QueryClientProvider client={client}><ConversationTasksTodoPanel issue={{ id: "chat", companyId: "company", identifier: "HOM-411" } as Issue} agentId="agent" /></QueryClientProvider>));
  await settle();
}
function button(label: string, parent: ParentNode = host) {
  return [...parent.querySelectorAll("button")].find(node => node.textContent?.trim() === label)!;
}
const working = () => host.querySelector('[aria-label="Working"]')!;
const finished = () => host.querySelector('[aria-label="Recently finished"]')!;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
  fixture.orbit = false; fixture.active = false; fixture.progress = false; fixture.hasNextPage = false; fixture.fetchNextPage.mockReset();
  fixture.handoffs = [handoff(1, "blocked"), handoff(2, "in_progress"), handoff(3, "done"), handoff(4, "todo")];
  fixture.getDocument.mockResolvedValue({ id: "doc", body: body(), updatedAt: now.toISOString() });
  fixture.get.mockImplementation(async (ref: string) => ref === "HOM-3" ? { ...handoff(3, "done"), id: "task-3" } : { ...handoff(1, "blocked"), id: "task-1" });
  fixture.addComment.mockResolvedValue({ id: "comment" });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); client.clear(); vi.clearAllMocks(); vi.useRealTimers(); });

describe("ConversationTasksTodoPanel", () => {
  it("integrates only this agent’s recent rows with the live conversation and its actions", async () => {
    fixture.orbit = true;
    fixture.active = true;
    fixture.progress = true;
    fixture.list.mockResolvedValue([1, 2, 7].map(id => ({
      ...handoff(id, "in_progress"), companyId: "company", id: "task-" + id, scope: "board",
    })));
    await render();
    expect(fixture.list).toHaveBeenCalledWith("company", expect.objectContaining({ participantAgentId: "agent" }), expect.anything());
    expect(host.querySelectorAll("[data-orbit-tasks]")).toHaveLength(1);
    expect(host.querySelectorAll("aside")).toHaveLength(0);
    expect(host.querySelector(".orbit-list")?.textContent).toContain("HOM-7");
    expect(host.querySelectorAll(".orbit-item")).toHaveLength(1);
    expect(host.querySelectorAll('[data-testid="conversation-working-task"]')).toHaveLength(2);
    expect(host.querySelector('[data-testid="todo-owner"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="todo-open-2"] button')).toBeTruthy();
    expect(host.querySelector('[data-testid="progress-panel"]')).toBeTruthy();
  });
  it("puts Progress first, omits the goal, deduplicates both working sources and preserves each TODO cancel control", async () => {
    fixture.active = true; fixture.progress = true;
    await render();
    const panel = host.querySelector('[data-testid="conversation-tasks-todo"]')!;
    expect(panel.firstElementChild?.getAttribute("data-testid")).toBe("progress-panel");
    expect([...panel.children].filter(node => node.tagName === "SECTION").map(node => node.getAttribute("aria-label")))
      .toEqual(["Needs you", "Working", "To do", "Recently finished"]);
    expect(host.querySelector('[aria-label="Goal"]')).toBeNull();
    expect(host.textContent).not.toContain("Deliver the prototype");
    const cards = [...working().querySelectorAll('[data-testid="conversation-working-task"]')];
    expect(cards.map(card => card.querySelector("a")?.getAttribute("href"))).toEqual(["/issues/HOM-2", "/issues/HOM-1"]);
    expect(cards[1].textContent).toContain("Review the blocked task");
    expect(cards[1].textContent).toContain("Second reference to blocked work");
    expect(cards[1].querySelectorAll("button")).toHaveLength(2);
    expect(working().querySelector("[data-chat]")?.getAttribute("data-chat")).toBe("chat");
    expect(working().textContent?.indexOf("Now main agent")).toBeLessThan(working().textContent!.indexOf("Task 2"));
    expect(working().textContent).not.toContain("Live progress");
    expect(working().textContent).not.toContain("Nothing running right now.");
    expect(cards[0].querySelector('svg[role="img"]')?.getAttribute("aria-label")).toBe("In Progress");
    expect(cards[0].querySelector('svg[role="img"]')?.getAttribute("class")).toContain("animate-spin");
    expect(cards[1].querySelector('svg[role="img"]')?.getAttribute("aria-label")).toBe("Blocked");
    expect(cards[1].querySelector('svg[role="img"]')?.getAttribute("class")).not.toContain("animate-spin");
    expect(host.querySelector('[data-testid="todo-open-1"]')).toBeNull();
    expect(host.querySelector('[data-testid="todo-open-2"]')?.textContent).toContain("Next");
    expect(host.querySelector('[data-testid="todo-open-7"]')).not.toBeNull();
    // Only Recently finished (Owner 2026-12-09): one heading, no older items and no full conversation task list.
    expect(finished().textContent).toContain("Recent result");
    expect([...finished().querySelectorAll("h3")].map(node => node.textContent)).toEqual(["Recently finished"]);
    expect(finished().querySelector("section, details")).toBeNull();
    expect([...host.querySelectorAll("section")].map(node => node.getAttribute("aria-label"))).not.toContain("Finished earlier");
    expect(host.textContent).not.toContain("Old result");
    expect(host.textContent).not.toContain("finished earlier");
    expect(host.textContent).not.toContain("All tasks from this conversation");
    expect(host.querySelector("details")).toBeNull();
    expect(finished().textContent).not.toContain("Nothing finished recently.");
  });

  it("shows a static Not running glyph for a handoff awaiting Retry", async () => {
    fixture.handoffs = [handoff(2, "in_progress"), { ...handoff(5, "in_progress"), displayStatus: "todo" }];
    await render();
    const glyph = working().querySelector('a[href="/issues/HOM-5"] svg[role="img"]');
    expect(glyph?.getAttribute("aria-label")).toBe("Not running");
    expect(glyph?.getAttribute("class")).not.toContain("animate-spin");
  });

  it.each([
    ["todo", "Todo", false, {}],
    ["in_progress", "Monitoring", false, { displayStatus: "monitoring" }],
    ["in_review", "In Review", false, {}],
    ["in_review", "Idle", false, { externalConversationState: "waiting" }],
    ["blocked", "Blocked", false, {}],
  ] as const)("shows a %s task in WORKING as %s (spinner=%s)", async (status, label, spins, extra) => {
    fixture.handoffs = [];
    fixture.get.mockImplementation(async (ref: string) => ref === "HOM-3" ? { ...handoff(3, "done"), id: "task-3" } : { ...handoff(1, status), ...extra, id: "task-1" });
    await render();
    const cards = [...working().querySelectorAll('[data-testid="conversation-working-task"]')];
    expect(cards).toHaveLength(1);
    const icon = cards[0].querySelector('svg[role="img"]')!;
    expect(icon.getAttribute("aria-label")).toBe(label);
    expect(icon.getAttribute("class")?.includes("animate-spin")).toBe(spins);
  });

  it("does not claim an empty WORKING while a progress track is live", async () => {
    fixture.getDocument.mockRejectedValue(new ApiError("Not found", 404, null));
    fixture.handoffs = []; fixture.progress = true;
    await render();
    expect(host.querySelector('[data-testid="conversation-tasks-todo"]')!.firstElementChild?.textContent).toBe("Live progress");
    expect(working().textContent).not.toContain("Nothing running right now.");
  });

  it("places idle Last run first in Recently finished without requiring a TODO document", async () => {
    fixture.getDocument.mockRejectedValue(new ApiError("Not found", 404, null));
    fixture.handoffs = [];
    await render();
    expect(working().textContent).toContain("Nothing running right now.");
    expect(working().textContent).not.toContain("Last run");
    expect(finished().children[1].textContent).toBe("Last run");
    expect(host.querySelector('[aria-label="Goal"]')).toBeNull();
    expect(host.querySelector('[aria-label="Needs you"]')).toBeNull();
    expect(host.querySelector('[aria-label="To do"]')).toBeNull();
    expect(finished().textContent).not.toContain("Nothing finished recently.");
  });

  it("says nothing finished recently while the main agent works and only older items are finished", async () => {
    fixture.active = true;
    fixture.getDocument.mockResolvedValue({ body: body(items.filter(item => item.id !== 4)), updatedAt: now.toISOString() });
    await render();
    expect(finished().textContent).toContain("Nothing finished recently.");
    expect(host.textContent).not.toContain("Old result");
  });

  it("retains legacy and failed TODO notices alongside live Tasks", async () => {
    fixture.active = true;
    fixture.getDocument.mockResolvedValue({ body: "# Old TODO\n- [ ] read code" });
    await render();
    expect(host.textContent).toContain("earlier text format");
    expect(working().textContent).toContain("Now main agent");
    expect(host.querySelector('[aria-label="Goal"]')).toBeNull();
    fixture.getDocument.mockRejectedValue(new Error("offline"));
    await act(async () => { await client.resetQueries({ queryKey: ["issues", "documents", "chat"] }); });
    await settle();
    expect(host.textContent).toContain("Could not load the TODO.");
    expect(working().textContent).toContain("Now main agent");
  });

  it("sends the original cancel and batched answer comments with stable request IDs after failures", async () => {
    await render();
    fixture.addComment.mockRejectedValueOnce(new Error("offline"));
    const row = host.querySelector('[data-testid="todo-working-1"]')!;
    await act(async () => button("Cancel", row).click());
    expect(fixture.addComment).not.toHaveBeenCalled();
    await act(async () => button("Cancel item", row).click()); await settle();
    expect(row.textContent).toContain("Could not send the request");
    await act(async () => button("Cancel item", row).click()); await settle();
    const parsed = parseTodoDocument(body())!;
    expect(fixture.addComment.mock.calls[0][1]).toBe(todoCancelComment(parsed.items[0]));
    expect(fixture.addComment.mock.calls[1][5]).toBe(fixture.addComment.mock.calls[0][5]);
    expect(row.textContent).toContain("Cancel requested");
    await act(async () => button("Approve", host.querySelector('[data-testid="todo-owner-3"]')!).click());
    fixture.addComment.mockRejectedValueOnce(new Error("offline"));
    await act(async () => button("Submit 1 answer").click()); await settle();
    expect(host.textContent).toContain("Could not send. Try again.");
    await act(async () => button("Submit 1 answer").click()); await settle();
    expect(fixture.addComment.mock.calls[2][1]).toBe(todoBatchComment([{ item: parsed.items[2], answer: { decision: "approve", choice: null, note: "" } }]));
    expect(fixture.addComment.mock.calls[3][5]).toBe(fixture.addComment.mock.calls[2][5]);
  });

  it("loads older handoffs from WORKING and does not claim an empty queue before history is complete", async () => {
    fixture.getDocument.mockRejectedValue(new ApiError("Not found", 404, null));
    fixture.handoffs = []; fixture.hasNextPage = true;
    await render();
    expect(working().textContent).not.toContain("Nothing running");
    await act(async () => button("Load more conversation tasks").click());
    expect(fixture.fetchNextPage).toHaveBeenCalledTimes(1);
    fixture.handoffs = [handoff(10, "in_progress")]; fixture.hasNextPage = false;
    await render();
    expect(working().textContent).toContain("Task 10");
  });

  it("combines a large loaded handoff page with bounded identity work", async () => {
    let identityReads = 0;
    fixture.handoffs = Array.from({ length: 600 }, (_, i) => {
      const task = handoff(i + 1000, i % 100 === 0 ? "in_progress" : "done");
      const identifier = task.identifier;
      Object.defineProperty(task, "identifier", { get: () => {
        if (++identityReads > 12000) throw new Error("Repeated handoff identity scans");
        return identifier;
      } });
      return task;
    });
    await render();
    expect(working().querySelectorAll('[data-testid="conversation-working-task"]')).toHaveLength(7);
    expect(identityReads).toBeLessThan(12000);
  });

  it("applies Show more to queued items only and retains the linked-task read cap", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, text: `Queued ${i}`, status: "open", task: `HOM-${i + 100}` }));
    fixture.getDocument.mockResolvedValue({ body: body(rows), updatedAt: now.toISOString() });
    fixture.get.mockImplementation(async (ref: string) => ({ id: ref, identifier: ref, title: ref, status: "done" }));
    await render();
    expect(fixture.get).toHaveBeenCalledTimes(12);
    expect(host.querySelectorAll('[data-testid^="todo-open-"]')).toHaveLength(7);
    await act(async () => button("Show 13 more").click());
    expect(host.querySelectorAll('[data-testid^="todo-open-"]')).toHaveLength(20);
  });
});
