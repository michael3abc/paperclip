// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { PROJECT_COLORS, type CompactIssue } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrbitTasks } from "./OrbitTasks";
import { orbitGroups, shortSubject } from "./tasks";
import { OrbitWorkspace, OrbitAppearanceButton } from "./OrbitWorkspace";

const state = vi.hoisted(() => ({ current: true, userId: "user-1", list: vi.fn(), create: vi.fn() }));
vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({ selectedCompany: { id: "home", issuePrefix: "HOM" } }),
}));
vi.mock("@/api/companies-query", () => ({ useAccountIdentity: () => state }));
vi.mock("@/api/issues", () => ({ issuesApi: { listCompact: state.list } }));
vi.mock("@/context/DialogContext", () => ({ useDialogActions: () => ({ openNewIssue: state.create }) }));

function task(id: string, status = "todo", companyId = "home", scope = "board") {
  return {
    id,
    companyId,
    identifier: "HOM-" + id,
    status,
    scope,
    title: "調整對話佈局，保留原本鍵盤操作",
  } as CompactIssue;
}

describe("Orbit recent tasks", () => {
  it("limits each status group independently without sorting the shared response", () => {
    const items = [
      task("1", "in_review"),
      task("2", "blocked"),
      task("3", "todo"),
      task("4", "in_progress"),
      task("5", "in_review"),
      task("6", "done"),
    ];
    expect(orbitGroups("home", items).map((g) => g.items.map((t) => t.id))).toEqual([
      ["4"],
      ["1", "2"],
      ["3"],
    ]);
    expect(items.map((t) => t.id)).toEqual(["1", "2", "3", "4", "5", "6"]);
  });
  it("excludes chats, channels and another company's rows", () => {
    expect(
      orbitGroups("home", [
        task("1", "todo", "other"),
        task("2", "todo", "home", "chat"),
        task("3", "in_progress", "home", "channel"),
      ]),
    ).toEqual([]);
  });
  it("keeps short prefixes and never cuts an emoji surrogate pair", () => {
    expect(shortSubject("部署，先備份")).toBe("部署，先備份");
    expect(shortSubject("修復側邊任務欄，維持其他操作")).toBe("修復側邊任務欄");
    expect(shortSubject("📋".repeat(38))).toBe("📋".repeat(27) + "…");
    expect(shortSubject("Fix  UI\nregression — details")).toBe("Fix UI regression");
  });
});

describe("Orbit account and native routes", () => {
  let div: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let client: QueryClient;
  beforeEach(() => {
    state.current = true;
    state.userId = "user-1";
    state.list.mockReset().mockResolvedValue([task("7")]);
    div = document.createElement("div");
    div.setAttribute("data-orbit", "");
    document.body.appendChild(div);
    root = createRoot(div);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    div.remove();
    localStorage.removeItem("paperclip.orbit.v1.user-1");
    localStorage.removeItem("paperclip.orbit.v1.user-2");
  });
  function render(represented?: ReadonlySet<string>, agentId = "alpha") {
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/HOM/chats"]}>
            <Routes>
              <Route path="/:companyPrefix/*" element={
                <OrbitWorkspace companyId="home">
                  <OrbitAppearanceButton />
                  <OrbitTasks companyId="home" agentId={agentId} represented={represented} />
                </OrbitWorkspace>
              } />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
  }
  it("keeps the wallpaper when setting an accent and isolates portal colors by account", () => {
    const key = "paperclip.orbit.v1.user-1";
    const previous = { wallpaper: "mist", shade: 39, blur: 12 };
    localStorage.setItem(key, JSON.stringify(previous));
    const html = document.documentElement;
    render();
    expect(div.dataset.wallpaper).toBe("mist");
    expect(html.style.getPropertyValue("--orbit-shade")).toBe("0.39");
    expect(html.dataset.orbitTone).toBe("lavender");
    act(() => div.querySelector<HTMLButtonElement>('[aria-label="更換背景"]')!.click());
    const mint = document.querySelector<HTMLButtonElement>('.orbit-settings button[data-orbit-tone="mint"]')!;
    act(() => mint.click());
    expect(mint.getAttribute("aria-pressed")).toBe("true");
    expect(html.dataset.orbitTone).toBe("mint");
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ ...previous, accent: "mint" });
    state.current = false;
    render();
    expect(html.dataset.orbitTone).toBeUndefined();
    expect(html.style.getPropertyValue("--orbit-glass-blur")).toBe("");
    expect(html.style.getPropertyValue("--orbit-shade")).toBe("");
    state.userId = "user-2";
    state.current = true;
    render();
    expect(html.dataset.orbitTone).toBe("lavender");
    state.userId = "user-1";
    render();
    expect(html.dataset.orbitTone).toBe("mint");
    expect(html.style.getPropertyValue("--orbit-glass-blur")).toBe("12px");
  });

  it("rejects invalid stored colors and resets a custom accent with the background", () => {
    const key = "paperclip.orbit.v1.user-1";
    localStorage.setItem(key, JSON.stringify({ wallpaper: "plain", shade: 41, blur: 9, accent: "url(bad)" }));
    render();
    const html = document.documentElement;
    expect(div.dataset.wallpaper).toBe("plain");
    expect(html.dataset.orbitTone).toBe("lavender");
    act(() => div.querySelector<HTMLButtonElement>('[aria-label="更換背景"]')!.click());
    const accent = PROJECT_COLORS[0];
    const color = document.querySelector<HTMLInputElement>('.orbit-settings input[type="color"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(color, accent);
      color.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(html.style.getPropertyValue("--orbit-custom")).toBe(accent);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
      wallpaper: "plain", shade: 41, blur: 9, accent,
    });
    const reset = [...document.querySelectorAll<HTMLButtonElement>(".orbit-settings button")]
      .find(button => button.textContent === "還原預設")!;
    act(() => reset.click());
    expect(html.style.getPropertyValue("--orbit-custom")).toBe("");
    expect(html.dataset.orbitTone).toBe("lavender");
    expect(div.dataset.wallpaper).toBe("orbit");
  });

  it("requests only scoped rows, keeps the full subject and uses the existing new-task dialog", async () => {
    render();
    await vi.waitFor(() => expect(div.querySelector(".orbit-item")).not.toBeNull());
    expect(state.list).toHaveBeenCalledWith(
      "home",
      expect.objectContaining({
        projection: "rows",
        participantAgentId: "alpha",
        limit: 48,
        status: "in_progress,in_review,blocked,todo",
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const link = div.querySelector<HTMLAnchorElement>(".orbit-item")!;
    expect(link.pathname).toBe("/HOM/issues/HOM-7");
    expect(link.title).toBe(task("7").title);
    expect(link.textContent).not.toContain("保留原本");
    div.querySelector<HTMLButtonElement>('[aria-label="新增任務"]')!.click();
    expect(state.create).toHaveBeenCalledWith({ assigneeAgentId: "alpha" });
    expect(div.querySelector<HTMLAnchorElement>(".orbit-all")?.search).toBe("?participantAgentId=alpha");
  });
  it("switches lists without carrying cached titles into another agent or accepting late replies", async () => {
    let finishAlpha!: (rows: CompactIssue[]) => void;
    state.list.mockImplementation((_company, filters) => {
      if (filters.participantAgentId === "alpha") {
        return new Promise<CompactIssue[]>(resolve => { finishAlpha = resolve; });
      }
      return Promise.resolve(filters.participantAgentId === "beta" ? [task("20")] : []);
    });
    render();
    await vi.waitFor(() => expect(state.list).toHaveBeenCalledTimes(1));
    render(undefined, "beta");
    await vi.waitFor(() => expect(div.textContent).toContain("HOM-20"));
    await act(async () => finishAlpha([task("10")]));
    expect(div.textContent).not.toContain("HOM-10");
    expect(div.querySelector<HTMLAnchorElement>(".orbit-all")?.search).toBe("?participantAgentId=beta");
    render(undefined, "gamma");
    expect(div.textContent).not.toContain("HOM-20");
    await vi.waitFor(() => expect(div.textContent).toContain("目前沒有待辦任務"));
    render(undefined, "beta");
    expect(div.textContent).toContain("HOM-20");
    expect(state.list).toHaveBeenCalledTimes(3);
  });
  it("never displays prior account titles or settings while identity is invalidated", async () => {
    render();
    await vi.waitFor(() => expect(div.textContent).toContain("HOM-7"));
    state.current = false;
    render();
    expect(div.textContent).not.toContain("HOM-7");
    expect(div.querySelector('[aria-label="更換背景"]')).toBeNull();
    state.userId = "user-2";
    state.current = true;
    state.list.mockResolvedValue([]);
    render();
    await vi.waitFor(() => expect(div.textContent).toContain("目前沒有待辦任務"));
    expect(state.list).toHaveBeenCalledTimes(2);
  });
  it("removes handoff and TODO duplicates before limiting the remaining group", async () => {
    state.list.mockResolvedValue([task("1"), task("2"), task("3"), task("4")]);
    render(new Set(["1", "HOM-2"]));
    await vi.waitFor(() => expect(div.textContent).toContain("HOM-4"));
    expect([...div.querySelectorAll(".orbit-item small")].map(el => el.textContent)).toEqual(["HOM-3", "HOM-4"]);
    expect(div.querySelector("aside")).toBeNull();
  });
  it("exposes a retry when the list fails instead of claiming an empty queue", async () => {
    state.list.mockRejectedValueOnce(new Error("offline"));
    render();
    await vi.waitFor(() => expect(div.textContent).toContain("重試"));
    act(() => div.querySelector<HTMLButtonElement>(".orbit-list button")!.click());
    await vi.waitFor(() => expect(div.textContent).toContain("HOM-7"));
  });
});
