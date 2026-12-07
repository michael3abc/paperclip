/** noVNC is supplied by the configured companion; it is never bundled from npm. */
export interface BrowserRfb {
  viewOnly: boolean;
  scaleViewport: boolean;
  resizeSession: boolean;
  disconnect(): void;
  addEventListener(event: string, listener: EventListener): void;
  removeEventListener(event: string, listener: EventListener): void;
}
export async function loadBrowserRfb(): Promise<new (target: HTMLElement, url: string) => BrowserRfb> {
  const modulePath = "/api/task-browser/novnc/core/rfb.js";
  return (await import(/* @vite-ignore */ modulePath)).default;
}
