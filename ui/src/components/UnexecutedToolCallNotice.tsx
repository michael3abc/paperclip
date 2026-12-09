import type { UnexecutedToolCallText } from "@paperclipai/shared";

/** Raw text stays inert, including links, images and apparent tool commands. */
export function UnexecutedToolCallNotice({ notice, raw }: { notice: UnexecutedToolCallText; raw: string }) {
  return <div className="flex flex-col gap-2 text-sm" data-testid="unexecuted-tool-call-notice">
    <p role="status" className="text-destructive">
      這則回覆最後寫了 {notice.callCount} 個工具呼叫（{notice.tools.join("、")}），但它{notice.callCount > 1 ? "們都" : ""}沒有被執行：模型把指令寫成文字，執行環境沒有收到。需要的話請要求 agent 重新執行。
    </p>
    <details>
      <summary className="cursor-pointer text-muted-foreground focus-visible:outline-ring">檢視原始工具呼叫文字</summary>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs">{raw}</pre>
    </details>
  </div>;
}
