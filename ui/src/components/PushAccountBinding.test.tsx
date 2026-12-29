// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PushAccountBinding } from "./PushAccountBinding";

const fixture = vi.hoisted(() => ({
  company: "one", reconcile: vi.fn(async () => {}), refresh: vi.fn(async () => {}),
}));
vi.mock("../api/companies-query", () => ({ useAccountIdentity: () => ({ userId: "alice", settled: true }) }));
vi.mock("../context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: fixture.company }) }));
vi.mock("../lib/web-push", () => ({ reconcilePushAccount: fixture.reconcile, refreshPushBinding: fixture.refresh }));

it("restores only the signed-in binding on company changes, minimizing and worker replacement", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const worker = new EventTarget();
  const root = createRoot(document.createElement("div"));
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: worker });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    await act(async () => root.render(<PushAccountBinding />));
    fixture.company = "two";
    await act(async () => root.render(<PushAccountBinding />));
    await act(async () => { window.dispatchEvent(new Event("blur")); });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { worker.dispatchEvent(new Event("controllerchange")); });
    expect(fixture.reconcile).toHaveBeenCalledExactlyOnceWith("alice");
    expect(fixture.refresh.mock.calls).toEqual([["alice"], ["alice"], ["alice"], ["alice"]]);
  } finally {
    await act(async () => root.unmount());
    hidden.mockRestore();
    Reflect.deleteProperty(navigator, "serviceWorker");
    vi.unstubAllGlobals();
  }
  worker.dispatchEvent(new Event("controllerchange"));
  window.dispatchEvent(new Event("blur"));
  expect(fixture.refresh).toHaveBeenCalledTimes(4);
});
