import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Monitor } from "lucide-react";
import { taskBrowserApi } from "@/api/task-browser";
import { usePageVisibility } from "@/lib/page-visibility";
import { loadBrowserRfb, type BrowserRfb } from "@/lib/task-browser-rfb";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function TaskBrowser({ issueId, enabled }: { issueId: string; enabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [connection, setConnection] = useState<"connecting" | "connected" | "failed">("connecting");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [fit, setFit] = useState(true);
  const target = useRef<HTMLDivElement>(null);
  const rfb = useRef<BrowserRfb | null>(null);
  const visibility = usePageVisibility();
  const status = useQuery({
    queryKey: ["task-browser", issueId], queryFn: () => taskBrowserApi.status(issueId),
    enabled: query => enabled && visibility.visible && !query.state.error, retry: false,
    // The external companion has no Paperclip event stream. Poll only this visible
    // task; stop on disabled configuration or failure until an explicit refresh.
    refetchInterval: query => enabled && visibility.visible && !query.state.error
      && query.state.data?.configured !== false ? 5000 : false,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const session = status.data?.session;
  const active = session && (session.state === "starting" || session.state === "ready");
  const canInput = connection === "connected" && !status.error && !error && !busy
    && session?.state === "ready" && session.control.mode === "human" && session.control.isMe;

  useEffect(() => {
    if (!open || !enabled || session?.state !== "ready") return;
    let disposed = false;
    let socket: BrowserRfb | undefined;
    setConnection("connecting"); setError("");
    const connected = () => { if (!disposed) setConnection("connected"); };
    const failed = () => {
      if (socket) socket.viewOnly = true;
      if (!disposed) { setConnection("failed"); setError("瀏覽器連線已中斷，請重新連線。"); }
    };
    void (async () => {
      const Rfb = await loadBrowserRfb();
      if (disposed) return;
      const ticket = await taskBrowserApi.ticket(issueId);
      if (disposed || !target.current) return;
      const url = new URL(ticket.wsPath, window.location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      socket = new Rfb(target.current, url.toString());
      socket.viewOnly = true; socket.scaleViewport = true; socket.resizeSession = false;
      rfb.current = socket;
      socket.addEventListener("connect", connected);
      socket.addEventListener("disconnect", failed);
      socket.addEventListener("securityfailure", failed);
    })().catch(() => {
      if (!disposed) { setConnection("failed"); setError("無法連線到瀏覽器，請重新連線。"); }
    });
    return () => {
      disposed = true;
      if (socket) {
        socket.viewOnly = true;
        socket.removeEventListener("connect", connected);
        socket.removeEventListener("disconnect", failed);
        socket.removeEventListener("securityfailure", failed);
        socket.disconnect();
      }
      rfb.current = null;
    };
  }, [open, enabled, issueId, session?.id, session?.state, attempt]);
  useEffect(() => { if (rfb.current) rfb.current.viewOnly = !canInput; }, [canInput]);
  useEffect(() => { if (rfb.current) rfb.current.scaleViewport = fit; }, [fit, connection]);

  async function action(operation: () => Promise<unknown>) {
    if (rfb.current) rfb.current.viewOnly = true;
    setBusy(true); setError("");
    try { await operation(); await status.refetch({ throwOnError: true }); }
    catch { setError("瀏覽器操作失敗；請重新整理狀態後確認控制權。"); }
    finally { setBusy(false); }
  }
  async function refreshStatus() {
    const result = await status.refetch();
    if (!result.error) setError("");
  }
  if (!enabled) return null;
  if (status.error && !open) return <div className="flex items-center gap-2 text-sm text-destructive" role="alert">
    無法取得瀏覽器狀態。<Button variant="ghost" size="sm" onClick={() => void refreshStatus()}>重新整理</Button>
  </div>;
  if (!active && !open) return null;
  return <div className="flex flex-col gap-2">
    <Button variant={session?.takeoverRequest ? "default" : "outline"} size="sm" onClick={() => setOpen(true)}>
      <Monitor className="size-4" />{session?.takeoverRequest ? "Agent 請你接手 · 查看瀏覽器" : "查看瀏覽器"}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="task-browser-dialog" aria-modal="true">
        <DialogHeader>
          <DialogTitle>任務瀏覽器</DialogTitle>
          <DialogDescription>{session?.pageTitle || "觀看 Agent 目前的瀏覽器；接手後可操作同一個畫面。"}</DialogDescription>
        </DialogHeader>
        {session?.takeoverRequest && <p className="text-sm font-medium">Agent 請你接手：{session.takeoverRequest.reason}</p>}
        <p role="status" className="text-sm text-muted-foreground">
          {!active ? "瀏覽器已關閉。" : session.state === "starting" ? "瀏覽器啟動中。"
            : connection === "connecting" ? "正在連線…" : connection === "failed" ? "連線失效。"
              : canInput ? "你已接手，可輸入。" : session.control.mode === "human" ? "另一位使用者已接手；目前僅供觀看。" : "目前僅供觀看。"}
        </p>
        {(error || status.error) && <p role="alert" className="text-sm text-destructive">{error || "無法取得瀏覽器狀態，已停止輸入；請重新整理。"}</p>}
        <div className="task-browser-viewport" aria-label="瀏覽器畫面" ref={target} />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => setFit(value => !value)}>{fit ? "放大至原始大小" : "縮放至符合視窗"}</Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => { void refreshStatus(); setAttempt(value => value + 1); }}>重新連線</Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void refreshStatus()}>重新整理狀態</Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="destructive" disabled={busy || !active} onClick={() => void action(() => taskBrowserApi.close(issueId))}>關閉瀏覽器</Button>
          {session?.control.mode === "human" && session.control.isMe
            ? <Button disabled={busy || !!status.error || !active} onClick={() => void action(() => taskBrowserApi.control(issueId, { mode: "agent" }))}>交回</Button>
            : <Button disabled={busy || !!status.error || session?.state !== "ready" || connection !== "connected"} onClick={() => void action(() => taskBrowserApi.control(issueId, { mode: "human" }))}>接手</Button>}
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}
