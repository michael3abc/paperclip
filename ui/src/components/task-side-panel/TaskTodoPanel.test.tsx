// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api/client";
import { TaskTodoPanel, type TodoPanelSections } from "./TaskTodoPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({ getDocument: vi.fn(), get: vi.fn(), addComment: vi.fn() }));
vi.mock("@/api/issues", () => ({ issuesApi: { getDocument: mocks.getDocument, get: mocks.get, addComment: mocks.addComment } }));
vi.mock("@/lib/router", () => ({
  Link: ({ to, children, disableIssueQuicklook, ...rest }: { to: string; children: ReactNode; disableIssueQuicklook?: boolean }) =>
    <a href={to} data-quicklook={disableIssueQuicklook ? "off" : "on"} {...rest}>{children}</a>,
}));
vi.mock("@/components/MarkdownBody", () => ({ MarkdownBody: ({ children }: { children: ReactNode }) => <div data-testid="markdown">{children}</div> }));

const NOW = new Date("2026-11-19T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const line = (value: unknown) => JSON.stringify(value);
function todoBody(items: unknown[]) {
  return [line({ type: "todo", v: 1, goal: "回答論文兩個主問題", stop: "配方定案", nextId: 12 }), ...items.map(line)].join("\n") + "\n";
}
const ITEMS = [
  { id: 3, text: "[HOM-389](/HOM/issues/HOM-389) aux 出來後照分岔表執行", status: "open", task: "HOM-389" },
  { id: 4, text: "整併紀錄", status: "open" },
  { id: 6, text: "跑 SAM-on／off 配對", status: "open", task: "HOM-390" },
  { id: 9, text: "確認是否對外投稿", status: "open", owner: true },
  { id: 2, text: "深度清理", status: "done", note: "釋放 746 GiB", closedAt: ago(20) },
  { id: 5, text: "舊方向", status: "cancelled", closedAt: ago(90) },
  { id: 1, text: "很久以前完成", status: "done", closedAt: ago(8 * 60) },
];

let root: Root | undefined;
let container: HTMLDivElement;
let client: QueryClient;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW);
  mocks.get.mockImplementation(async (reference: string) => reference === "HOM-389"
    ? { id: "task-389", identifier: "HOM-389", title: "RL and aux", status: "in_progress" }
    : { id: "task-390", identifier: "HOM-390", title: "Pairing", status: "done" });
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  container?.remove(); root = undefined; vi.clearAllMocks(); vi.useRealTimers();
});
// The conversation Tasks tab lays the sections out; here each waiting item keeps the task it waits on.
const renderAll = (sections: TodoPanelSections) => <>
  {sections.notice}{sections.needsYou}
  {sections.workingItems.map(({ item, task, details }) => (
    <div key={item.id} data-testid={`working-item-${item.id}`} data-task={task.identifier} data-status={task.status}>{details}</div>
  ))}
  {sections.todo}{sections.finished}
</>;
// The document loads first, then the linked tasks: let a few macrotasks pass.
const settle = () => act(async () => { for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
async function render() {
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root!.render(<QueryClientProvider client={client}><TaskTodoPanel issue={{ id: "chat-1" }} renderSections={renderAll} /></QueryClientProvider>); });
  await settle();
}
const text = (selector: string) => container.querySelector(selector)?.textContent ?? "";
const button = (label: string, within: ParentNode = container) => Array.from(within.querySelectorAll("button")).find((node) => node.textContent?.trim() === label);

describe("TaskTodoPanel", () => {
  it("shows what needs the Owner, the open items with live task status and recent results, but not the goal", async () => {
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", body: todoBody(ITEMS), updatedAt: ago(5) });
    await render();
    expect(mocks.getDocument).toHaveBeenCalledWith("chat-1", "todo");
    // The goal stays in the document for the agent; the Tasks tab does not show it (Owner 2026-12-09).
    expect(container.querySelector('[aria-label="Goal"]')).toBeNull();
    expect(container.querySelector('[data-testid="todo-progress"]')).toBeNull();
    expect(container.textContent).not.toContain("回答論文兩個主問題");
    expect(text('[data-testid="todo-owner"]')).toContain("確認是否對外投稿");
    // The item whose task is still running moves to WORKING with that task; the first one without a running task is next.
    expect(container.querySelector('[data-testid="todo-open-3"]')).toBeNull();
    expect(container.querySelector('[data-testid="working-item-3"]')?.getAttribute("data-task")).toBe("HOM-389");
    expect(container.querySelector('[data-testid="working-item-3"]')?.getAttribute("data-status")).toBe("in_progress");
    expect(container.querySelector('[data-testid="todo-open-4"]')?.getAttribute("data-state")).toBe("next");
    expect(container.querySelector('[data-testid="todo-open-6"]')?.getAttribute("data-state")).toBe("queued");
    expect(text('[aria-label="To do"] h3')).toBe("TODO2");
    // Item text goes to the app's markdown renderer unchanged, so links and task identifiers in it are clickable.
    expect(text('[data-testid="todo-working-3"] [data-testid="markdown"]')).toBe("[HOM-389](/HOM/issues/HOM-389) aux 出來後照分岔表執行");
    expect(text('[data-testid="todo-finished-2"]')).toContain("釋放 746 GiB");
    // The text of item 3 already names HOM-389 (that mention is the link), so there is no extra chip. Item 6 does not
    // name its task: it gets a chip that opens like a row of the Tasks list, in a new tab without a hover preview.
    expect(container.querySelector('[data-testid="todo-working-3"] a')).toBeNull();
    const chip = container.querySelector('[data-testid="todo-open-6"] a');
    expect(chip?.getAttribute("href")).toBe("/issues/HOM-390");
    expect(chip?.getAttribute("target")).toBe("_blank");
    expect(chip?.getAttribute("data-quicklook")).toBe("off");
    expect(text('[data-testid="todo-open-4"]')).toContain("Next");
    // Markers are the task-list status glyphs: the linked task's own status, a plain to-do without one.
    const glyph = (testId: string) => container.querySelector(`[data-testid="${testId}"] svg[role="img"]`)?.getAttribute("aria-label");
    expect(glyph("todo-open-4")).toBe("Todo");
    // Its task is done, but the item itself is still open: a plain to-do, with the task's status on the chip.
    expect(glyph("todo-open-6")).toBe("Todo");
    expect(text('[data-testid="todo-open-6"]')).toContain("done");
    expect(glyph("todo-finished-2")).toBe("Done");
    expect(glyph("todo-finished-5")).toBe("Cancelled");
    // Finished: only the two within six hours are shown; the eight-hour-old one stays in the document (Owner 2026-12-09).
    expect(Array.from(container.querySelectorAll('[data-testid="todo-recent"] li')).map((node) => node.getAttribute("data-testid")))
      .toEqual(["todo-finished-2", "todo-finished-5"]);
    expect(text('[data-testid="todo-finished-2"]')).toContain("釋放 746 GiB");
    expect(container.querySelector('[data-testid="todo-finished-1"]')).toBeNull();
    expect(container.querySelector('[data-testid="todo-earlier"]')).toBeNull();
    expect(container.textContent).not.toContain("finished earlier");
  });

  it("asks the agent to cancel an item through a comment, after a confirmation", async () => {
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", body: todoBody(ITEMS), updatedAt: ago(5) });
    mocks.addComment.mockResolvedValue({ id: "comment-1" });
    await render();
    const row = container.querySelector('[data-testid="todo-working-3"]')!;
    await act(async () => button("Cancel", row)!.click());
    expect(mocks.addComment).not.toHaveBeenCalled();
    expect(text('[aria-label="Cancel item 3"]')).toContain("It stops HOM-389 behind it");
    await act(async () => button("Keep", row)!.click());
    expect(container.querySelector('[aria-label="Cancel item 3"]')).toBeNull();
    await act(async () => button("Cancel", row)!.click());
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await act(async () => button("Cancel item", row)!.click());
    await settle();
    expect(mocks.addComment).toHaveBeenCalledTimes(1);
    // A Chat conversation accepts a message only with a clientRequestId (HTTP 422 otherwise).
    expect(mocks.addComment).toHaveBeenCalledWith("chat-1", "取消 TODO #3：「HOM-389 aux 出來後照分岔表執行」。請停掉這一項背後的 task 與 job，執行 `todo cancel 3`，然後繼續其他項目。",
      undefined, undefined, undefined, expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["issues", "comments", "chat-1"] });
    expect(row.textContent).toContain("Cancel requested");
    expect(button("Cancel", row)).toBeUndefined();
    // Owner matters have no cancel action.
    expect(button("Cancel", container.querySelector('[data-testid="todo-owner"]')!)).toBeUndefined();
  });

  it("keeps the confirmation open when the request fails", async () => {
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", body: todoBody(ITEMS), updatedAt: ago(5) });
    mocks.addComment.mockRejectedValue(new Error("offline"));
    await render();
    const row = container.querySelector('[data-testid="todo-open-4"]')!;
    await act(async () => button("Cancel", row)!.click());
    await act(async () => button("Cancel item", row)!.click());
    await settle();
    expect(row.textContent).toContain("Could not send the request");
    expect(row.textContent).not.toContain("Cancel requested");
    // A retry reuses the same request id, so a request that did arrive is not posted twice.
    mocks.addComment.mockResolvedValue({ id: "comment-2" });
    await act(async () => button("Cancel item", row)!.click());
    await settle();
    expect(mocks.addComment).toHaveBeenCalledTimes(2);
    expect(mocks.addComment.mock.calls[1]![5]).toBe(mocks.addComment.mock.calls[0]![5]);
    expect(mocks.addComment.mock.calls[0]![5]).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.textContent).toContain("Cancel requested");
  });

  const typeInto = async (field: HTMLTextAreaElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("stages Needs-you answers per item and sends them all with one Submit (one comment)", async () => {
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", updatedAt: ago(5), body: todoBody([
      ...ITEMS,
      { id: 10, text: "提供 API 金鑰給 104", status: "open", owner: true },
      { id: 11, text: "選配方", status: "open", owner: true, options: ["配方 A", "配方 B"] },
    ]) });
    mocks.addComment.mockResolvedValue({ id: "comment-3" });
    await render();
    const submit = () => button("Submit answers", container) ?? Array.from(container.querySelectorAll("button")).find((node) => /^Submit \d/.test(node.textContent ?? ""))!;
    expect(button("Submit answers")!.disabled).toBe(true);

    const approveRow = container.querySelector('[data-testid="todo-owner-9"]')!;
    await act(async () => button("Approve", approveRow)!.click());
    expect(mocks.addComment).not.toHaveBeenCalled();
    expect(button("Approve", approveRow)!.getAttribute("aria-pressed")).toBe("true");

    const noteRow = container.querySelector('[data-testid="todo-owner-10"]')!;
    await act(async () => button("Note", noteRow)!.click());
    await typeInto(noteRow.querySelector("textarea")!, "  金鑰已放進 vault，名稱 job104  ");

    const choiceRow = container.querySelector('[data-testid="todo-owner-11"]')!;
    expect(button("Approve", choiceRow)).toBeUndefined();
    await act(async () => button("配方 B", choiceRow)!.click());
    expect(submit().textContent).toBe("Submit 3 answers");
    expect(mocks.addComment).not.toHaveBeenCalled();

    await act(async () => submit().click());
    await settle();
    expect(mocks.addComment).toHaveBeenCalledTimes(1);
    const body = mocks.addComment.mock.calls[0]![1] as string;
    expect(body).toContain("回覆 3 項 TODO（Needs you），逐項處理");
    expect(body).toContain("TODO #9（Needs you）：同意／已完成。「確認是否對外投稿」。");
    expect(body).toContain("回覆 TODO #10（Needs you）「提供 API 金鑰給 104」：\n\n金鑰已放進 vault，名稱 job104\n\n請依此處理這一項");
    expect(body).toContain("回覆 TODO #11（Needs you）「選配方」：選擇「配方 B」。");
    expect(mocks.addComment.mock.calls[0]![5]).toMatch(/^[0-9a-f-]{36}$/);
    for (const id of [9, 10, 11]) expect(text(`[data-testid="todo-owner-${id}"]`)).toContain("Answered");
    expect(container.querySelector('[data-testid="todo-owner-submit"]')).toBeNull();
  });

  it("sends a single approval with the original wording and a decline with its own", async () => {
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", body: todoBody(ITEMS), updatedAt: ago(5) });
    mocks.addComment.mockResolvedValue({ id: "comment-5" });
    await render();
    const row = container.querySelector('[data-testid="todo-owner-9"]')!;
    await act(async () => button("Approve", row)!.click());
    await act(async () => button("Submit 1 answer")!.click());
    await settle();
    expect(mocks.addComment.mock.calls[0]![1]).toBe(
      "TODO #9（Needs you）：同意／已完成。「確認是否對外投稿」。請確認現況後照這項繼續，完成後執行 `todo check 9 --note …`，不必再問我。");
  });

  it("keeps staged answers when sending fails and retries with the same request id", async () => {
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", body: todoBody(ITEMS), updatedAt: ago(5) });
    mocks.addComment.mockRejectedValue(new Error("offline"));
    await render();
    const row = container.querySelector('[data-testid="todo-owner-9"]')!;
    await act(async () => button("Decline", row)!.click());
    await act(async () => button("Submit 1 answer")!.click());
    await settle();
    expect(text('[data-testid="todo-owner-submit"]')).toContain("Could not send");
    expect(button("Decline", row)!.getAttribute("aria-pressed")).toBe("true");
    mocks.addComment.mockResolvedValue({ id: "comment-4" });
    await act(async () => button("Submit 1 answer")!.click());
    await settle();
    expect(mocks.addComment).toHaveBeenCalledTimes(2);
    expect(mocks.addComment.mock.calls[1]![5]).toBe(mocks.addComment.mock.calls[0]![5]);
    expect(mocks.addComment.mock.calls[1]![1]).toContain("不同意，先不要照這項做");
    expect(row.textContent).toContain("Answered");
  });

  it("does not treat an item that names this conversation itself as waiting on a task", async () => {
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", updatedAt: ago(1),
      body: todoBody([{ id: 14, text: "附 v3 到 HOM-265 並說明", status: "open", task: "HOM-265" }, { id: 15, text: "下一步", status: "open" }]) });
    await act(async () => { root?.unmount(); });
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => { root!.render(<QueryClientProvider client={client}><TaskTodoPanel issue={{ id: "chat-1", identifier: "HOM-265" }} renderSections={renderAll} /></QueryClientProvider>); });
    await settle();
    expect(mocks.get).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="todo-open-14"]')?.getAttribute("data-state")).toBe("next");
    expect(container.querySelector('[data-testid="todo-open-14"] a')).toBeNull();
  });

  it("does not borrow the status of a task an item only mentions in passing", async () => {
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", updatedAt: ago(1),
      body: todoBody([{ id: 8, text: "SAM-on/off：只有 HOM-389 過關時才重跑", status: "open", task: "HOM-389" }, { id: 9, text: "下一步", status: "open" }]) });
    await render();
    expect(mocks.get).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="todo-open-8"]')?.getAttribute("data-state")).toBe("next");
    expect(container.querySelector('[data-testid="todo-open-8"] svg[role="img"]')?.getAttribute("aria-label")).toBe("Todo");
  });

  it("moves an item to WORKING while its task is in progress, also while its worker waits for a re-check", async () => {
    mocks.get.mockResolvedValue({ id: "task-389", identifier: "HOM-389", title: "RL and aux", status: "in_progress", displayStatus: "monitoring" });
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", updatedAt: ago(1),
      body: todoBody([{ id: 7, text: "HOM-389：DPO 結果出來後判定", status: "open", task: "HOM-389" }]) });
    await render();
    expect(container.querySelector('[data-testid="todo-open-7"]')).toBeNull();
    expect(container.querySelector('[data-testid="working-item-7"]')?.getAttribute("data-status")).toBe("in_progress");
    expect(text('[aria-label="To do"]')).toContain("Nothing open");
  });

  it("folds a long list and has plain empty states", async () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ id: index + 1, text: `step ${index + 1}`, status: "open" }));
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", body: todoBody(many), updatedAt: ago(1) });
    await render();
    expect(container.querySelectorAll('[data-testid^="todo-open-"]')).toHaveLength(7);
    await act(async () => button("Show 3 more")!.click());
    expect(container.querySelectorAll('[data-testid^="todo-open-"]')).toHaveLength(10);
    expect(container.querySelector('[data-testid="todo-recent"]')).toBeNull();
    expect(container.querySelector('[data-testid="todo-owner"]')).toBeNull();
  });

  it("renders nothing when there is no TODO, and shows an earlier text TODO as text", async () => {
    mocks.getDocument.mockRejectedValue(new ApiError("Not found", 404, null));
    await render();
    expect(container.querySelector('[data-testid="todo-empty"]')).toBeNull();
    expect(container.textContent).toBe("");
    await act(async () => root!.unmount()); container.remove(); root = undefined;
    mocks.getDocument.mockResolvedValue({ id: "doc", key: "todo", body: "# 目標\n- [ ] 舊格式", updatedAt: ago(1) });
    await render();
    expect(text('[data-testid="todo-legacy"]')).toContain("earlier text format");
    expect(text('[data-testid="markdown"]')).toContain("舊格式");
  });
});
