import { describe, expect, it } from "vitest";
import {
  TASK_BROWSER_PASTE_LIMIT, isTaskBrowserNumLock, isTaskBrowserPasteShortcut,
  taskBrowserKeypadDigit, taskBrowserPasteKeysyms, taskBrowserTextKeysyms,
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
