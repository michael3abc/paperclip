/** noVNC is supplied by the configured companion; it is never bundled from npm. */
export interface BrowserRfb {
  viewOnly: boolean;
  scaleViewport: boolean;
  resizeSession: boolean;
  /** Shows a local dot while the server cursor is absent or fully transparent. */
  showDotCursor: boolean;
  /** Sends one key press or release; ignored by noVNC while view-only or disconnected. */
  sendKey(keysym: number, code: string | null, down: boolean): void;
  /**
   * Offers text as the server clipboard; with the extended clipboard the server requests it
   * when the guest pastes. Ignored by noVNC while view-only or disconnected.
   */
  clipboardPasteFrom(text: string): void;
  disconnect(): void;
  addEventListener(event: string, listener: EventListener): void;
  removeEventListener(event: string, listener: EventListener): void;
}
export async function loadBrowserRfb(): Promise<new (target: HTMLElement, url: string) => BrowserRfb> {
  const modulePath = "/api/task-browser/novnc/core/rfb.js";
  return (await import(/* @vite-ignore */ modulePath)).default;
}
