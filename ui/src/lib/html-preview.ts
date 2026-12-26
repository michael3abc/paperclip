import { mediaLinkPath } from "./artifact-file-link";

/** HTML previews are documents, never nodes in the Paperclip DOM. */
export function isHtmlPreview(contentType: string | null | undefined, filename: string | null | undefined) {
  const type = contentType?.toLowerCase().split(";")[0].trim();
  return type === "text/html" || type === "application/xhtml+xml" || /\.html?$/i.test(filename ?? "");
}

// Inline scripts support self-contained reports/charts. No origin privileges,
// external scripts, API calls, forms, embeds, or remote subresources are granted.
// Multiple CSPs intersect; artifact markup cannot loosen this first policy.
export const HTML_PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "media-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export function htmlPreviewDocument(html: string) {
  // Install the policy before ANY untrusted markup is parsed. Do not parse the
  // artifact in the host document (even detached DOMs can load resources).
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}"><meta name="referrer" content="no-referrer"></head><body>${html}</body></html>`;
}

// The URL carries only a validated resource kind and ID. Access is checked
// again by the content endpoint in the new tab, including on reload.
export function htmlPreviewHref(href: string | undefined, filename?: string | null, contentType?: string | null) {
  if (!href || !isHtmlPreview(contentType, filename)) return null;
  const path = mediaLinkPath(href);
  return path ? path.replace(/^\/api\/(.+)\/content$/, "/html-preview/$1") : null;
}

export function htmlPreviewContentPath(pathname: string) {
  const match = /^\/html-preview\/(attachments|assets)\/([a-zA-Z0-9-]+)$/.exec(pathname);
  return match ? "/api/" + match[1] + "/" + match[2] + "/content" : null;
}

// Both file endpoints send Content-Disposition, even for an inline file.
// A 200 login page or SPA fallback must not be mistaken for a report.
export function htmlResponseName(headers: Headers) {
  const disposition = headers.get("content-disposition") ?? "";
  if (!/^(attachment|inline);/i.test(disposition)) return null;
  const encoded = /;\s*filename\*=utf-8''([^;]+)/i.exec(disposition)?.[1];
  const plain = /;\s*filename=(?:"((?:\\.|[^"\\])*)"|([^;]+))/i.exec(disposition);
  let name = plain?.[1]?.replace(/\\(.)/g, "$1") ?? plain?.[2]?.trim() ?? "";
  if (encoded) {
    try { name = decodeURIComponent(encoded); } catch { /* Keep the plain filename. */ }
  }
  const type = headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (isHtmlPreview(type, null)) return name || "Preview.html";
  const generic = type === "text/plain" || type === "application/octet-stream" || type === "binary/octet-stream";
  return generic && isHtmlPreview(null, name) ? name : null;
}
