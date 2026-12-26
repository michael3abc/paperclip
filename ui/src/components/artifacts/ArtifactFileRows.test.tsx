// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { IssueAttachment } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactPreviewProvider } from "./ArtifactPreviewProvider";
import { ArtifactFileRow } from "./v1/ArtifactFileRow";
import { testSubject } from "./v1/test-subject";
import { TaskChatBubble } from "../task-chat/TaskChatBubble";

vi.mock("@/hooks/useArtifactsV1Enabled", () => ({ useArtifactsV1Enabled: () => ({ enabled: true }) }));
vi.mock("@/hooks/useAgentChatRead", () => ({ useAgentChatRead: () => () => undefined }));
vi.mock("@/components/coordinator/CoordinatorPresentation", () => ({ useCoordinatorPresentation: () => false }));
vi.mock("@/components/EmailMessageCard", () => ({ useEmailComment: () => null }));
vi.mock("@/components/MarkdownBody", () => ({ MarkdownBody: () => null }));
vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({ selectedCompany: null, selectedCompanyId: null, companies: [] }),
}));

const path = "/api/attachments/11111111-1111-4111-8111-111111111111/content";

describe.each(["Chat V1", "ArtifactFileRow"] as const)("%s file preview", (surface) => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function renderFile(filename = "song.mp3", contentType = "", href = path) {
    const attachment: IssueAttachment = {
      id: "11111111-1111-4111-8111-111111111111", companyId: "company", issueId: "issue", issueCommentId: null,
      assetId: "asset", provider: "paperclip", objectKey: filename, contentType, byteSize: 1024, sha256: "test",
      originalFilename: filename, createdByAgentId: null, createdByUserId: null, createdAt: new Date(), updatedAt: new Date(),
      contentPath: href, openPath: href, downloadPath: `${href}?download=1`,
    };
    act(() => root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <ArtifactPreviewProvider>
            {surface === "Chat V1" ? (
              <TaskChatBubble item={{ kind: "message", id: "message", author: "agent", text: `[${filename}](${href})`, timestamp: "12:00 PM" }} attachments={contentType ? [attachment] : []} />
            ) : (
              <ArtifactFileRow subject={testSubject({ kind: "file", filename, contentType })}
                source={{ id: "file", filename, contentType, contentPath: href, openPath: href, downloadPath: `${href}?download=1`, byteSize: null }} />
            )}
          </ArtifactPreviewProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ));
    return container.querySelector<HTMLAnchorElement>('[data-testid="artifact-v1-row-open"]')!;
  }
  function click(target: HTMLElement, init: MouseEventInit = {}) {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
    act(() => { target.dispatchEvent(event); });
    return event;
  }
  const dialog = () => document.querySelector('[data-testid="artifact-preview"]');
  const audio = () => document.querySelector<HTMLAudioElement>('[data-testid="artifact-preview-audio"]');

  it.each([["product-matching.html", ""], ["report.HTM", "application/octet-stream"], ["report", "text/html"]])(
    "opens %s in a separate tab and keeps the original download", (filename, contentType) => {
      const link = renderFile(filename, contentType);
      expect(link.getAttribute("href")).toBe("/html-preview/attachments/11111111-1111-4111-8111-111111111111");
      expect(link.target).toBe("_blank");
      expect(link.rel).toContain("noreferrer");
      expect(click(link).defaultPrevented).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      if (surface === "ArtifactFileRow") {
        expect(container.querySelector("a[download]")?.getAttribute("href")).toBe(path + "?download=1");
      }
    },
  );

  it("still offers the HTML link when a delayed popup is blocked", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    fetchMock.mockResolvedValue(new Response(null, { headers: {
      "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="report.html"',
    } }));
    click(renderFile("Cross-task file"));
    await act(async () => undefined);
    expect(dialog()?.querySelector('a[href^="/html-preview/"][target="_blank"]')).not.toBeNull();
    expect(dialog()?.querySelector('a[download]')?.getAttribute("href")).toContain(path);
  });

  it.each([
    ["song.mp3", ""], ["song.mp3", "application/octet-stream"],
    ["song.mp3", "binary/octet-stream"], ["song.bin", "audio/mpeg"], ["song.bin", "Audio/MPEG; codecs=mp3"],
  ])("opens audio %s (%s) without a header request", (filename, contentType) => {
    expect(click(renderFile(filename, contentType)).defaultPrevented).toBe(true);
    expect(audio()?.getAttribute("src")).toBe(path);
    expect(audio()?.controls).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["audio/mpeg", "image/png", "video/mp4", "application/pdf"])("sniffs an unknown cross-task file as %s without consuming the body", async (type) => {
    const cancel = vi.fn(async () => undefined);
    fetchMock.mockResolvedValue({ status: 200, headers: new Headers({ "content-type": type }), body: { cancel } });
    const popup = vi.spyOn(window, "open");
    expect(click(renderFile("第 1 首：PlaceIt World 02")).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
    await act(async () => undefined);
    const kind = type === "application/pdf" ? "pdf" : type.split("/")[0];
    expect(dialog()?.querySelector(`[data-testid="artifact-preview-${kind}"]`)).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(path, { credentials: "same-origin", redirect: "error" });
    expect(cancel).toHaveBeenCalled();
    expect(popup).not.toHaveBeenCalled();
  });

  it("offers the existing download screen for a sniffed non-media file", async () => {
    fetchMock.mockResolvedValue(new Response("archive", { headers: { "content-type": "application/zip" } }));
    click(renderFile("Cross-task file"));
    await act(async () => undefined);
    const download = dialog()?.querySelector<HTMLAnchorElement>('[data-testid="artifact-preview-unsupported"] a');
    expect(download?.hasAttribute("download")).toBe(true);
    expect(download?.href).toContain(path);
  });

  it.each([{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])("preserves native modifier/middle clicks %j", (init) => {
    const link = renderFile("Cross-task file");
    expect(click(link, init).defaultPrevented).toBe(false);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(dialog()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not reopen a closed preview when the header request finishes", async () => {
    let resolve!: (response: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((done) => { resolve = done; }));
    click(renderFile("Cross-task file"));
    const close = Array.from(dialog()?.querySelectorAll("button") ?? []).find((button) => button.textContent === "Close");
    expect(close).toBeDefined();
    click(close!);
    await act(async () => resolve(new Response(null, { headers: { "content-type": "audio/mpeg" } })));
    expect(dialog()).toBeNull();
  });

  it("shows a header lookup failure without opening another tab", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    click(renderFile("Cross-task file"));
    await act(async () => undefined);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain("Could not read the file type");
    expect(audio()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([403, 404, 500, 200])("shows an unreadable header response (%s) as an error", async (status) => {
    fetchMock.mockResolvedValue(new Response(null, { status }));
    click(renderFile("Cross-task file"));
    await act(async () => undefined);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain("Could not read the file type");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("supports untyped same-origin asset content", async () => {
    fetchMock.mockResolvedValue(new Response(null, { headers: { "content-type": "audio/mpeg" } }));
    const assetPath = path.replace("attachments", "assets");
    click(renderFile("Cross-task asset", "", assetPath));
    await act(async () => undefined);
    expect(audio()?.getAttribute("src")).toBe(assetPath);
  });

  it("keeps a known non-media file as a native new-tab link", () => {
    const link = renderFile("archive.zip", "application/zip");
    expect(click(link).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  if (surface === "ArtifactFileRow") {
    it.each(["https://other.example/api/attachments/file/content", `${path}?download=1`])("does not sniff a non-content or external link %s", (href) => {
      const link = renderFile("Unknown file", "", href);
      expect(click(link).defaultPrevented).toBe(false);
      expect(dialog()).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("preserves Open raw and Download as native actions", () => {
      renderFile();
      const raw = container.querySelector<HTMLAnchorElement>('[aria-label="Open raw song.mp3"]')!;
      const download = container.querySelector<HTMLAnchorElement>('[aria-label="Download song.mp3"]')!;
      expect(click(raw).defaultPrevented).toBe(false);
      expect(raw.getAttribute("target")).toBe("_blank");
      expect(click(download).defaultPrevented).toBe(false);
      expect(download.getAttribute("href")).toBe(`${path}?download=1`);
      expect(download.getAttribute("download")).toBe("song.mp3");
      expect(dialog()).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }
});
