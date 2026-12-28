import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Monitor } from "lucide-react";
import { TASK_BROWSER_LINUX_LABEL, taskBrowserTiny11ControlErrorCodeSchema, type TaskBrowserSession, type TaskBrowserStatus } from "@paperclipai/shared";
import { errorCodes } from "@/api/errors";
import { taskBrowserApi } from "@/api/task-browser";
import { usePageVisibility } from "@/lib/page-visibility";
import { loadBrowserRfb, type BrowserRfb } from "@/lib/task-browser-rfb";
import {
  TASK_BROWSER_BACKSPACE_KEYSYM, TASK_BROWSER_MODIFIER_KEYSYMS, TASK_BROWSER_PASTE_LIMIT, TASK_BROWSER_RETURN_KEYSYM,
  TINY11_CLIPBOARD_LIMIT_BYTES, TINY11_PASTE_KEY_DELAY_MS,
  isTaskBrowserNumLock, isTaskBrowserPasteShortcut, taskBrowserKeypadDigit, taskBrowserPasteKeysyms, taskBrowserTextKeysyms,
  tiny11ClipboardTooLarge, tiny11PasteKeys, tiny11TextKeyEvents,
} from "@/lib/task-browser-keys";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type TaskBrowserStatusQuery = UseQueryResult<TaskBrowserStatus, Error>;

export function isActiveTaskBrowserSession(session: TaskBrowserSession | null | undefined): session is TaskBrowserSession {
  return !!session && (session.state === "starting" || session.state === "ready");
}

function viewerLabel(status: TaskBrowserStatus | undefined) {
  return status?.session?.label ?? (status?.session?.consent ? status.personalProfile?.label ?? TASK_BROWSER_LINUX_LABEL : "瀏覽器");
}

export function useOpenTaskBrowser(issueId: string, status: TaskBrowserStatusQuery) {
  const queryClient = useQueryClient();
  const queryKey = ["task-browser", issueId];
  const pending = useRef(false);
  const mutation = useMutation({
    mutationFn: (desktop: string | undefined) => desktop ? taskBrowserApi.open(issueId, desktop) : taskBrowserApi.open(issueId),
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
    mutation.mutate(undefined);
  }
  function openAlternate(name: string, onSuccess: () => void, onError: (error: Error) => void) {
    if (pending.current || status.error || !status.data?.configured || status.data.personalProfile?.alternate?.name !== name) return;
    pending.current = true;
    mutation.mutate(name, { onSuccess, onError });
  }
  return { open, openAlternate, isPending: mutation.isPending, error: mutation.error };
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

/** Waits between automatic reconnects (VNC) and status retries; the last value repeats. */
const RETRY_DELAYS_MS = [1000, 2000, 5000, 10_000, 30_000];
/** Extra attempts for an automatic release whose request failed. */
const RELEASE_RETRY_DELAYS_MS = [1000, 3000];
const retryDelay = (failures: number) => RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)]!;

function newViewerId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
}

/**
 * Returns one control episode to the agent. It runs after the viewer unmounts too;
 * the server ignores a lease that is no longer current, so a retry is always safe.
 */
async function releaseTaskBrowserLease(issueId: string, lease: string) {
  for (let attempt = 0; ; attempt++) {
    try { await taskBrowserApi.release(issueId, lease); return; }
    catch {
      if (attempt >= RELEASE_RETRY_DELAYS_MS.length) return;
      await new Promise(resolve => setTimeout(resolve, RELEASE_RETRY_DELAYS_MS[attempt]));
    }
  }
}

// Keep one deletable character in the local field even when the remote field is empty.
const MOBILE_INPUT_SENTINEL = "\u200b";

function bindMobileInput(field: HTMLTextAreaElement, canSend: () => boolean,
  send: (keysyms: number[]) => void, typeText: (text: string) => void, pasteText: (text: string) => void) {
  let composing = false;
  const ready = () => canSend() && field.ownerDocument.activeElement === field;
  const reset = () => {
    field.value = MOBILE_INPUT_SENTINEL;
    field.setSelectionRange(field.value.length, field.value.length);
  };
  const focus = () => { composing = false; reset(); };
  const compositionStart = () => { composing = ready(); };
  const compositionEnd = (event: CompositionEvent) => {
    if (!composing) return;
    composing = false;
    if (!ready()) return;
    typeText(event.data);
    reset();
  };
  const edit = (event: InputEvent) => {
    if (!ready() || composing || event.isComposing) return;
    const before = event.type === "beforeinput";
    // Non-cancelable edits are handled by the subsequent input event.
    if (before && !event.cancelable) return;
    switch (event.inputType) {
      case "deleteContentBackward":
        send([TASK_BROWSER_BACKSPACE_KEYSYM]);
        break;
      case "insertLineBreak":
      case "insertParagraph":
        send([TASK_BROWSER_RETURN_KEYSYM]);
        break;
      case "insertText":
      case "insertReplacementText":
      case "insertFromPaste": {
        const data = event.data ?? event.dataTransfer?.getData("text/plain");
        if (data == null && before) return;
        const text = data ?? field.value.replace(MOBILE_INPUT_SENTINEL, "");
        if (event.inputType === "insertFromPaste") pasteText(text);
        else typeText(text);
        break;
      }
      default:
        if (!before) reset();
        return;
    }
    if (before) event.preventDefault();
    reset();
  };
  const paste = (event: ClipboardEvent) => {
    if (!ready() || composing || !event.clipboardData) return;
    // Cancel native insertion so this paste does not also produce an input event.
    event.preventDefault();
    pasteText(event.clipboardData.getData("text/plain"));
    reset();
  };
  field.addEventListener("focus", focus);
  field.addEventListener("compositionstart", compositionStart);
  field.addEventListener("compositionend", compositionEnd);
  field.addEventListener("beforeinput", edit);
  field.addEventListener("input", edit);
  field.addEventListener("paste", paste);
  return () => {
    field.removeEventListener("focus", focus);
    field.removeEventListener("compositionstart", compositionStart);
    field.removeEventListener("compositionend", compositionEnd);
    field.removeEventListener("beforeinput", edit);
    field.removeEventListener("input", edit);
    field.removeEventListener("paste", paste);
    field.blur();
  };
}

/**
 * Status line and viewport shared by the dialog and the side-panel tab.
 * `connect` says whether a VNC connection may exist right now: every transition
 * to false disconnects, and every transition back mints a new single-use ticket.
 *
 * HOM-1173: a press on the screen takes control for this viewer. Control returns
 * to the agent when the user presses outside the `data-task-browser-region`
 * ancestor, leaves the panel (unmount) or leaves the page; a lost connection
 * returns it on the server after a grace period unless this viewer reconnects.
 */
export function TaskBrowserViewer({ issueId, enabled, status, connect, viewportClassName }: {
  issueId: string; enabled: boolean; status: TaskBrowserStatusQuery; connect: boolean; viewportClassName: string;
}) {
  const [viewerId] = useState(newViewerId);
  const [attempt, setAttempt] = useState(0);
  const [connection, setConnection] = useState<"connecting" | "connected" | "failed">("connecting");
  const [takeError, setTakeError] = useState<{ sessionId: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [lease, setLease] = useState<string | null>(null);
  const [pasteNotice, setPasteNotice] = useState("");
  const operationPending = useRef(false);
  const replaying = useRef(false);
  const suppressMouseUp = useRef(false);
  const mounted = useRef(true);
  /** The lease this viewer holds, with the task it belongs to. */
  const held = useRef<{ issueId: string; lease: string } | null>(null);
  /** When this viewer got its lease; only status read after it can end the lease. */
  const leaseAt = useRef(0);
  /** Changes on every leave, so a take that finishes later releases its lease at once. */
  const episode = useRef(0);
  const reconnects = useRef(0);
  const statusRetries = useRef(0);
  const [firstClick, setFirstClick] = useState<{
    socket: BrowserRfb; canvas: HTMLCanvasElement; x: number; y: number; width: number; height: number;
  } | null>(null);
  const target = useRef<HTMLDivElement>(null);
  const mobileInput = useRef<HTMLTextAreaElement>(null);
  const rfb = useRef<BrowserRfb | null>(null);
  const session = status.data?.session;
  const active = isActiveTaskBrowserSession(session);
  const label = viewerLabel(status.data);
  const tiny11 = session?.backend === "tiny11";
  const backendStatus = tiny11 ? session.backendStatus : null;
  const inputReady = enabled && connect && connection === "connected" && !status.error && !busy && backendStatus?.state !== "offline"
    && session?.state === "ready";
  const holding = !!lease && session?.control.mode === "human" && session.control.isMe && session.control.lease === lease;
  const canInput = inputReady && holding;
  // This user's control held by another viewer (or left unbound) can move here; another person's cannot.
  const canTakeOver = inputReady && !holding && (session.control.mode === "agent" || session.control.isMe);

  const leave = useRef(() => {});
  leave.current = () => {
    episode.current += 1;
    setFirstClick(null);
    if (rfb.current) rfb.current.viewOnly = true;
    mobileInput.current?.blur();
    const current = held.current;
    held.current = null;
    if (!current) return;
    setLease(null);
    void releaseTaskBrowserLease(current.issueId, current.lease).then(() => {
      if (mounted.current) void status.refetch();
    });
  };
  useEffect(() => {
    mounted.current = true;
    const pageHide = () => leave.current();
    // Capture, so a press that another handler stops still counts as leaving.
    const pointerDown = (event: PointerEvent) => {
      if (!held.current && !operationPending.current) return;
      const region = target.current?.closest("[data-task-browser-region]") ?? target.current;
      if (!region || !(event.target instanceof Node) || region.contains(event.target)) return;
      leave.current();
    };
    window.addEventListener("pagehide", pageHide);
    document.addEventListener("pointerdown", pointerDown, true);
    return () => {
      mounted.current = false;
      window.removeEventListener("pagehide", pageHide);
      document.removeEventListener("pointerdown", pointerDown, true);
      leave.current();
    };
  }, []);
  // Control changed elsewhere (automatic release, another viewer, a new session): this lease is over.
  // The query state reaches this component after `refetch()` resolves, so ignore status read before the take.
  useEffect(() => {
    if (!lease || busy || status.error || !status.data || status.dataUpdatedAt <= leaseAt.current) return;
    const control = status.data.session?.control;
    if (control?.mode === "human" && control.isMe && control.lease === lease) return;
    if (held.current?.lease === lease) held.current = null;
    setLease(null);
  }, [lease, busy, status.error, status.data, status.dataUpdatedAt]);
  // Polling stops on a status failure; retry it while this viewer is shown.
  useEffect(() => {
    if (!status.error) { statusRetries.current = 0; return; }
    if (!enabled || !connect) return;
    const timer = setTimeout(() => void status.refetch(), retryDelay(statusRetries.current++));
    return () => clearTimeout(timer);
  }, [status.error, status.errorUpdatedAt, enabled, connect]);

  useEffect(() => {
    if (!connect || !enabled || session?.state !== "ready") return;
    let disposed = false;
    let socket: BrowserRfb | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setConnection("connecting");
    const connected = () => { if (!disposed) { reconnects.current = 0; setConnection("connected"); } };
    const failed = () => {
      if (socket) socket.viewOnly = true;
      if (disposed || retry) return;
      mobileInput.current?.blur();
      setConnection("failed"); setFirstClick(null);
      retry = setTimeout(() => setAttempt(value => value + 1), retryDelay(reconnects.current++));
    };
    void (async () => {
      const Rfb = await loadBrowserRfb();
      if (disposed) return;
      const ticket = await taskBrowserApi.ticket(issueId, viewerId);
      if (disposed || !target.current) return;
      const url = new URL(ticket.wsPath, window.location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      socket = new Rfb(target.current, url.toString());
      socket.viewOnly = true; socket.scaleViewport = true; socket.resizeSession = false;
      // Tiny11's QEMU sends no cursor shape, so noVNC hides the local pointer and the guest's
      // drawn cursor trails each move by a frame round trip. The dot marks the hotspot locally
      // until the server sends a visible shape (HOM-1256).
      socket.showDotCursor = tiny11;
      rfb.current = socket;
      socket.addEventListener("connect", connected);
      socket.addEventListener("disconnect", failed);
      socket.addEventListener("securityfailure", failed);
    })().catch(failed);
    return () => {
      disposed = true;
      clearTimeout(retry);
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
  }, [connect, enabled, issueId, viewerId, session?.id, session?.state, tiny11, attempt]);
  useEffect(() => { if (rfb.current) rfb.current.viewOnly = !canInput; }, [canInput]);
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
  // Tiny11 pastes natively through the guest clipboard and Ctrl+V (Owner 2026-12-12).
  useEffect(() => {
    const viewport = target.current;
    if (!viewport || !canInput) return;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    // Whether the local Left Control is down, so Tiny11's Ctrl+V leaves it pressed for the next shortcut.
    let controlLeft = false;
    const tap = (socket: BrowserRfb, keysym: number, code: string | null) => {
      socket.sendKey(keysym, code, true); socket.sendKey(keysym, code, false);
    };
    const releaseModifiers = (socket: BrowserRfb) => {
      // The remote may still hold modifiers from the local keyboard or paste shortcut.
      for (const modifier of TASK_BROWSER_MODIFIER_KEYSYMS) socket.sendKey(modifier, null, false);
    };
    const send = (socket: BrowserRfb, keysyms: number[]) => {
      releaseModifiers(socket);
      for (const keysym of keysyms) tap(socket, keysym, null);
    };
    const nativePaste = (socket: BrowserRfb, text: string) => {
      if (!text) return;
      if (tiny11ClipboardTooLarge(text)) {
        setPasteNotice(`貼上內容超過 ${TINY11_CLIPBOARD_LIMIT_BYTES / 1024} KB，未送出。`);
        return;
      }
      setPasteNotice("");
      socket.clipboardPasteFrom(text);
      // The guest fetches the text through this viewer when Ctrl+V reads the new clipboard.
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (rfb.current !== socket) return;
        for (const [keysym, code, down] of tiny11PasteKeys(controlLeft)) socket.sendKey(keysym, code, down);
      }, TINY11_PASTE_KEY_DELAY_MS);
      timers.add(timer);
    };
    const pasteText = (socket: BrowserRfb, text: string) => {
      if (tiny11) { nativePaste(socket, text); return; }
      const { keysyms, tooLong, beyondAscii } = taskBrowserPasteKeysyms(text);
      if (tooLong) { setPasteNotice(`貼上內容超過 ${TASK_BROWSER_PASTE_LIMIT} 字元，未送出。`); return; }
      send(socket, keysyms);
      setPasteNotice(beyondAscii ? "已貼上；中文等非英數字元在遠端可能無法完整輸入，請確認結果。" : "");
    };
    const typeText = (socket: BrowserRfb, text: string) => {
      if (!tiny11) {
        const keysyms = taskBrowserTextKeysyms(text);
        if (keysyms.length) send(socket, keysyms);
        return;
      }
      const events = tiny11TextKeyEvents(text);
      if (!events) { nativePaste(socket, text); return; }
      if (!events.length) return;
      releaseModifiers(socket);
      for (const [keysym, code, down] of events) socket.sendKey(keysym, code, down);
    };
    const trackControl = (event: KeyboardEvent) => {
      controlLeft = event.code === "ControlLeft" ? event.type === "keydown" : controlLeft && event.ctrlKey;
    };
    const keydown = (event: KeyboardEvent) => {
      trackControl(event);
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
      trackControl(event);
      if (taskBrowserKeypadDigit(event) || isTaskBrowserNumLock(event)) { event.preventDefault(); event.stopPropagation(); }
    };
    // noVNC releases every key when its canvas loses focus.
    const focusOut = () => { controlLeft = false; };
    const paste = (event: ClipboardEvent) => {
      const socket = rfb.current;
      if (!socket) return;
      event.preventDefault(); event.stopPropagation();
      pasteText(socket, event.clipboardData?.getData("text/plain") ?? "");
    };
    const field = mobileInput.current;
    const socket = rfb.current;
    const unbindMobileInput = field && socket ? bindMobileInput(field,
      () => rfb.current === socket && !socket.viewOnly,
      keysyms => send(socket, keysyms),
      text => typeText(socket, text),
      text => pasteText(socket, text),
    ) : undefined;
    viewport.addEventListener("keydown", keydown, true);
    viewport.addEventListener("keyup", keyup, true);
    viewport.addEventListener("focusout", focusOut);
    viewport.addEventListener("paste", paste);
    return () => {
      for (const timer of timers) clearTimeout(timer);
      unbindMobileInput?.();
      viewport.removeEventListener("keydown", keydown, true);
      viewport.removeEventListener("keyup", keyup, true);
      viewport.removeEventListener("focusout", focusOut);
      viewport.removeEventListener("paste", paste);
    };
  }, [canInput, tiny11]);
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
      void takeControl(click);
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

  async function takeControl(click: NonNullable<typeof firstClick>) {
    if (operationPending.current || !session) return;
    operationPending.current = true; setFirstClick(null); setTakeError(null);
    if (rfb.current) rfb.current.viewOnly = true;
    setBusy(true);
    const started = episode.current;
    const sessionId = session.id;
    const genericError = "無法接手，請再點一次畫面。";
    try {
      let granted: string | undefined;
      try { granted = (await taskBrowserApi.take(issueId, viewerId)).lease; }
      catch (error) {
        if (episode.current === started) {
          const known = errorCodes(error).some(code => taskBrowserTiny11ControlErrorCodeSchema.safeParse(code).success);
          setTakeError({ sessionId, message: known && error instanceof Error ? error.message : genericError });
        }
        return;
      }
      if (!granted) { setTakeError({ sessionId, message: genericError }); return; }
      if (episode.current !== started) { void releaseTaskBrowserLease(issueId, granted); return; }
      held.current = { issueId, lease: granted };
      leaseAt.current = Date.now();
      setLease(granted);
      // Replay the first press only when fresh status confirms this lease and the same connection.
      const fresh = (await status.refetch()).data?.session;
      const control = fresh?.control;
      if (episode.current === started && rfb.current === click.socket && fresh && fresh.id === sessionId
        && fresh.state === "ready" && control?.mode === "human" && control.isMe && control.lease === granted) {
        setFirstClick(click);
      }
    } finally { operationPending.current = false; setBusy(false); }
  }
  let statusText = "目前僅供觀看。";
  if (!active) statusText = `${label}已關閉。`;
  else if (backendStatus?.state === "offline") statusText = `${label} 目前離線（VM 或接手服務未執行）。`;
  else if (session.state === "starting") statusText = `${label}啟動中。`;
  else if (!connect) statusText = "已暫停連線；回到此分頁會重新連線。";
  else if (connection === "connecting") statusText = "正在連線…";
  else if (connection === "failed") statusText = tiny11 ? `${label} 畫面離線，正在重新連線…` : "連線中斷，正在重新連線…";
  else if (busy) statusText = "正在接手…";
  else if (canInput) statusText = "你正在操作；點畫面外或離開此面板會自動交回 Agent。";
  else if (session.control.mode === "human" && !session.control.isMe) statusText = "另一位使用者正在操作；目前僅供觀看。";
  else if (backendStatus?.holder === "agent") statusText = `Agent 正在操作 ${label}。`;
  else if (backendStatus?.holder === "external") statusText = `${label} 正由其他入口使用。`;
  else if (backendStatus?.holder === "human" && session.control.mode !== "human") statusText = `有使用者正在操作 ${label}。`;
  else if (canTakeOver) statusText = session.control.mode === "human"
    ? "你在其他畫面持有控制權；點擊畫面即可改在此操作。" : "點擊畫面即可接手操作。";
  return <>
    {session?.takeoverRequest && <p className="text-sm font-medium">Agent 請你接手：{session.takeoverRequest.reason}</p>}
    <p role="status" className="text-sm text-muted-foreground">{statusText}</p>
    {status.error
      ? <p role="alert" className="text-sm text-destructive">無法取得瀏覽器狀態，已停止輸入；正在重試。</p>
      : takeError && takeError.sessionId === session?.id && <p role="alert" className="text-sm text-destructive">{takeError.message}</p>}
    {pasteNotice && <p role="status" className="text-sm text-muted-foreground">{pasteNotice}</p>}
    {canInput && <div className="relative hidden w-fit any-pointer-coarse:inline-flex">
      <Button variant="outline" type="button" className="h-11" onClick={() => mobileInput.current?.focus({ preventScroll: true })}>鍵盤</Button>
      {/* While focused, this touch target also opens the system paste menu on long press. */}
      <textarea ref={mobileInput} aria-label="遠端瀏覽器輸入" tabIndex={-1} rows={1} inputMode="text" enterKeyHint="enter"
        autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
        className="pointer-events-none absolute inset-0 size-full resize-none border-0 bg-transparent text-base text-transparent caret-transparent focus:pointer-events-auto" />
    </div>}
    <div className={viewportClassName} data-task-browser-viewer="true" data-click-to-control={canTakeOver || undefined} aria-label="瀏覽器畫面" ref={target} />
  </>;
}

export function TaskBrowser({ issueId, enabled }: { issueId: string; enabled: boolean }) {
  const [open, setOpen] = useState(false);
  const status = useTaskBrowserStatus(issueId, enabled);
  const session = status.data?.session;
  const label = viewerLabel(status.data);
  const active = isActiveTaskBrowserSession(session);
  async function refreshStatus() { await status.refetch(); }
  if (!enabled) return null;
  if (status.error && !open) return <div className="flex items-center gap-2 text-sm text-destructive" role="alert">
    無法取得瀏覽器狀態。<Button variant="ghost" size="sm" onClick={() => void refreshStatus()}>重新整理</Button>
  </div>;
  if (!active && !open) return null;
  return <div className="flex flex-col gap-2">
    <Button variant={session?.takeoverRequest ? "default" : "outline"} size="sm" onClick={() => setOpen(true)}>
      <Monitor className="size-4" />{session?.takeoverRequest && "Agent 請你接手 · "}{label === "瀏覽器" ? "查看瀏覽器" : `查看 ${label}`}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="task-browser-dialog" aria-modal="true" data-task-browser-region="">
        <DialogHeader>
          <DialogTitle>{label === "瀏覽器" ? "任務瀏覽器" : label}</DialogTitle>
          <DialogDescription>{session?.pageTitle || `觀看 Agent 目前的 ${label}，點擊畫面即可操作。關閉後自動交回 Agent。`}</DialogDescription>
        </DialogHeader>
        <TaskBrowserViewer issueId={issueId} enabled={enabled} status={status} connect={open} viewportClassName="task-browser-viewport" />
      </DialogContent>
    </Dialog>
  </div>;
}

/**
 * Side-panel tab body (HOM-1101). Only the active tab is mounted, so switching
 * away unmounts and disconnects the viewer; a hidden page also disconnects.
 * HOM-1173: a press anywhere outside this tab body returns control to the agent.
 */
export function TaskBrowserTabContent({ issueId, enabled, expectedProfile, expectedLabel, onOpen, opening = false, openError }: {
  issueId: string;
  enabled: boolean;
  expectedProfile?: string;
  expectedLabel?: string;
  onOpen?: () => void;
  opening?: boolean;
  openError?: Error | null;
}) {
  const status = useTaskBrowserStatus(issueId, enabled);
  const visibility = usePageVisibility();
  const session = status.data?.session;
  const personalLabel = status.data?.personalProfile?.label ?? TASK_BROWSER_LINUX_LABEL;
  const label = session?.label ?? (onOpen || expectedProfile ? personalLabel : viewerLabel(status.data));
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
  if (opening) return notice(`${label} 啟動中…`);
  if (expectedProfile && session?.profile !== expectedProfile) {
    return notice(expectedLabel ? `${expectedLabel} 工作階段已關閉。` : "此設定檔的瀏覽器工作階段已關閉。");
  }
  if (onOpen && status.data.personalProfile) {
    if (session && session.state === "closing") return notice(`${label}正在關閉。`);
    if (session && (!session.consent || session.profile !== status.data.personalProfile.name)) {
      return notice(`此任務已有其他瀏覽器工作階段。請關閉該瀏覽器後再開啟 ${personalLabel}。`);
    }
    if (!session) return <div className="flex flex-col items-start gap-2 p-4">
      {openError && <p role="alert" className="text-sm text-destructive">{openError.message}</p>}
      <Button onClick={onOpen}>開啟 {label}</Button>
    </div>;
  }
  if (!isActiveTaskBrowserSession(session)) return notice(`${label}已關閉。`);
  return <div className="flex h-full min-h-0 min-w-0 flex-col gap-2 overflow-y-auto p-2" data-task-browser-region="">
    {session.pageTitle && <p className="truncate text-sm font-medium" title={session.pageTitle}>{session.pageTitle}</p>}
    <TaskBrowserViewer issueId={issueId} enabled={enabled} status={status} connect={visibility.visible}
      viewportClassName="task-browser-viewport task-browser-viewport-panel" />
  </div>;
}
