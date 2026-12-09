// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
vi.mock("@/lib/router", () => ({ Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a> }));
import type { RunForIssue } from "@/api/activity";
import { IssueRunLedgerContent } from "./IssueRunLedger";

describe("IssueRunLedger non-delivery", () => {
  it.each([
    ["queued_input_authority_invalid", "input_before_owner_stop", "在你按停止之前"],
    ["retry_input_superseded", "retry_input_superseded", "較新的輸入取代"],
    ["retry_source_cancelled", "retry_source_cancelled", "重試鏈已被取消"],
    ["queued_input_authority_invalid", "invalid_input", "未通過交付檢查"],
  ])("explains %s / %s", (stopReason, reason, text) => {
    const run: RunForIssue = { runId: "6fdd9a34-772f-4825-9280-566c9717f666", agentId: "agent", status: "cancelled", adapterType: "codex_local",
      invocationSource: "retry", usageJson: null,
      createdAt: "2026-12-08T03:57:51Z", startedAt: null, finishedAt: "2026-12-08T03:57:54Z",
      resultJson: { stopReason, commentNonDeliveryReason: reason } };
    const html = renderToStaticMarkup(<MemoryRouter><IssueRunLedgerContent runs={[run]} issueStatus="in_progress"
      childIssues={[]} agentMap={new Map()} /></MemoryRouter>);
    expect(html).toContain(text);
    expect(html).toContain("需要處理請重新送出");
  });
});
