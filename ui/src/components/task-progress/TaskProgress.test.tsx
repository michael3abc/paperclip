// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseProgressDocument, type IssueProgressResponse } from "@paperclipai/shared";
import { useIssueProgress } from "@/hooks/useIssueProgress";
import { queryKeys } from "@/lib/queryKeys";
import { TaskProgressDock } from "./TaskProgressDock";
import { TaskProgressPanel } from "./TaskProgressPanel";
import { progressEta, progressNumber } from "./progress-display";

const mocks = vi.hoisted(() => ({ getProgress: vi.fn() }));
vi.mock("@/api/issues", () => ({ issuesApi: { getProgress: mocks.getProgress } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const at = Date.parse("2026-11-30T11:00:00Z");
function response(states = ["running", "done", "failed"]): IssueProgressResponse {
  const tracks = parseProgressDocument([{ type: "progress", v: 1 }, ...states.map((state, i) => ({ id: `x${i}`, label: `Job ${i}`, state, current: 12, total: 40,
    watch: { host: "local", path: "/tmp/train.log", parser: "tqdm" } }))].map(x => JSON.stringify(x)).join("\n"))!.tracks;
  return { issueId: "issue", exists: true, revisionId: "revision", title: "Stage 2", updatedAt: new Date(at).toISOString(), invalidLines: 0,
    tracks: tracks.map(track => ({ ...track, live: { current: 12, total: 40, percent: 30, etaAt: new Date(at + 80 * 60000).toISOString(), etaSource: "parser", observedAt: new Date(at).toISOString(), sourceUpdatedAt: new Date(at - 16 * 60000).toISOString(), stale: true, staleForMinutes: 16, state: track.state, next: "Scene 13", note: "loss 0.41", error: track.state === "failed" ? { code: "path_rejected" } : null } })) };
}
let root: Root; let container: HTMLDivElement; let client: QueryClient;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(at); vi.clearAllMocks();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  focusManager.setFocused(true);
  mocks.getProgress.mockResolvedValue(response());
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); focusManager.setFocused(undefined); vi.useRealTimers(); });
async function advance(ms = 1) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function render(node: React.ReactNode) { await act(async () => { root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>); }); await advance(); }
function Probe({ ref = "HOM-123" }: { ref?: string }) { const query = useIssueProgress(ref); return <span>{query.data?.tracks.length ?? "loading"}</span>; }

describe("progress query", () => {
  it("shares the document key and refreshes only visible running watches", async () => {
    await render(<Probe />);
    expect(mocks.getProgress).toHaveBeenCalledWith("HOM-123");
    expect(client.getQueryData([...queryKeys.issues.documents("HOM-123"), "progress"])).toBeDefined();
    await advance(15000); expect(mocks.getProgress).toHaveBeenCalledTimes(2);
    await act(async () => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
    await advance(30000); expect(mocks.getProgress).toHaveBeenCalledTimes(2);
    mocks.getProgress.mockResolvedValue(response(["done"]));
    await act(async () => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); await client.invalidateQueries({ queryKey: queryKeys.issues.documents("HOM-123") }); });
    await advance(); const settled = mocks.getProgress.mock.calls.length;
    await advance(30000); expect(mocks.getProgress).toHaveBeenCalledTimes(settled);
  });
  it("starts watching when a document live invalidation adds a running track and stops without watch", async () => {
    mocks.getProgress.mockResolvedValue({ ...response([]), exists: false });
    await render(<Probe />); await advance(15000); expect(mocks.getProgress).toHaveBeenCalledTimes(1);
    mocks.getProgress.mockResolvedValue(response(["running"]));
    await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.issues.documents("HOM-123") }); });
    await advance(15000); expect(mocks.getProgress).toHaveBeenCalledTimes(3);
    const declared = response(["running"]); delete declared.tracks[0]!.watch;
    mocks.getProgress.mockResolvedValue(declared);
    await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.issues.documents("HOM-123") }); });
    await advance(); const calls = mocks.getProgress.mock.calls.length;
    await advance(30000); expect(mocks.getProgress).toHaveBeenCalledTimes(calls);
  });
  it("does not query draft conversations or retry endpoint errors", async () => {
    await render(<Probe ref="chat:draft" />); expect(mocks.getProgress).not.toHaveBeenCalled();
    mocks.getProgress.mockRejectedValue(new Error("unavailable"));
    await render(<Probe ref="HOM-123" />); await advance(30000);
    expect(mocks.getProgress).toHaveBeenCalledTimes(1);
  });
});

describe("progress surfaces", () => {
  it.each([40, 41])("keeps a running source at %i/40 visible in the panel while awaiting agent confirmation", async current => {
    const data = response(["running"]);
    data.tracks[0]!.live = { ...data.tracks[0]!.live, current, percent: 100 };
    mocks.getProgress.mockResolvedValue(data);
    await render(<TaskProgressPanel issueRef="issue" />);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(`Source finished (${current}/40) · waiting for the agent to confirm`);
    expect(container.textContent).toContain("running");
    expect(container.textContent).not.toContain("No updates");
    expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
  });
  it.each([40, 41])("shows a running source at %i/40 as awaiting the agent in the dock and expanded card", async current => {
    const data = response(["running"]);
    data.tracks[0]!.live = { ...data.tracks[0]!.live, current, percent: 100 };
    mocks.getProgress.mockResolvedValue(data);
    await render(<TaskProgressDock issueRef="issue" />);
    expect(container.textContent).toContain("1 active · Job 0 100%");
    expect(container.textContent).toContain(" · Source finished, awaiting agent");
    expect(container.textContent).not.toContain("Stale");
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click(); });
    expect(container.querySelector('[role="status"]')?.textContent).toBe(`Source finished (${current}/40) · waiting for the agent to confirm`);
    expect(container.textContent).not.toContain("No updates");
  });
  it("renders unfinished states, percentage, ETA, source, next, note, stale and understandable errors", async () => {
    await render(<TaskProgressPanel issueRef="issue" />);
    expect(container.textContent).toContain("Stage 2"); expect(container.textContent).toContain("running"); expect(container.textContent).toContain("failed");
    expect(container.textContent).not.toContain("Job 1"); expect(container.textContent).toContain("1 finished track hidden.");
    expect(container.textContent).toContain("12/40"); expect(container.textContent).toContain("30%"); expect(container.textContent).toContain("ETA 1h 20m");
    expect(container.textContent).toContain("Scene 13"); expect(container.textContent).toContain("loss 0.41"); expect(container.textContent).toContain("local");
    expect(container.textContent).toContain("No updates for 16 minutes"); expect(container.querySelector('[role="alert"]')?.textContent).toContain("Source path is not allowed");
    expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(2);
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("30");
  });
  it("hides finished tracks: declared done and a waiting round at its total; keeps failed, waiting and running at 100%", async () => {
    const data = response(["running", "queued", "queued", "failed", "done", "paused"]);
    for (const index of [0, 1, 5]) data.tracks[index]!.live = { ...data.tracks[index]!.live, current: 40, percent: 100 };
    mocks.getProgress.mockResolvedValue(data);
    await render(<TaskProgressPanel issueRef="issue" />);
    const labels = Array.from(container.querySelectorAll("section")).map(section => section.getAttribute("aria-label"));
    expect(labels).toEqual(["Job 0", "Job 2", "Job 3"]);
    expect(container.textContent).toContain("3 finished tracks hidden.");
    await act(async () => root.unmount()); root = createRoot(container);
    await render(<TaskProgressDock issueRef="issue" />);
    expect(container.textContent).toContain("2 active · Job 0 100%");
  });
  it("hides the live-work panel when every track is finished and does not repeat the hidden count there", async () => {
    mocks.getProgress.mockResolvedValue(response(["done"]));
    await render(<TaskProgressPanel issueRef="issue" hideEmpty />);
    expect(container.querySelector('[data-testid="progress-panel"]')).toBeNull();
    mocks.getProgress.mockResolvedValue(response(["running", "done"]));
    await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.issues.documents("issue") }); }); await advance();
    expect(container.querySelectorAll("section")).toHaveLength(1); expect(container.textContent).not.toContain("hidden");
  });
  it("shows the conversation empty state only after progress loads and hides it for live tracks or errors", async () => {
    mocks.getProgress.mockResolvedValue(response([]));
    await render(<TaskProgressPanel issueRef="issue" hideEmpty emptyContent={<p>Nothing running right now.</p>} />);
    expect(container.textContent).toBe("Nothing running right now.");
    expect(mocks.getProgress).toHaveBeenCalledTimes(1);
    mocks.getProgress.mockResolvedValue(response(["running"]));
    await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.issues.documents("issue") }); }); await advance();
    expect(container.textContent).not.toContain("Nothing running");
    expect(container.querySelector('[data-testid="progress-panel"]')).not.toBeNull();
    mocks.getProgress.mockRejectedValue(new Error("Denied"));
    await act(async () => { await client.resetQueries({ queryKey: queryKeys.issues.documents("issue") }); }); await advance();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not load progress");
    expect(container.textContent).not.toContain("Nothing running");
  });
  it("keeps the dock collapsed, opens Progress, expands active tracks and hides terminal tracks", async () => {
    const open = vi.fn(); await render(<TaskProgressDock issueRef="issue" onOpenProgress={open} />);
    expect(container.textContent).toContain(" · Stale");
    expect(container.textContent).not.toContain("Source finished");
    expect(container.textContent).toContain("1 active"); expect(container.querySelector('[role="progressbar"]')).toBeNull();
    expect(container.querySelector("button[aria-expanded] svg.lucide-chevron-up")).not.toBeNull();
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click(); });
    expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(container.querySelector("button[aria-expanded] svg.lucide-chevron-down")).not.toBeNull();
    await act(async () => { Array.from(container.querySelectorAll("button")).find(button => button.textContent === "Progress")!.click(); });
    expect(open).toHaveBeenCalledTimes(1);
    await act(async () => client.setQueryData([...queryKeys.issues.documents("issue"), "progress"], response(["done", "failed"])));
    await advance();
    expect(container.querySelector('[data-testid="progress-dock"]')).toBeNull();
  });
  it("updates relative ETA and staleness locally each minute without querying declared-only tracks", async () => {
    const data = response(["running"]); delete data.tracks[0]!.watch;
    mocks.getProgress.mockResolvedValue(data);
    await render(<TaskProgressPanel issueRef="issue" />);
    await advance(60000);
    expect(container.textContent).toContain("ETA 1h 19m"); expect(container.textContent).toContain("No updates for 17 minutes");
    expect(mocks.getProgress).toHaveBeenCalledTimes(1);
  });
  it("surfaces endpoint failure and renders an explicit empty panel", async () => {
    mocks.getProgress.mockRejectedValue(new Error("Denied")); await render(<TaskProgressPanel issueRef="issue" />);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not load progress");
    mocks.getProgress.mockResolvedValue({ ...response([]), exists: false });
    await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.issues.documents("issue") }); }); await advance();
    expect(container.textContent).toContain("No progress tracks declared");
  });
});

describe("progress display values", () => {
  it("rounds fractional tqdm epochs and names days and the date for multi-day ETAs", () => {
    expect(progressNumber(2.0000000000000835)).toBe("2"); expect(progressNumber(1.9966307277628867)).toBe("2");
    expect(progressNumber(0.125)).toMatch(/^0[.,]13$/); expect(progressNumber(12000)).toBe("12000"); expect(progressNumber(null)).toBe("—");
    const later = progressEta(new Date(at + (24 * 60 + 33) * 60000).toISOString(), at)!;
    expect(later.startsWith("1d 0h 33m (")).toBe(true);
    expect(later).toContain(new Date(at + (24 * 60 + 33) * 60000).toLocaleString([], { month: "numeric", day: "numeric" }).split(/[ ,]/)[0]);
    expect(progressEta(new Date(at + 80 * 60000).toISOString(), at)).toBe(`1h 20m (${new Date(at + 80 * 60000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`);
  });
});
