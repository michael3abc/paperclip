import { htmlPreviewHref } from "@/lib/html-preview";
import { usePdfPreview } from "@/components/PdfPreviewProvider";
import { useArtifactFileRowPreview } from "@/components/artifacts/ArtifactPreviewProvider";
import { pdfPreviewSource } from "@/lib/pdf-preview";
import { useQueryView } from "@/components/QueryView";
import { Download, ExternalLink } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { IssueGalleryContext } from "@/context/IssueGalleryContext";
import { TextAttachmentContext } from "@/context/TextAttachmentContext";
import { ImageGalleryModal } from "@/components/ImageGalleryModal";
import { DataCard } from "@/components/artifacts/RichArtifactCards";
import { Button } from "@/components/ui/button";
import { CSV_PREVIEW_MAX_BYTES, loadArtifactCsv } from "@/lib/artifact-card-data";
import { isTextAttachment } from "@/lib/issue-attachments";
import { isImageLikeOutput, isVideoLikeOutput } from "@/lib/issue-output";
import type { FileRowSource } from "./adapters";
import { ArtifactRow } from "./ArtifactRow";
import type { ArtifactSubject } from "./kinds";

/** A small control beside a row, as the shipped rows draw theirs. */
export const ROW_ACTION_CLASS = "shrink-0 rounded-md px-1.5 py-1.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

/**
 * A file (an attachment or an attachment-backed work product) as a V1 row
 * that opens the way the shipped card does: pictures and video in the task's
 * gallery (or a gallery of their own), text in a text tab when the panel
 * offers one — through an anchor that keeps its address for modifier clicks
 * and copying. Audio and untyped local files use the shared preview window;
 * other files open in a new tab. Open raw and download stay
 * beside the name, and an eligible CSV keeps its "Preview data" table.
 */
export function ArtifactFileRow({
  subject,
  source,
  statusBadge,
  updatedAtLabel = "",
  now,
  testId,
}: {
  subject: ArtifactSubject;
  source: FileRowSource;
  statusBadge?: ReactNode;
  /** The data preview's header line, as the shipped card formats it. */
  updatedAtLabel?: string;
  now?: Date;
  testId?: string;
}) {
  const { id, attachmentId, filename, contentType, contentPath, openPath, downloadPath, byteSize } = source;
  const openGallery = useContext(IssueGalleryContext);
  const openPdf = usePdfPreview();
  const previewFile = useArtifactFileRowPreview();
  const html = htmlPreviewHref(openPath || contentPath, filename, contentType);
  const onPreview = previewFile({ href: openPath || contentPath, filename, contentType, downloadHref: downloadPath });
  const pdf = pdfPreviewSource({ href: openPath || contentPath, filename, contentType });
  const openTextAttachment = useContext(TextAttachmentContext);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [csvRequested, setCsvRequested] = useState(false);
  const picture = Boolean(contentPath) && (isImageLikeOutput(contentType, filename) || isVideoLikeOutput(contentType, filename));
  const textTab = Boolean(openTextAttachment && attachmentId && isTextAttachment({ contentType, originalFilename: filename }));
  const csv = contentType.split(";")[0] === "text/csv" || /\.csv$/i.test(filename);
  const tooLarge = byteSize !== null && byteSize > CSV_PREVIEW_MAX_BYTES;
  const localCsv = csv && /^\/api\/attachments\/[a-zA-Z0-9-]+\/content$/.test(contentPath);
  const data = useQuery({
    queryKey: ["artifact-csv", id, contentPath, updatedAtLabel],
    queryFn: ({ signal }) => loadArtifactCsv(contentPath, signal),
    enabled: localCsv && !tooLarge && csvRequested,
    staleTime: Infinity,
  });
  const dataView = useQueryView(data);

  const trailing = (
    <>
      {statusBadge}
      {localCsv && !tooLarge && !data.data && !(dataView.kind === "error") ? (
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={data.isFetching} onClick={() => setCsvRequested(true)}>
          {data.isFetching ? "Loading preview…" : "Preview data"}
        </Button>
      ) : null}
      {openPath ? (
        <a href={html ?? openPath} target="_blank" rel="noreferrer" aria-label={(html ? "Open preview " : "Open raw ") + filename} title={html ? "Open preview" : "Open raw"} className={ROW_ACTION_CLASS}>
          <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      ) : null}
      {downloadPath ? (
        <a href={downloadPath} download={filename} aria-label={`Download ${filename}`} title="Download" className={ROW_ACTION_CLASS}>
          <Download className="h-3 w-3" aria-hidden />
        </a>
      ) : null}
    </>
  );

  const row = html ? (
    <ArtifactRow subject={subject} href={html} external trailing={trailing} now={now} testId={testId} />
  ) : picture ? (
    <ArtifactRow subject={subject} onClick={() => { if (!openGallery?.(contentPath)) setGalleryOpen(true); }} trailing={trailing} now={now} testId={testId} />
  ) : pdf && openPdf ? (
    <ArtifactRow subject={subject} href={openPath || contentPath} external onClick={() => openPdf(pdf)} trailing={trailing} now={now} testId={testId} />
  ) : textTab ? (
    <ArtifactRow subject={subject} href={openPath || contentPath} external onClick={() => openTextAttachment?.(attachmentId!, filename)} trailing={trailing} now={now} testId={testId} />
  ) : (
    <ArtifactRow subject={subject} href={openPath || contentPath} external onClick={onPreview} trailing={trailing} now={now} testId={testId} />
  );

  return (
    <div className="flex flex-col gap-2">
      {row}
      {picture && galleryOpen ? (
        <ImageGalleryModal items={[{ id, contentPath, contentType, originalFilename: filename, downloadPath }]} initialIndex={0} open onOpenChange={setGalleryOpen} />
      ) : null}
      {localCsv && data.data ? (
        <DataCard title={filename} summary="" author="" updatedAt={updatedAtLabel} filename={filename} {...data.data} downloadUrl={downloadPath} />
      ) : null}
      {csv && (tooLarge || (dataView.kind === "error")) ? (
        <div className="px-2 text-xs text-muted-foreground" role="status">
          {tooLarge ? "CSV is too large to preview. Download the file to view it." : data.error?.message}
          {(dataView.kind === "error") ? (
            <Button variant="ghost" size="sm" onClick={() => void data.refetch()}>
              Retry preview
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
