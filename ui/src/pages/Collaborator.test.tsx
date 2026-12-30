// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCompanyPrefix } from "@/lib/company-routes";
import { CollaboratorAccess } from "@/components/access/CollaboratorAccess";
import { CollaboratorPage } from "./Collaborator";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/api/client", () => ({ api }));
vi.mock("@/api/auth", () => ({
  authApi: { getSession: async () => ({ user: { id: "a", email: "a@example.test" } }) },
}));
vi.mock("@/lib/router", () => ({ useParams: () => ({ companyId: "team" }) }));
const agents = [
  { id: "first", name: "First", role: "main", provider: "openai", workerIds: ["second"] },
  { id: "second", name: "Second", role: "worker", provider: "anthropic", workerIds: [] },
];
let container: HTMLDivElement, root: Root, client: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  history.replaceState(null, "", "/");
});
async function mount(page: ReactNode, ready: string) {
  await act(async () => root.render(<QueryClientProvider client={client}>{page}</QueryClientProvider>));
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(container.textContent).toContain(ready);
  });
}
describe("collaborator portal", () => {
  it("leaves the invitation outside board routes and clears the token after acceptance", async () => {
    const path = "/collaborate/team#invite=single-use";
    expect(applyCompanyPrefix(path, "ABC")).toBe(path);
    history.replaceState(null, "", path);
    api.post.mockResolvedValue(undefined);
    api.get.mockResolvedValue({
      company: "Example",
      email: "a@example.test",
      agents: [],
      accounts: [],
      turns: [],
    });
    await mount(<CollaboratorPage />, "Accept invitation");
    expect(api.get).not.toHaveBeenCalled();
    await act(async () => container.querySelector("button")!.click());
    expect(api.post).toHaveBeenCalledWith("/collaboration/team/accept", { token: "single-use" });
    expect(window.location.hash).toBe("");
    expect(api.get).toHaveBeenCalledWith("/collaboration/team/me");
  });
  it("starts with zero grants and drops a worker when its main is deselected", async () => {
    api.get.mockResolvedValue({ agents, seats: [] });
    await mount(<CollaboratorAccess companyId="team" invite />, "Invite a collaborator");
    const boxes = () => container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes()).toHaveLength(1);
    expect(boxes()[0]!.checked).toBe(false);
    act(() => boxes()[0]!.click());
    expect(boxes()).toHaveLength(2);
    act(() => boxes()[1]!.click());
    act(() => boxes()[0]!.click());
    expect(boxes()).toHaveLength(1);
    act(() => boxes()[0]!.click());
    expect(boxes()[1]!.checked).toBe(false);
  });
  async function mountFailedTurn(accounts: string[]) {
    api.get.mockResolvedValue({
      company: "Example",
      email: "a@example.test",
      agents,
      accounts,
      turns: [
        { id: "t", mainId: "first", prompt: "question", steps: [], result: "Stopped", status: "failed" },
      ],
    });
    await mount(<CollaboratorPage />, "Retry this task");
    return Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Retry this task")!;
  }
  it.each([{ accounts: [] }, { accounts: ["anthropic"] }])(
    "blocks a retry before the first step without the main subscription ($accounts)",
    async ({ accounts }) => {
      const retry = await mountFailedTurn(accounts);
      expect(retry.disabled).toBe(true);
      act(() => retry.click());
      expect(api.post).not.toHaveBeenCalled();
    },
  );
  it("retries with a valid request ID when a LAN browser lacks randomUUID", async () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    api.post.mockResolvedValue(undefined);
    const retry = await mountFailedTurn(["openai"]);
    await act(async () => retry.click());
    expect(api.post).toHaveBeenCalledExactlyOnceWith("/collaboration/team/turns", {
      requestId: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/),
      mainId: "first",
      retryOf: "t",
      prompt: "question",
    });
  });
  it("requires both personal subscriptions to delegate and retains completed steps on failure", async () => {
    api.get.mockResolvedValue({
      company: "Example",
      email: "a@example.test",
      agents,
      accounts: ["openai"],
      turns: [
        {
          id: "t",
          mainId: "first",
          prompt: "question",
          steps: [{ agentId: "first", kind: "main", result: "saved work" }],
          result: "Stopped",
          status: "failed",
        },
      ],
    });
    await mount(<CollaboratorPage />, "Your agent chats");
    expect(container.textContent).toContain("saved work");
    const message = container.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, "Hello");
      message.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = container.querySelector<HTMLButtonElement>("button[type=submit]")!;
    expect(send.disabled).toBe(false);
    const select = container.querySelector("select")!;
    act(() => {
      select.value = "second";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(send.disabled).toBe(true);
    expect(container.textContent).toContain("Connect a personal subscription");
    expect(api.post).not.toHaveBeenCalled();
  });
});
