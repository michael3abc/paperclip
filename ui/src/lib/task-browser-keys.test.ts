import { describe, expect, it } from "vitest";
import {
  TASK_BROWSER_PASTE_LIMIT, TINY11_CLIPBOARD_LIMIT_BYTES, isTaskBrowserNumLock, isTaskBrowserPasteShortcut,
  taskBrowserKeypadDigit, taskBrowserPasteKeysyms, taskBrowserTextKeysyms,
  tiny11ClipboardTooLarge, tiny11PasteKeys, tiny11TextKeyEvents,
} from "./task-browser-keys";

const key = (init: Partial<KeyboardEvent>) =>
  ({ key: "", location: 0, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...init }) as KeyboardEvent;

describe("task-browser keys (HOM-411)", () => {
  it("maps only unmodified NumLock-on keypad digits", () => {
    expect(taskBrowserKeypadDigit(key({ key: "0", location: 3 }))).toEqual({ keysym: 0x30, code: "Digit0" });
    expect(taskBrowserKeypadDigit(key({ key: "9", location: 3, shiftKey: true }))).toEqual({ keysym: 0x39, code: "Digit9" });
    for (const event of [key({ key: "Insert", location: 3 }), key({ key: "5", location: 0 }), key({ key: ".", location: 3 }),
      key({ key: "5", location: 3, altKey: true }), key({ key: "5", location: 3, metaKey: true })]) {
      expect(taskBrowserKeypadDigit(event)).toBeNull();
    }
    expect(isTaskBrowserNumLock(key({ key: "NumLock" }))).toBe(true);
  });

  it("recognizes Ctrl/Cmd+V and Shift+Insert as paste shortcuts", () => {
    expect(isTaskBrowserPasteShortcut(key({ key: "v", ctrlKey: true }))).toBe(true);
    expect(isTaskBrowserPasteShortcut(key({ key: "V", ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isTaskBrowserPasteShortcut(key({ key: "v", metaKey: true }))).toBe(true);
    expect(isTaskBrowserPasteShortcut(key({ key: "Insert", shiftKey: true }))).toBe(true);
    expect(isTaskBrowserPasteShortcut(key({ key: "v", ctrlKey: true, altKey: true }))).toBe(false);
    expect(isTaskBrowserPasteShortcut(key({ key: "v" }))).toBe(false);
    expect(isTaskBrowserPasteShortcut(key({ key: "Insert", shiftKey: true, ctrlKey: true }))).toBe(false);
  });

  it("types text as keysyms, dropping trailing line breaks and control characters", () => {
    expect(taskBrowserPasteKeysyms("a\tb\r\nc\n\n")).toEqual({ keysyms: [0x61, 0xff09, 0x62, 0xff0d, 0x63], tooLong: false, beyondAscii: false });
    expect(taskBrowserPasteKeysyms("\u0007x\u007f\u0085")).toEqual({ keysyms: [0x78], tooLong: false, beyondAscii: false });
    expect(taskBrowserPasteKeysyms("ü€😀")).toEqual({ keysyms: [0xfc, 0x010020ac, 0x0101f600], tooLong: false, beyondAscii: true });
    expect(taskBrowserPasteKeysyms("")).toEqual({ keysyms: [], tooLong: false, beyondAscii: false });
  });

  it("counts code points against the paste limit", () => {
    expect(taskBrowserPasteKeysyms("中".repeat(TASK_BROWSER_PASTE_LIMIT)).tooLong).toBe(false);
    expect(taskBrowserPasteKeysyms("😀".repeat(TASK_BROWSER_PASTE_LIMIT + 1))).toEqual({ keysyms: [], tooLong: true, beyondAscii: false });
  });

  it("maps committed keyboard text to the same keysyms and preserves a final Return", () => {
    expect(taskBrowserTextKeysyms("aé中😀\r\n")).toEqual([0x61, 0xe9, 0x01004e2d, 0x0101f600, 0xff0d]);
  });
});

describe("Tiny11 native paste keys (Owner 2026-12-12)", () => {
  it("presses Control before releasing other modifiers and keeps a held Left Control down", () => {
    const pressed = tiny11PasteKeys(false);
    expect(pressed[0]).toEqual([0xffe3, "ControlLeft", true]);
    expect(pressed.slice(1, 7).map(([, code, down]) => [code, down])).toEqual(
      ["ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"].map(code => [code, false]));
    expect(pressed.slice(7)).toEqual([[0x76, "KeyV", true], [0x76, "KeyV", false], [0xffe3, "ControlLeft", false]]);
    expect(tiny11PasteKeys(true)).toEqual(pressed.slice(0, -1));
  });

  it("wraps shifted US characters in Shift and leaves other text to the clipboard", () => {
    const tap = (keysym: number) => [[keysym, null, true], [keysym, null, false]];
    const shifted = (keysym: number) => [[0xffe1, null, true], ...tap(keysym), [0xffe1, null, false]];
    expect(tiny11TextKeyEvents("aZ1?\t\r\n")).toEqual([...tap(0x61), ...shifted(0x5a), ...tap(0x31), ...shifted(0x3f), ...tap(0xff09), ...tap(0xff0d)]);
    for (const char of "~!@#$%^&*()_+{}|:\"<>?") expect(tiny11TextKeyEvents(char)).toEqual(shifted(char.charCodeAt(0)));
    for (const char of "`-=[]\\;',./ ") expect(tiny11TextKeyEvents(char)).toEqual(tap(char.charCodeAt(0)));
    expect(tiny11TextKeyEvents("ok中")).toBeNull();
    expect(tiny11TextKeyEvents("é")).toBeNull();
    expect(tiny11TextKeyEvents("\u0007")).toEqual([]);
  });

  it("limits clipboard text by UTF-8 bytes with CRLF line breaks", () => {
    expect(TINY11_CLIPBOARD_LIMIT_BYTES).toBe(96 * 1024);
    expect(tiny11ClipboardTooLarge("a".repeat(TINY11_CLIPBOARD_LIMIT_BYTES))).toBe(false);
    expect(tiny11ClipboardTooLarge("a".repeat(TINY11_CLIPBOARD_LIMIT_BYTES + 1))).toBe(true);
    expect(tiny11ClipboardTooLarge("中".repeat(Math.floor(TINY11_CLIPBOARD_LIMIT_BYTES / 3)))).toBe(false);
    expect(tiny11ClipboardTooLarge("中".repeat(Math.floor(TINY11_CLIPBOARD_LIMIT_BYTES / 3) + 1))).toBe(true);
    // noVNC sends every line break as CRLF, so a lone LF or CR counts as two bytes.
    const half = TINY11_CLIPBOARD_LIMIT_BYTES / 2;
    expect(tiny11ClipboardTooLarge("\n".repeat(half))).toBe(false);
    expect(tiny11ClipboardTooLarge("\n".repeat(half) + "a")).toBe(true);
    expect(tiny11ClipboardTooLarge("\r".repeat(half) + "a")).toBe(true);
    expect(tiny11ClipboardTooLarge("\r\n".repeat(half))).toBe(false);
  });
});
