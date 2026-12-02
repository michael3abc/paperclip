import { Terminal, type ILink } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { HostTerminalClientFrame, HostTerminalServerFrame, HostTerminalSession } from "@paperclipai/shared";

const reasons: Record<string, string> = {
  idle_timeout: "閒置 30 分鐘，已關閉。", max_duration: "已達 12 小時上限。",
  shell_exit: "Shell 已結束。", client_closed: "連線已關閉。", client_error: "連線中斷。",
  server_shutdown: "伺服器已關閉連線。", invalid_frame: "連線授權或訊框無效。",
  auth_timeout: "連線授權逾時。", startup_failed: "終端啟動失敗。請檢查主機設定。",
  process_error: "終端程序失敗。", input_overflow: "輸入超過連線容量。", output_overflow: "輸出超過連線容量。",
};

const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
const pasteKey = mac ? "⌘V" : "Ctrl+V";
const linkHint = mac ? "⌘+點擊開啟連結" : "Ctrl+點擊開啟連結";
/** Keys typed after a right-click paste wait this long for the clipboard. */
const PASTE_WAIT_MS = 10_000;
/** Rows scanned on each side of the hovered row for a wrapped URL. */
const LINK_SCAN_ROWS = 64;
const urlPattern = /https?:\/\/[^\s"'<>`]+/g;
const closers: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const count = (text: string, char: string) => text.split(char).length - 1;

/** Drops sentence punctuation and unbalanced closing brackets after a URL. */
function trimUrl(text: string) {
  for (;;) {
    const last = text.at(-1) ?? "";
    const opener = closers[last];
    if (".,;:!?".includes(last) || (opener && count(text, opener) < count(text, last))) text = text.slice(0, -1);
    else return text;
  }
}
function openLink(text: string) {
  try {
    const url = new URL(text);
    if (url.protocol === "http:" || url.protocol === "https:") window.open(url.href, "_blank", "noopener,noreferrer");
  } catch {
    // Not a URL.
  }
}

export type HostTerminalPhase = "connecting" | "ready" | "closed";
export type HostTerminalStatus = { phase: HostTerminalPhase; message: string };

/**
 * One xterm and its socket. It is independent of React: a view attaches and
 * detaches it, so leaving a page does not have to end the shell. Contents stay
 * in memory only.
 */
export class HostTerminalConnection {
  private element = document.createElement("div");
  private term = new Terminal({ cursorBlink: true, scrollback: 1000, rightClickSelectsWord: false });
  private addon = new FitAddon();
  private observer = new ResizeObserver(() => this.fit());
  private ws: WebSocket;
  private opened = false;
  private ready = false;
  private ended = false;
  /** Keys typed while a right-click paste waits for the clipboard; they follow the pasted text. */
  private held: string[] | null = null;
  /** The view showing this terminal reports clipboard problems. */
  private notify: ((message: string) => void) | null = null;

  constructor(session: HostTerminalSession, private onStatus: (status: HostTerminalStatus) => void) {
    this.element.className = "h-full w-full";
    this.term.loadAddon(this.addon);
    this.term.onData(data => this.input(data));
    // Ctrl+click (⌘+click) opens a URL, including one wrapped across rows.
    this.term.registerLinkProvider({ provideLinks: (y, callback) => callback(this.links(y)) });
    // Ctrl+V is the browser's paste. Ctrl+C always reaches the shell as an interrupt;
    // copy with the right mouse button instead.
    this.term.attachCustomKeyEventHandler(event => {
      if (event.type !== "keydown" || !event.ctrlKey || event.altKey || event.shiftKey) return true;
      return event.key.toLowerCase() !== "v";
    });
    // Mouse right-click copies the selection, or pastes when nothing is selected.
    // Touch long-press keeps the platform menu.
    this.element.addEventListener("contextmenu", event => {
      if ((event as PointerEvent).pointerType === "touch") return;
      event.preventDefault();
      event.stopPropagation();
      void this.rightClick();
    }, true);
    const url = new URL(session.wsPath, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => this.send({ type: "auth", sessionId: session.id, token: session.token });
    ws.onmessage = event => {
      if (this.ended) return;
      try {
        const frame: HostTerminalServerFrame = JSON.parse(event.data);
        if (frame.type === "ready") {
          this.ready = true;
          this.onStatus({ phase: "ready", message: "已連線" });
          this.fit();
          this.focus();
        } else if (frame.type === "output") this.term.write(frame.data);
        else if (frame.type === "closed") {
          this.end(`${reasons[frame.reason] ?? "終端已關閉。"}${frame.exitCode !== null ? ` (exit ${frame.exitCode})` : ""}`);
        }
      } catch { this.end("終端傳回無效訊框。"); ws.close(); }
    };
    ws.onerror = () => this.end(this.ready
      ? "連線中斷；重新連線會開啟新 shell。"
      : "連線失敗，請重新連線。請確認是用 Paperclip 的公開網址開啟（區網 IP 無法連線終端）。");
    ws.onclose = () => this.end("連線已中斷；重新連線會開啟新 shell。");
  }

  private send(frame: HostTerminalClientFrame) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame));
  }
  private end(message: string) {
    if (this.ended) return;
    this.ended = true; this.ready = false;
    this.onStatus({ phase: "closed", message });
  }
  private fit() {
    if (!this.opened || !this.element.clientWidth || !this.element.clientHeight) return;
    this.addon.fit();
    if (this.ready) this.send({ type: "resize", cols: Math.min(500, Math.max(2, this.term.cols)), rows: Math.min(300, Math.max(1, this.term.rows)) });
  }

  private links(y: number): ILink[] | undefined {
    const buffer = this.term.buffer.active;
    const row = y - 1;
    let first = row, last = row;
    while (first > 0 && row - first < LINK_SCAN_ROWS && buffer.getLine(first)?.isWrapped) first--;
    while (last - row < LINK_SCAN_ROWS && buffer.getLine(last + 1)?.isWrapped) last++;
    // One entry per UTF-16 unit of `text`, so a match index maps back to its cell.
    const cells: { x: number; y: number; width: number }[] = [];
    const reuse = buffer.getNullCell();
    let text = "";
    for (let lineY = first; lineY <= last; lineY++) {
      const line = buffer.getLine(lineY);
      if (!line) break;
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x, reuse);
        const width = cell?.getWidth() ?? 1;
        if (width === 0) continue;
        const chars = cell?.getChars() || " ";
        for (let i = 0; i < chars.length; i++) cells.push({ x, y: lineY, width });
        text += chars;
      }
    }
    const links: ILink[] = [];
    for (const match of text.matchAll(urlPattern)) {
      const url = trimUrl(match[0]);
      const start = cells[match.index], end = cells[match.index + url.length - 1];
      if (!start || !end || start.y > row || end.y < row) continue;
      links.push({
        text: url,
        range: { start: { x: start.x + 1, y: start.y + 1 }, end: { x: end.x + end.width, y: end.y + 1 } },
        activate: (event, link) => { if (event.ctrlKey || event.metaKey) openLink(link); },
        hover: () => { this.element.title = linkHint; },
        leave: () => { this.element.removeAttribute("title"); },
      });
    }
    return links.length ? links : undefined;
  }

  private async rightClick() {
    if (this.term.hasSelection()) {
      try {
        await navigator.clipboard.writeText(this.term.getSelection());
        this.term.clearSelection();
      } catch {
        this.notify?.("無法複製到剪貼簿。");
      }
    } else if (this.ready && !this.held) await this.pasteClipboard();
    this.focus();
  }

  /**
   * Reading the clipboard is asynchronous and may wait for the browser's
   * permission prompt. Keys typed meanwhile, such as Enter, are held so they
   * reach the shell after the pasted text, not before it.
   */
  private async pasteClipboard() {
    const held: string[] = [];
    this.held = held;
    const timer = setTimeout(() => {
      if (this.held !== held) return;
      this.release(held);
      this.notify?.(`等候剪貼簿逾時，這次沒有貼上。請再貼一次，或按 ${pasteKey}。`);
    }, PASTE_WAIT_MS);
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      if (this.held === held) this.notify?.(`無法讀取剪貼簿，這次沒有貼上。請按 ${pasteKey}，或在瀏覽器的網站設定允許剪貼簿。`);
    } finally {
      clearTimeout(timer);
    }
    // After a timeout the held keys already went out; a late paste would land after them.
    if (this.held !== held) return;
    this.release(held, text);
  }
  private release(held: string[], text = "") {
    this.held = null;
    if (text) this.term.paste(text);
    for (const data of held) this.input(data);
  }

  input(data: string) {
    if (!this.ready) return;
    if (this.held) this.held.push(data);
    else this.send({ type: "input", data });
  }
  focus() { if (this.opened && this.element.clientWidth && this.element.clientHeight) this.term.focus(); }
  attach(node: HTMLElement, notify?: (message: string) => void) {
    this.notify = notify ?? null;
    node.appendChild(this.element);
    if (!this.opened) {
      const style = getComputedStyle(this.element);
      this.term.options.fontFamily = style.fontFamily;
      this.term.options.fontSize = Number.parseFloat(style.fontSize);
      this.term.options.theme = {
        background: style.getPropertyValue("--host-terminal-background").trim(),
        foreground: style.getPropertyValue("--host-terminal-foreground").trim(),
        cursor: style.getPropertyValue("--host-terminal-foreground").trim(),
      };
      this.term.open(this.element);
      this.opened = true;
      this.observer.observe(this.element);
    }
    this.fit();
    this.focus();
  }
  detach(node: HTMLElement) {
    if (this.element.parentNode !== node) return;
    node.removeChild(this.element);
    this.notify = null;
  }
  dispose() {
    this.ended = true; this.ready = false; this.held = null; this.notify = null;
    this.observer.disconnect();
    this.ws.close(1000, "operator_closed");
    this.element.remove();
    this.term.dispose();
  }
}
