import type { IssueAttachment, IssueWorkProduct } from "@paperclipai/shared";
import type { GalleryMediaItem } from "@/components/ImageGalleryModal";
import { isImageAttachment, isVideoAttachment } from "./issue-attachments";
import { getIssueOutputs, isImageLikeOutput, isVideoLikeOutput } from "./issue-output";

/** Sort key for a gallery entry; an unknown time counts as newest (e.g. a just-added upload). */
function galleryTime(value: string | Date | null | undefined): number {
  if (value == null) return Number.POSITIVE_INFINITY;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/**
 * The task's image and video gallery: attachments plus media outputs that are not
 * already attachments. Numbered in the order they were added, so the oldest item is
 * 1 and the newest is last (Owner 2026-12-09), whatever order the sources list them
 * in (attachments and outputs both arrive newest first).
 */
export function buildIssueMediaGalleryItems(
  attachments: readonly IssueAttachment[] | null | undefined,
  workProducts: IssueWorkProduct[] | null | undefined,
): GalleryMediaItem[] {
  const entries: { item: GalleryMediaItem; time: number; position: number }[] = [];
  const seen = new Set<string>();

  const mark = (attachmentId: string | null | undefined, contentPath: string) => {
    if (attachmentId) seen.add(`attachment:${attachmentId}`);
    seen.add(`content:${contentPath}`);
  };
  const hasSeen = (attachmentId: string | null | undefined, contentPath: string) =>
    Boolean(attachmentId && seen.has(`attachment:${attachmentId}`)) || seen.has(`content:${contentPath}`);

  for (const attachment of attachments ?? []) {
    if (!isImageAttachment(attachment) && !isVideoAttachment(attachment)) continue;
    entries.push({ item: attachment, time: galleryTime(attachment.createdAt), position: entries.length });
    mark(attachment.id, attachment.contentPath);
  }

  for (const output of getIssueOutputs(workProducts).items) {
    const meta = output.metadata;
    if (!meta) continue;
    const isMedia =
      isImageLikeOutput(meta.contentType, meta.originalFilename ?? output.title) ||
      isVideoLikeOutput(meta.contentType, meta.originalFilename);
    if (!isMedia || hasSeen(meta.attachmentId, meta.contentPath)) continue;
    entries.push({
      item: {
        id: `work-product-${output.id}`,
        contentPath: meta.contentPath,
        openPath: meta.openPath,
        downloadPath: meta.downloadPath,
        contentType: meta.contentType,
        originalFilename: meta.originalFilename ?? output.title,
      },
      time: galleryTime(output.createdAt),
      position: entries.length,
    });
    mark(meta.attachmentId, meta.contentPath);
  }

  // Equal times keep the source order.
  entries.sort((a, b) => a.time - b.time || a.position - b.position);
  return entries.map((entry) => entry.item);
}
