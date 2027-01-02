import { precedingTurnLabel } from "@/lib/native-chat-wait";
import { MarkdownBody } from "@/components/MarkdownBody";
import type { NativeChatProgress } from "./NativeChatCommands";

// Local files in a progress snippet are not published attachments. Keep the
// label, including when the relay clips a link before its closing parenthesis.
function previewText(text: string) {
  return text.replace(/!?\[([^\[\]\n]*)\]\(\s*<?sandbox:[^)\n]*(?:\)|$)/gim, "$1");
}

export function NativeChatProgressView({ progress, waitingInHeader }: {
  progress: NativeChatProgress;
  waitingInHeader: boolean;
}) {
  const queued = progress.kind === "queued";
  const notes = queued ? [{ text: progress.text, at: progress.textAt }] : progress.reports;
  return (
    <div role="status" data-testid="native-chat-progress" data-conversation-text="progress"
      className="mt-2 min-w-0 space-y-3 px-1 text-sm leading-relaxed wrap-anywhere text-foreground/90">
      {queued && !waitingInHeader && (
        <div className="text-sm text-muted-foreground">{precedingTurnLabel}</div>
      )}
      {notes.map(({ text, at }, index) => (
        <div key={index} className="min-w-0 space-y-1">
          <div className="text-xs text-muted-foreground">
            {queued ? "Previous turn" : "Goal"}
            {at && <> · <time dateTime={at}>{new Date(at).toLocaleTimeString(undefined, {
              hour: "2-digit", minute: "2-digit",
            })}</time></>}
          </div>
          {text && (
            <MarkdownBody className="paperclip-chat-markdown" softBreaks linkIssueReferences mediaMode="omit">
              {previewText(text)}
            </MarkdownBody>
          )}
        </div>
      ))}
    </div>
  );
}
