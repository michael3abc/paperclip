import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Monitor } from "lucide-react";
import type { TaskBrowserSession, TaskBrowserStatus } from "@paperclipai/shared";
import { taskBrowserApi } from "@/api/task-browser";
import { usePageVisibility } from "@/lib/page-visibility";
import { loadBrowserRfb, type BrowserRfb } from "@/lib/task-browser-rfb";
import {
  TASK_BROWSER_MODIFIER_KEYSYMS, TASK_BROWSER_PASTE_LIMIT, isTaskBrowserNumLock, isTaskBrowserPasteShortcut,
  taskBrowserKeypadDigit, taskBrowserPasteKeysyms,
} from "@/lib/task-browser-keys";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type TaskBrowserStatusQuery = UseQueryResult<TaskBrowserStatus, Error>;

export function isActiveTaskBrowserSession(session: TaskBrowserSession | null | undefined): session is TaskBrowserSession {
  return !!session && (session.state === "starting" || session.state === "ready");
}

export function useOpenTaskBrowser(issueId: string, status: TaskBrowserStatusQuery) {
  const queryClient = useQueryClient();
  const queryKey = ["task-browser", issueId];
  const pending = useRef(false);
  const mutation = useMutation({
    mutationFn: () => taskBrowserApi.open(issueId),
    retry: false,
    onSuccess: async data => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, data);
    },
    onError: () => { void queryClient.invalidateQueries({ queryKey, exact: true }); },
    onSettled: () => { pending.current = false; },
  });
  function open() {
    const data = status.data;
    if (pending.current || status.error || !data?.configured || !data.personalProfile || data.session || data.personalProfile.holder) return;
    pending.current = true;
    mutation.mutate();
  }
  return { open, isPending: mutation.isPending, error: mutation.error };
}

// Several surfaces (header button, dialog, side-panel tab and its auto-open
// logic) share one status query. Each observer would otherwise run its own
// five-second timer, so only the earliest-mounted observer of a task polls.
const pollers = new Map<string, symbol[]>();
const pollerListeners = new Set<() => void>();
function emitPollers() { pollerListeners.forEach(listener => listener()); }
function subscribePollers(listener: () => void) {
  pollerListeners.add(listener);
  return () => { pollerListeners.delete(listener); };
}
function usePollLeader(issueId: string, wanted: boolean) {
  const [token] = useState(() => Symbol("task-browser-poller"));
  useEffect(() => {
    if (!wanted) return;
    pollers.set(issueId, [...(pollers.get(issueId) ?? []), token]);
    emitPollers();
    return () => {
      const rest = (pollers.get(issueId) ?? []).filter(entry => entry !== token);
      if (rest.length) pollers.set(issueId, rest); else pollers.delete(issueId);
      emitPollers();
    };
  }, [issueId, wanted, token]);
  return useSyncExternalStore(subscribePollers, () => pollers.get(issueId)?.[0] === token, () => false);
}

/** The one status query for a task's browser: same key and polling rules on every surface. */
export function useTaskBrowserStatus(issueId: string, enabled: boolean): TaskBrowserStatusQuery {
  const visibility = usePageVisibility();
  const leader = usePollLeader(issueId, enabled && visibility.visible);
  return useQuery({
    queryKey: ["task-browser", issueId], queryFn: () => taskBrowserApi.status(issueId),
    enabled: query => enabled && visibility.visible && !query.state.error, retry: false,
    // The external companion has no Paperclip event stream. Poll only this visible
    // task; stop on disabled configuration or failure until an explicit refresh.
    refetchInterval: query => leader && enabled && visibility.visible && !query.state.error
      && query.state.data?.configured !== false ? 5000 : false,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
}

/**
 * Status line, viewport and controls shared by the dialog and the side-panel tab.
 * `connect` says whether a VNC connection may exist right now: every transition
 * to false disconnects, and every transition back mints a new single-use ticket.
 */
export function TaskBrowserViewer({ issueId, enabled, status, connect, viewportClassName }: {
  issueId: string; enabled: boolean; status: TaskBrowserStatusQuery; connect: boolean; viewportClassName: string;
}) {
  const queryClient = useQueryClient();
  const [attempt, setAttempt] = useState(0);
  const [connection, setConnection] = useState<"connecting" | "connected" | "failed">("connecting");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [fit, setFit] = useState(true);
  const [pasteNotice, setPasteNotice] = useState("");
  const operationPending = useRef(false);
  const replaying = useRef(false);
  const suppressMouseUp = useRef(false);
  const [firstClick, setFirstClick] = useState<{
    socket: BrowserRfb; canvas: HTMLCanvasElement; x: number; y: number; width: number; height: number;
  } | null>(null);
  const target = useRef<HTMLDivElement>(null);
  const rfb = useRef<BrowserRfb | null>(null);
  const session = status.data?.session;
  const active = isActiveTaskBrowserSession(session);
  const inputReady = enabled && connect && connection === "connected" && !status.error && !error && !busy
    && session?.state === "ready";
  const canTakeOver = inputReady && session.control.mode === "agent";
  const canInput = inputReady
    && session?.state === "ready" && session.control.mode === "human" && session.control.isMe;

  useEffect(() => {
    if (!connect || !enabled || session?.state !== "ready") return;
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
      // A disconnected canvas must not linger as a stale frame while hidden.
      target.current?.replaceChildren();
    };
  }, [connect, enabled, issueId, session?.id, session?.state, attempt]);
  useEffect(() => { if (rfb.current) rfb.current.viewOnly = !canInput; }, [canInput]);
  useEffect(() => { if (rfb.current) rfb.current.scaleViewport = fit; }, [fit, connection]);
  useEffect(() => {
    if (!firstClick || !canInput) return;
    setFirstClick(null);
    if (rfb.current !== firstClick.socket || !target.current?.contains(firstClick.canvas)) return;
    const { canvas } = firstClick;
    const bounds = canvas.getBoundingClientRect();
    const clientX = bounds.left + firstClick.x * bounds.width / firstClick.width;
    const clientY = bounds.top + firstClick.y * bounds.height / firstClick.height;
    // Companion noVNC 317a7e2824c0 handles canvas mousedown, then captures
    // window mouseup and proxies it back to the canvas, releasing its overlay.
    replaying.current = true;
    try {
      canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX, clientY }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX, clientY }));
    } finally { replaying.current = false; }
    canvas.focus();
  }, [firstClick, canInput]);

  // Keyboard fixes for the pinned noVNC/x11vnc pair (HOM-411). Capture runs before noVNC's
  // canvas listener; nothing is intercepted unless this user currently owns input.
  useEffect(() => {
    const viewport = target.current;
    if (!viewport || !canInput) return;
    const tap = (socket: BrowserRfb, keysym: number, code: string | null) => {
      socket.sendKey(keysym, code, true); socket.sendKey(keysym, code, false);
    };
    const keydown = (event: KeyboardEvent) => {
      const socket = rfb.current;
      if (!socket) return;
      const digit = taskBrowserKeypadDigit(event);
      if (digit || isTaskBrowserNumLock(event)) {
        event.preventDefault(); event.stopPropagation();
        if (digit) tap(socket, digit.keysym, digit.code);
        return;
      }
      // Hide the shortcut from noVNC without preventing it, so the browser fires a paste event.
      if (isTaskBrowserPasteShortcut(event)) event.stopPropagation();
    };
    const keyup = (event: KeyboardEvent) => {
      if (taskBrowserKeypadDigit(event) || isTaskBrowserNumLock(event)) { event.preventDefault(); event.stopPropagation(); }
    };
    const paste = (event: ClipboardEvent) => {
      const socket = rfb.current;
      if (!socket) return;
      event.preventDefault(); event.stopPropagation();
      const { keysyms, tooLong, beyondAscii } = taskBrowserPasteKeysyms(event.clipboardData?.getData("text/plain") ?? "");
      if (tooLong) { setPasteNotice(`貼上內容超過 ${TASK_BROWSER_PASTE_LIMIT} 字元，未送出。`); return; }
      // The paste shortcut's modifiers may already be held remotely; typed text must not combine with them.
      for (const modifier of TASK_BROWSER_MODIFIER_KEYSYMS) socket.sendKey(modifier, null, false);
      for (const keysym of keysyms) tap(socket, keysym, null);
      setPasteNotice(beyondAscii ? "已貼上；中文等非英數字元在遠端可能無法完整輸入，請確認結果。" : "");
    };
    viewport.addEventListener("keydown", keydown, true);
    viewport.addEventListener("keyup", keyup, true);
    viewport.addEventListener("paste", paste);
    return () => {
      viewport.removeEventListener("keydown", keydown, true);
      viewport.removeEventListener("keyup", keyup, true);
      viewport.removeEventListener("paste", paste);
    };
  }, [canInput]);
  useEffect(() => { if (!canInput) setPasteNotice(""); }, [canInput]);

  useEffect(() => {
    const viewport = target.current;
    if (!viewport) return;
    const press = (event: MouseEvent | TouchEvent) => {
      if (replaying.current) return;
      if (event instanceof MouseEvent && event.button !== 0) return;
      if (!(event instanceof MouseEvent) && event.touches.length !== 1) return;
      const canvas = event.target;
      if (!(canvas instanceof HTMLCanvasElement)) return;
      if (event instanceof MouseEvent) suppressMouseUp.current = canTakeOver || operationPending.current;
      if (operationPending.current) { event.preventDefault(); event.stopPropagation(); return; }
      if (!canTakeOver || !rfb.current) return;
      const point = event instanceof MouseEvent ? event : event.touches[0];
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      // Keep the same remote position if the status line or panel reflows.
      const click = { socket: rfb.current, canvas, x: point.clientX - bounds.left, y: point.clientY - bounds.top,
        width: bounds.width, height: bounds.height };
      event.preventDefault(); event.stopPropagation();
      void action(() => taskBrowserApi.control(issueId, { mode: "human" })).then(data => {
        if (rfb.current === click.socket && data?.session?.id === session?.id
          && data.session.state === "ready" && data.session.control.mode === "human" && data.session.control.isMe) {
          setFirstClick(click);
        }
      });
    };
    const release = (event: MouseEvent) => {
      if (!replaying.current && suppressMouseUp.current && event.button === 0) {
        suppressMouseUp.current = false;
        event.preventDefault(); event.stopPropagation();
      }
    };
    // Capture before noVNC's native handlers; non-passive touchstart also
    // suppresses the compatibility mouse click after a touch takeover.
    viewport.addEventListener("mousedown", press, true);
    viewport.addEventListener("mouseup", release, true);
    viewport.addEventListener("touchstart", press, { capture: true, passive: false });
    return () => {
      viewport.removeEventListener("mousedown", press, true);
      viewport.removeEventListener("mouseup", release, true);
      viewport.removeEventListener("touchstart", press, true);
    };
  });

  async function action(operation: () => Promise<unknown>) {
    if (operationPending.current) return;
    operationPending.current = true; setFirstClick(null);
    if (rfb.current) rfb.current.viewOnly = true;
    setBusy(true); setError("");
    try { await operation(); return (await status.refetch({ throwOnError: true })).data; }
    catch { setError("瀏覽器操作失敗；請重新整理狀態後確認控制權。"); }
    finally { operationPending.current = false; setBusy(false); }
  }
  async function refreshStatus() {
    if (operationPending.current) return;
    operationPending.current = true; setFirstClick(null);
    if (rfb.current) rfb.current.viewOnly = true;
    setBusy(true);
    try {
      const result = await status.refetch();
      if (!result.error) setError("");
    } finally { operationPending.current = false; setBusy(false); }
  }
  return <>
    {session?.takeoverRequest && <p className="text-sm font-medium">Agent 請你接手：{session.takeoverRequest.reason}</p>}
    <p role="status" className="text-sm text-muted-foreground">
      {!active ? "瀏覽器已關閉。" : session.state === "starting" ? "瀏覽器啟動中。"
        : !connect ? "已暫停連線；回到此分頁會重新連線。"
          : connection === "connecting" ? "正在連線…" : connection === "failed" ? "連線失效。"
            : canInput ? "你已接手，可輸入。" : session.control.mode === "human" ? "另一位使用者已接手；目前僅供觀看。" : canTakeOver ? "點擊畫面即可接手操作。" : "目前僅供觀看。"}
    </p>
    {(error || status.error) && <p role="alert" className="text-sm text-destructive">{error || "無法取得瀏覽器狀態，已停止輸入；請重新整理。"}</p>}
    {pasteNotice && <p role="status" className="text-sm text-muted-foreground">{pasteNotice}</p>}
    <div className={viewportClassName} data-task-browser-viewer="true" data-click-to-control={canTakeOver || undefined} aria-label="瀏覽器畫面" ref={target} />
    <div className="task-browser-controls flex flex-wrap items-center gap-2">
      <Button variant="ghost" size="sm" onClick={() => setFit(value => !value)}>{fit ? "放大至原始大小" : "縮放至符合視窗"}</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => { void refreshStatus(); setAttempt(value => value + 1); }}>重新連線</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void refreshStatus()}>重新整理狀態</Button>
    </div>
    <div className="task-browser-controls flex flex-wrap items-center justify-between gap-2">
      <Button variant="destructive" disabled={busy || !active} onClick={() => void action(async () => {
        await taskBrowserApi.close(issueId);
        void queryClient.invalidateQueries({
          queryKey: ["task-browser"], predicate: query => query.queryKey[1] !== issueId,
        });
      })}>關閉瀏覽器</Button>
      {session?.control.mode === "human" && session.control.isMe
        ? <Button disabled={busy || !!status.error || !active} onClick={() => void action(() => taskBrowserApi.control(issueId, { mode: "agent" }))}>交回</Button>
        : <Button disabled={busy || !!status.error || session?.state !== "ready" || connection !== "connected" || !connect} onClick={() => void action(() => taskBrowserApi.control(issueId, { mode: "human" }))}>接手</Button>}
    </div>
  </>;
}

export function TaskBrowser({ issueId, enabled }: { issueId: string; enabled: boolean }) {
  const [open, setOpen] = useState(false);
  const status = useTaskBrowserStatus(issueId, enabled);
  const session = status.data?.session;
  const active = isActiveTaskBrowserSession(session);
  async function refreshStatus() { await status.refetch(); }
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
        <TaskBrowserViewer issueId={issueId} enabled={enabled} status={status} connect={open} viewportClassName="task-browser-viewport" />
      </DialogContent>
    </Dialog>
  </div>;
}

/**
 * Side-panel tab body (HOM-1101). Only the active tab is mounted, so switching
 * away unmounts and disconnects the viewer; a hidden page also disconnects.
 */
export function TaskBrowserTabContent({ issueId, enabled, expectedProfile, onOpen, opening = false, openError }: {
  issueId: string;
  enabled: boolean;
  expectedProfile?: string;
  onOpen?: () => void;
  opening?: boolean;
  openError?: Error | null;
}) {
  const status = useTaskBrowserStatus(issueId, enabled);
  const visibility = usePageVisibility();
  const session = status.data?.session;
  const notice = (text: string) => <p role="status" className="p-4 text-sm text-muted-foreground">{text}</p>;
  if (!enabled) return notice("此帳號無法使用任務瀏覽器。");
  if (!status.data || (onOpen && status.error && !isActiveTaskBrowserSession(session))) {
    return status.error
      ? <div className="flex items-center gap-2 p-4 text-sm text-destructive" role="alert">
        {openError?.message ?? "無法取得瀏覽器狀態。"}<Button variant="ghost" size="sm" onClick={() => void status.refetch()}>重新整理</Button>
      </div>
      : notice("正在載入瀏覽器狀態…");
  }
  if (status.data.configured === false) return notice("任務瀏覽器未啟用。");
  if (opening) return notice("Linux Chrome 啟動中…");
  if (expectedProfile && session?.profile !== expectedProfile) return notice("此設定檔的瀏覽器工作階段已關閉。");
  if (onOpen && status.data.personalProfile) {
    if (session && session.state === "closing") return notice("瀏覽器正在關閉。");
    if (session && (!session.consent || session.profile !== status.data.personalProfile.name)) {
      return notice("此任務已有其他瀏覽器工作階段。請關閉該瀏覽器後再開啟 Linux Chrome。");
    }
    if (!session) return <div className="flex flex-col items-start gap-2 p-4">
      {openError && <p role="alert" className="text-sm text-destructive">{openError.message}</p>}
      <Button onClick={onOpen}>開啟 Linux Chrome</Button>
    </div>;
  }
  if (!isActiveTaskBrowserSession(session)) return notice("瀏覽器已關閉。");
  return <div className="flex h-full min-h-0 min-w-0 flex-col gap-2 overflow-y-auto p-2">
    {session.pageTitle && <p className="truncate text-sm font-medium" title={session.pageTitle}>{session.pageTitle}</p>}
    <TaskBrowserViewer issueId={issueId} enabled={enabled} status={status} connect={visibility.visible}
      viewportClassName="task-browser-viewport task-browser-viewport-panel" />
  </div>;
}
