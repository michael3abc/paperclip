// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCoordinatorChatTaskHandoffs } from "./CoordinatorChatTaskHandoffs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fixture = vi.hoisted(() => ({ enabled: false, userId: "viewer" as string | null, get: vi.fn(), detach: vi.fn() }));
vi.mock("@/hooks/useCoordinatorWorkspaceEnabled", () => ({ useCoordinatorWorkspaceEnabled: () => ({ enabled: fixture.enabled, userId: fixture.userId }) }));
vi.mock("@/api/client", () => ({ api: { get: fixture.get }, detachInflightGet: fixture.detach }));
vi.mock("./CoordinatorTaskCommitment", () => ({ CoordinatorCreatedTaskLink: () => null, CoordinatorTaskMotion: () => null }));
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const settle = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setTimeout(resolve, 0)); });
function Probe({ includeClassic = false, conversationMode = true }: { includeClassic?: boolean; conversationMode?: boolean }) {
  const query = useCoordinatorChatTaskHandoffs("chat", conversationMode, { includeClassic });
  return <p>{query.handoffs.map(task => task.title).join(",")}</p>;
}
async function render(children: React.ReactNode) {
  await act(async () => root.render(<QueryClientProvider client={client}>{children}</QueryClientProvider>));
  await settle();
}
beforeEach(() => {
  fixture.enabled = false; fixture.userId = "viewer";
  fixture.get.mockReset().mockResolvedValue({ items: [{ id: "receipt", issueId: "task", title: "Created here" }], nextCursor: null });
  fixture.detach.mockReset();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });

it("keeps existing Classic consumers disabled and explicitly opts merged Tasks into the same bounded API", async () => {
  await render(<Probe />);
  expect(fixture.get).not.toHaveBeenCalled();
  await render(<Probe includeClassic />);
  expect(host.textContent).toBe("Created here");
  expect(fixture.get).toHaveBeenCalledWith("/issues/chat/chat-handoffs?limit=100", expect.objectContaining({ cache: "no-store" }));
  expect(fixture.detach).toHaveBeenCalledTimes(1);
});

it("shares one viewer-scoped fetch between merged Tasks and the original searchable list", async () => {
  fixture.enabled = true;
  await render(<><Probe includeClassic /><Probe /></>);
  expect(fixture.get).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe("Created hereCreated here");
});

it("requires a viewer and conversation mode even with Classic opt-in", async () => {
  fixture.userId = null;
  await render(<Probe includeClassic />);
  expect(fixture.get).not.toHaveBeenCalled();
  fixture.userId = "viewer";
  await render(<Probe includeClassic conversationMode={false} />);
  expect(fixture.get).not.toHaveBeenCalled();
});

it("drops the previous viewer's cached tasks on account change", async () => {
  await render(<Probe includeClassic />);
  fixture.userId = "second-viewer";
  fixture.get.mockResolvedValue({ items: [{ id: "other", issueId: "other", title: "Other account" }], nextCursor: null });
  await render(<Probe includeClassic />);
  expect(host.textContent).toBe("Other account");
  expect(fixture.get).toHaveBeenCalledTimes(2);
});
