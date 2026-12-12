import { createContext, useRef, useState } from "react";
import type { EditResendIssueComment } from "@paperclipai/shared";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { touchKeyboardPrimary } from "@/components/MarkdownEditor";
import { createUuid } from "@/lib/uuid";
import { useComposerSubmitKey } from "@/hooks/useComposerSubmitKey";

export const TaskChatEditContext = createContext<{
  commentId: string | null;
  replyRunning: boolean;
  send: (id: string, data: EditResendIssueComment) => Promise<void>;
} | null>(null);

export function TaskChatMessageEditor({ original, replyRunning, send, onClose }: {
  original: string;
  replyRunning: boolean;
  send: (data: EditResendIssueComment) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(original);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const request = useRef<EditResendIssueComment | null>(null);
  const submitting = useRef(false);
  const composing = useRef(false);
  const submitKey = useComposerSubmitKey();
  const unchanged = draft.trim() === original.trim();
  const canSend = draft.trim().length > 0 && !unchanged && !sending;

  async function submit() {
    if (!canSend || submitting.current || composing.current) return;
    if (request.current?.body !== draft) request.current = { body: draft, clientRequestId: createUuid() };
    submitting.current = true;
    setSending(true);
    setError(null);
    try {
      await send(request.current);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The edited message could not be sent.");
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }

  return (
    <form
      className="w-full max-w-2xl space-y-2 rounded-xl border border-border bg-background p-3"
      onSubmit={event => { event.preventDefault(); void submit(); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return;
        if (event.key === "Escape" && !submitting.current) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <Textarea
        autoFocus
        aria-label="Edit message"
        value={draft}
        readOnly={sending}
        rows={3}
        onChange={event => setDraft(event.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229 ||
            composing.current || event.shiftKey || event.altKey) return;
          if (event.metaKey || event.ctrlKey || (submitKey === "enter" && !touchKeyboardPrimary())) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      {replyRunning ? <p className="text-xs text-muted-foreground">Sending will stop the current reply.</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={sending}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!canSend}>{sending ? "Sending…" : "Send"}</Button>
      </div>
    </form>
  );
}
