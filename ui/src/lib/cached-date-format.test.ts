import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCachedDateFormatter,
  exactDateTimeFormat,
  shortMonthDayFormat,
  shortMonthDayYearFormat,
  taskChatClockFormat,
} from "./cached-date-format";

const SAMPLES = [
  "2026-08-25T17:59:32.000Z",
  "2026-01-01T00:00:00.000Z",
  "2025-12-31T23:59:59.999Z",
  "2026-03-08T07:30:00.000Z",
  "1999-07-04T12:00:00.000Z",
].map((iso) => Date.parse(iso));

describe("cached date formatters match the toLocale* calls they replace", () => {
  it.each(SAMPLES)("task chat clock %i", (ms) => {
    expect(taskChatClockFormat.formatMs(ms)).toBe(
      new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
    );
  });
  it.each(SAMPLES)("exact tooltip %i", (ms) => {
    expect(exactDateTimeFormat.formatMs(ms)).toBe(
      new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" }),
    );
  });
  it.each(SAMPLES)("short month/day %i", (ms) => {
    expect(shortMonthDayFormat.formatMs(ms)).toBe(
      new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    );
    expect(shortMonthDayYearFormat.formatMs(ms)).toBe(
      new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }),
    );
  });
});

describe("createCachedDateFormatter", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns null for non-finite or out-of-range timestamps", () => {
    const format = createCachedDateFormatter("en-US", { hour: "numeric" });
    expect(format.formatMs(Number.NaN)).toBeNull();
    expect(format.formatMs(Number.POSITIVE_INFINITY)).toBeNull();
    expect(format.formatMs(8.64e15 + 1)).toBeNull();
  });

  it("builds the Intl formatter once and reuses the text for a repeated timestamp", () => {
    const format = vi.fn((ms: number) => `t${ms}`);
    const construct = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(
      (function () { return { format }; }) as unknown as typeof Intl.DateTimeFormat,
    );
    const cached = createCachedDateFormatter("en-US", { hour: "numeric" });
    expect(construct).not.toHaveBeenCalled(); // lazy: creation stays free
    for (let i = 0; i < 50; i += 1) expect(cached.formatMs(SAMPLES[0]!)).toBe(`t${SAMPLES[0]}`);
    expect(format).toHaveBeenCalledTimes(1); // memo hit after the first call
    cached.formatMs(SAMPLES[1]!);
    expect(format).toHaveBeenCalledTimes(2);
    expect(construct).toHaveBeenCalledTimes(1);
  });

  it("stays correct after the bounded memo resets", () => {
    const format = createCachedDateFormatter("en-US", { dateStyle: "short", timeZone: "UTC" });
    const base = Date.parse("2026-01-01T00:00:00Z");
    const expected = (ms: number) => new Date(ms).toLocaleDateString("en-US", { dateStyle: "short", timeZone: "UTC" });
    for (let i = 0; i < 2100; i += 1) {
      const ms = base + i * 86_400_000;
      expect(format.formatMs(ms)).toBe(expected(ms));
    }
    expect(format.formatMs(base)).toBe(expected(base));
  });
});
