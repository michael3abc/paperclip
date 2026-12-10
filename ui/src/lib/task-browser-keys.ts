/**
 * Keyboard and paste translation for the task-browser viewer (HOM-411, Owner 2026-12-09).
 *
 * The companion's x11vnc resolves keysyms against the remote X keymap, whose
 * NumLock is off. noVNC sends keypad digits as KP_0..KP_9, so the remote page
 * received End/ArrowDown/PageUp/Insert instead of digits. noVNC also swallows
 * Ctrl+V as remote keystrokes, so the viewer's local clipboard never reached
 * the remote page. Both are translated here into keysyms x11vnc maps reliably.
 */

type KeyLike = Pick<KeyboardEvent, "key" | "location" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey">;

export const TASK_BROWSER_RETURN_KEYSYM = 0xff0d;
export const TASK_BROWSER_BACKSPACE_KEYSYM = 0xff08;
const XK_TAB = 0xff09;
/** Shift, Control, Meta, Alt and Super (left/right) plus AltGr (ISO_Level3_Shift). */
export const TASK_BROWSER_MODIFIER_KEYSYMS = [
  0xffe1, 0xffe2, 0xffe3, 0xffe4, 0xffe7, 0xffe8, 0xffe9, 0xffea, 0xffeb, 0xffec, 0xfe03,
] as const;
/** Pastes longer than this are not typed into the remote page. */
export const TASK_BROWSER_PASTE_LIMIT = 10_000;

/** A NumLock-on keypad digit without Ctrl/Alt/Meta, sent as the main-row digit instead of KP_n. */
export function taskBrowserKeypadDigit(event: KeyLike): { keysym: number; code: string } | null {
  if (event.location !== 3 || event.ctrlKey || event.altKey || event.metaKey) return null;
  if (!/^[0-9]$/.test(event.key)) return null;
  return { keysym: event.key.charCodeAt(0), code: `Digit${event.key}` };
}

/** The local NumLock state is already applied to `event.key`; forwarding the key would desynchronize the remote. */
export function isTaskBrowserNumLock(event: Pick<KeyboardEvent, "key">) {
  return event.key === "NumLock";
}

/** Ctrl/Cmd+V or Shift+Insert: the browser's native paste must run so the paste event carries the local clipboard. */
export function isTaskBrowserPasteShortcut(event: KeyLike) {
  if (event.altKey) return false;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") return true;
  return event.shiftKey && !event.ctrlKey && !event.metaKey && event.key === "Insert";
}

/**
 * Keysyms that type `text` on the remote page. Trailing line breaks are dropped so a copied
 * line cannot submit a form; other line breaks become Return and tabs become Tab.
 * `beyondAscii` marks characters outside the remote US keymap: x11vnc can add only a few such
 * keysyms per session, so the viewer warns that they may not all arrive.
 */
export function taskBrowserPasteKeysyms(text: string): { keysyms: number[]; tooLong: boolean; beyondAscii: boolean } {
  const chars = Array.from(text.replace(/\r\n?/g, "\n").replace(/\n+$/, ""));
  if (chars.length > TASK_BROWSER_PASTE_LIMIT) return { keysyms: [], tooLong: true, beyondAscii: false };
  return { ...textKeysyms(chars), tooLong: false };
}

/** Committed keyboard text preserves line breaks, including a final Return. */
export function taskBrowserTextKeysyms(text: string): number[] {
  return textKeysyms(text.replace(/\r\n?/g, "\n")).keysyms;
}

function textKeysyms(chars: Iterable<string>) {
  const keysyms: number[] = [];
  let beyondAscii = false;
  for (const char of chars) {
    const codePoint = char.codePointAt(0)!;
    if (char === "\n") keysyms.push(TASK_BROWSER_RETURN_KEYSYM);
    else if (char === "\t") keysyms.push(XK_TAB);
    else if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint < 0xa0)) continue;
    else {
      // Latin-1 keysyms equal their code points; everything else uses the X11 Unicode keysym range.
      keysyms.push(codePoint < 0x100 ? codePoint : 0x01000000 | codePoint);
      if (codePoint > 0x7e) beyondAscii = true;
    }
  }
  return { keysyms, beyondAscii };
}
