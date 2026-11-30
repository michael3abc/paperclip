// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CompanySidebarPreference, Project } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../lib/queryKeys";
import { useProjectOrder } from "./useProjectOrder";

const mockSidebarPreferencesApi = vi.hoisted(() => ({
  getProjectOrder: vi.fn(),
  updateProjectOrder: vi.fn(),
}));

vi.mock("../api/sidebarPreferences", () => ({
  sidebarPreferencesApi: mockSidebarPreferencesApi,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPANY = "company-1";
const USER = "user-1";
const projects = [{ id: "project-1" }, { id: "project-2" }, { id: "project-3" }] as Project[];
const key = queryKeys.sidebarPreferences.projectOrder(COMPANY, USER);

function stored(overrides: Partial<CompanySidebarPreference> = {}): CompanySidebarPreference {
  return {
    orderedIds: ["project-1", "project-2", "project-3"],
    updatedAt: "2026-11-08T00:00:00.000Z" as unknown as CompanySidebarPreference["updatedAt"],
    ...overrides,
  };
}

describe("useProjectOrder", () => {
  let root: Root;
  let host: HTMLDivElement;
  let client: QueryClient;
  let persistOrder: (ids: string[]) => void;
  function Harness() {
    persistOrder = useProjectOrder({ projects, companyId: COMPANY, userId: USER }).persistOrder;
    return null;
  }

  const cached = () => client.getQueryData<Partial<CompanySidebarPreference>>(key);

  async function flush() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  async function mount() {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    await flush();
  }

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    client.setQueryData(queryKeys.auth.session, { user: { id: USER } });
    mockSidebarPreferencesApi.getProjectOrder.mockReset().mockResolvedValue(stored());
    mockSidebarPreferencesApi.updateProjectOrder.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    host.remove();
  });

  it("optimistically updates order and replaces the cache with the server answer", async () => {
    let answer!: (value: CompanySidebarPreference) => void;
    mockSidebarPreferencesApi.updateProjectOrder.mockReturnValue(
      new Promise<CompanySidebarPreference>((resolve) => { answer = resolve; }),
    );
    await mount();
    const orderedIds = ["project-3", "project-1", "project-2"];
    await act(async () => { persistOrder(orderedIds); });
    expect(cached()?.orderedIds).toEqual(orderedIds);
    expect(mockSidebarPreferencesApi.updateProjectOrder).toHaveBeenCalledWith(COMPANY, { orderedIds });
    const response = stored({ orderedIds, updatedAt: null });
    await act(async () => { answer(response); });
    await flush();
    expect(cached()).toEqual(response);
  });

  it("keeps the optimistic order when the server refuses an update", async () => {
    mockSidebarPreferencesApi.updateProjectOrder.mockRejectedValue(new Error("write refused"));
    await mount();
    const orderedIds = ["project-2", "project-3", "project-1"];
    await act(async () => { persistOrder(orderedIds); });
    await flush();
    expect(mockSidebarPreferencesApi.updateProjectOrder).toHaveBeenCalledTimes(1);
    expect(cached()?.orderedIds).toEqual(orderedIds);
  });

  it("filters unknown projects and appends projects missing from the requested order", async () => {
    mockSidebarPreferencesApi.updateProjectOrder.mockReturnValue(new Promise(() => {}));
    await mount();
    await act(async () => { persistOrder(["unknown", "project-2"]); });
    expect(mockSidebarPreferencesApi.updateProjectOrder).toHaveBeenCalledWith(COMPANY, {
      orderedIds: ["project-2", "project-1", "project-3"],
    });
  });

  it("updates an unloaded cache without adding retired PM fields", async () => {
    mockSidebarPreferencesApi.getProjectOrder.mockReturnValue(new Promise(() => {}));
    mockSidebarPreferencesApi.updateProjectOrder.mockReturnValue(new Promise(() => {}));
    await mount();
    expect(cached()).toBeUndefined();
    const orderedIds = ["project-2", "project-1", "project-3"];
    await act(async () => { persistOrder(orderedIds); });
    expect(cached()).toEqual({ orderedIds, updatedAt: null });
  });
});
