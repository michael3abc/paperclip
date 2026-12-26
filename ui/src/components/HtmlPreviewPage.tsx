import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { htmlResponseName } from "@/lib/html-preview";
import { readTextPreview } from "@/lib/text-preview";
import { HtmlArtifactPreview } from "./HtmlArtifactPreview";

const MAX_HTML_BYTES = 32 * 1024 * 1024;

export async function loadHtmlPreview(path: string, signal: AbortSignal) {
  const response = await fetch(path, { credentials: "same-origin", redirect: "error", cache: "no-store", signal });
  const name = htmlResponseName(response.headers);
  if (response.status !== 200 || !name || Number(response.headers.get("content-length")) > MAX_HTML_BYTES) {
    await response.body?.cancel();
    if (response.status !== 200) throw new Error("Could not open this file (" + response.status + ").");
    if (!name) throw new Error("This response is not an HTML file.");
    throw new Error("This file is too large to preview. Download it instead.");
  }
  return { name, html: await readTextPreview(response, MAX_HTML_BYTES) };
}

export function HtmlPreviewPage({ path }: { path: string }) {
  const [file, setFile] = useState<{ name: string; html: string }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    void loadHtmlPreview(path, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      document.title = result.name;
      setFile(result);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load HTML.");
    });
    return () => controller.abort();
  }, [path]);

  return (
    <main className="flex h-dvh flex-col bg-background text-foreground">
      <header className="flex items-center gap-3 border-b border-border px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium">{file?.name ?? "HTML preview"}</span>
        <a className="inline-flex items-center gap-1 hover:underline" href={path + "?download=1"} download>
          <Download className="size-4" aria-hidden />Download
        </a>
      </header>
      {error ? <p role="alert" className="p-4">{error}</p>
        : file ? <HtmlArtifactPreview html={file.html} title={file.name} />
          : <p role="status" className="p-4">Loading preview…</p>}
    </main>
  );
}
