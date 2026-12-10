// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { TaskBrowserAgentProfile } from "@paperclipai/shared";
import { accessApi } from "../api/access";
import { taskBrowserApi } from "../api/task-browser";
import { queryKeys } from "../lib/queryKeys";
import { TaskBrowserProfileSettings } from "./TaskBrowserProfileSettings";

it("shows board profile choices and saves host, ordered profiles and temporary-only as distinct values", async () => {
  const companyId = "company-fixture";
  const choices = [{ profile: "owner-chrome", chromeProfile: "Profile 2", label: "suo" }, { profile: "inanalysis", label: "inanalysis" }];
  const client = new QueryClient();
  const board = { user: null, userId: "board", companyIds: [companyId], source: "session", keyId: null, isInstanceAdmin: false };
  client.setQueryDefaults(queryKeys.access.currentBoardAccess, { staleTime: Infinity });
  client.setQueryDefaults(["task-browser", "profile-choices", companyId], { staleTime: Infinity });
  client.setQueryData(queryKeys.access.currentBoardAccess, board);
  client.setQueryData(["task-browser", "profile-choices", companyId], { profiles: choices });
  const discovery = vi.spyOn(taskBrowserApi, "profiles");
  const boardAccess = vi.spyOn(accessApi, "getCurrentBoardAccess");
  const saved = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Editor() {
    const [value, setValue] = useState<TaskBrowserAgentProfile[]>();
    return <TaskBrowserProfileSettings companyId={companyId} value={value} onChange={value => {
      saved(value); setValue(value);
    }} />;
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Editor /></QueryClientProvider>));
    const select = container.querySelector("select")!;
    expect(select.selectedOptions[0]?.textContent).toBe("沿用主機預設");
    expect([...select.options].map(option => option.textContent)).toContain("owner-chrome · suo");
    const pick = (value: string) => act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await pick("owner-chrome/Profile 2");
    await pick("inanalysis");
    expect(saved).toHaveBeenLastCalledWith([{ profile: "owner-chrome", chromeProfile: "Profile 2" }, { profile: "inanalysis" }]);
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="移除 owner-chrome · suo"]')!.click());
    expect(saved).toHaveBeenLastCalledWith([{ profile: "inanalysis" }]);
    await pick(":temporary");
    expect(saved).toHaveBeenLastCalledWith([]);
    await pick("");
    expect(saved).toHaveBeenLastCalledWith(undefined);
    await act(async () => client.setQueryData(queryKeys.access.currentBoardAccess, { ...board, companyIds: [] }));
    await vi.waitFor(() => expect(container.querySelector("select")).toBeNull());
    expect(discovery).not.toHaveBeenCalled();
    expect(boardAccess).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove(); client.clear(); discovery.mockRestore(); boardAccess.mockRestore();
  }
});
