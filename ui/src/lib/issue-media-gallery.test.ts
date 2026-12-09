import { describe, expect, it } from "vitest";
import type { IssueAttachment, IssueWorkProduct } from "@paperclipai/shared";
import { buildIssueMediaGalleryItems } from "./issue-media-gallery";

// Output metadata requires UUID attachment IDs.
const SHARED_ID = "00000000-0000-4000-8000-000000000001";
const OUTPUT_ONLY_ID = "00000000-0000-4000-8000-000000000002";

function attachment(id: string, createdAt: string, contentType = "image/png", originalFilename = `${id}.png`): IssueAttachment {
  return {
    id,
    companyId: "company-1",
    issueId: "issue-1",
    issueCommentId: null,
    assetId: `asset-${id}`,
    provider: "local_disk",
    objectKey: `objects/${id}`,
    contentType,
    byteSize: 1,
    sha256: "0".repeat(64),
    originalFilename,
    createdByAgentId: null,
    createdByUserId: null,
    createdAt: new Date(createdAt),
    updatedAt: new Date(createdAt),
    contentPath: `/api/attachments/${id}/content`,
  } as IssueAttachment;
}

function mediaOutput(id: string, createdAt: string, attachmentId: string, isPrimary = false): IssueWorkProduct {
  return {
    id,
    companyId: "company-1",
    projectId: null,
    issueId: "issue-1",
    executionWorkspaceId: null,
    runtimeServiceId: null,
    type: "artifact",
    provider: "paperclip",
    externalId: null,
    title: `${id}.mp4`,
    url: null,
    status: "active",
    reviewState: "none",
    isPrimary,
    healthStatus: "unknown",
    summary: null,
    metadata: {
      attachmentId,
      contentType: "video/mp4",
      byteSize: 10,
      contentPath: `/api/attachments/${attachmentId}/content`,
      openPath: `/api/attachments/${attachmentId}/content`,
      downloadPath: `/api/attachments/${attachmentId}/content?download=1`,
      originalFilename: `${id}.mp4`,
    },
    createdByRunId: null,
    createdAt: new Date(createdAt),
    updatedAt: new Date(createdAt),
  } as IssueWorkProduct;
}

describe("buildIssueMediaGalleryItems", () => {
  it("numbers attachments oldest first so the newest image or video is last", () => {
    // The attachments API lists newest first.
    const items = buildIssueMediaGalleryItems(
      [
        attachment("newest", "2026-12-09T10:00:00Z", "video/mp4", "newest.mp4"),
        attachment("notes", "2026-12-09T09:30:00Z", "text/plain", "notes.txt"),
        attachment("middle", "2026-12-09T09:00:00Z"),
        attachment("oldest", "2026-12-09T08:00:00Z"),
      ],
      [],
    );

    expect(items.map((item) => item.id)).toEqual(["oldest", "middle", "newest"]);
  });

  it("places media outputs by their time and never repeats an output that is already an attachment", () => {
    const items = buildIssueMediaGalleryItems(
      [attachment(SHARED_ID, "2026-12-09T09:00:00Z"), attachment("first", "2026-12-09T07:00:00Z")],
      [
        // A primary output still takes its place in time order inside the gallery.
        mediaOutput("render", "2026-12-09T08:00:00Z", OUTPUT_ONLY_ID, true),
        mediaOutput("dup", "2026-12-09T09:05:00Z", SHARED_ID),
      ],
    );

    expect(items.map((item) => item.id)).toEqual(["first", "work-product-render", SHARED_ID]);
  });

  it("keeps the source order for equal times and puts an unknown time last", () => {
    const sameTime = "2026-12-09T08:00:00Z";
    const unknown = { ...attachment("pending", sameTime), createdAt: "not-a-date" } as unknown as IssueAttachment;
    const items = buildIssueMediaGalleryItems(
      [unknown, attachment("a", sameTime), attachment("b", sameTime), attachment("older", "2026-12-09T07:00:00Z")],
      null,
    );

    expect(items.map((item) => item.id)).toEqual(["older", "a", "b", "pending"]);
  });
});
