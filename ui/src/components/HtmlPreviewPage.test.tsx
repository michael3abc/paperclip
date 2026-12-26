// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { htmlPreviewContentPath, htmlPreviewHref, htmlResponseName } from "@/lib/html-preview";
import { HtmlPreviewPage, loadHtmlPreview } from "./HtmlPreviewPage";

const path = "/api/attachments/report-1/content";
const headers = { "content-type": "text/html; charset=UTF-8", "content-disposition": 'attachment; filename="product-matching.html"' };

afterEach(() => vi.unstubAllGlobals());

describe("standalone HTML tab", () => {
  it.each(["assets", "attachments"])("only maps local %s content routes", (kind) => {
    const source = "/api/" + kind + "/report-1/content";
    const url = htmlPreviewHref(window.location.origin + source, "demo.HTM", "application/octet-stream");
    expect(url).toBe("/html-preview/" + kind + "/report-1");
    expect(htmlPreviewContentPath(url!)).toBe(source);
  });
  it.each([path + "?download=1", path + "#more", "//evil.invalid" + path, "/api/companies/id", "/api/assets/abc/extra/content"])(
    "does not rewrite %s", (url) => expect(htmlPreviewHref(url, "report.html")).toBeNull(),
  );
  it("rejects foreign paths and non-HTML files", () => {
    expect(htmlPreviewContentPath("/html-preview/attachments/x%2Fy")).toBeNull();
    expect(htmlPreviewContentPath("/html-preview/companies/x")).toBeNull();
    expect(htmlPreviewHref(path, "brief.pdf", "application/pdf")).toBeNull();
    expect(htmlResponseName(new Headers({ "content-type": "application/zip", "content-disposition": 'attachment; filename="test.html"' }))).toBeNull();
  });
  it("accepts the server's encoded filename on generic files", () => {
    expect(htmlResponseName(new Headers({ "content-type": "text/plain", "content-disposition": "attachment; filename=report; filename*=UTF-8''%E8%A1%A8.htm" }))).toBe("表.htm");
  });
  it.each([
    new Response("login", { headers: { "content-type": "text/html" } }),
    new Response("denied", { status: 403, headers }),
    new Response("partial", { status: 206, headers }),
    new Response("big", { headers: { ...headers, "content-length": String(33 * 1024 ** 2) } }),
    new Response("\0", { headers }),
  ])("does not render access errors, non-file or invalid content %#", async (response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    await expect(loadHtmlPreview(path, new AbortController().signal)).rejects.toThrow();
  });
  it("renders a self-contained report above the text-panel limit in an opaque sandbox", async () => {
    const html = "<h1>report</h1><script>window.test = true</script>" + " ".repeat(600 * 1024);
    const fetchFile = vi.fn().mockResolvedValue(new Response(html, { headers }));
    vi.stubGlobal("fetch", fetchFile);
    const mount = document.createElement("div");
    const root = createRoot(mount);
    try {
      await act(async () => { root.render(<HtmlPreviewPage path={path} />); });
      expect(fetchFile).toHaveBeenCalledWith(path, expect.objectContaining({ credentials: "same-origin", redirect: "error", cache: "no-store" }));
      const frame = mount.querySelector("iframe")!;
      expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
      expect(frame.srcdoc).toContain("<h1>report</h1>");
      expect(frame.srcdoc.indexOf("Content-Security-Policy")).toBeLessThan(frame.srcdoc.indexOf("<script>"));
      expect(mount.querySelector("h1, script")).toBeNull();
      expect(mount.querySelector("a[download]")?.getAttribute("href")).toBe(path + "?download=1");
      expect(document.title).toBe("product-matching.html");
    } finally {
      act(() => root.unmount());
    }
  });
});
