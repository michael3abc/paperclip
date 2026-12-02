/**
 * Cached `Intl` formatters for hot render paths.
 *
 * `Date#toLocale*String(locale, options)` builds a fresh `Intl.DateTimeFormat`
 * on every call, which dominated Chat remount cost (HOM-893: hundreds of
 * message footers and relative-time labels per thread). A formatter built once
 * per (locale, options) formats the same text, so these helpers keep one and
 * additionally memoize the formatted string per timestamp.
 *
 * Output is identical to the `toLocale*String` call each helper replaces:
 * `toLocaleTimeString`/`toLocaleDateString`/`toLocaleString` only add default
 * fields when none of the relevant fields are given, and every preset below
 * names its fields (or a date/time style) explicitly.
 */

const MEMO_LIMIT = 2000;

export interface CachedDateFormatter {
  /** Format a timestamp (ms since epoch). Invalid timestamps return null. */
  formatMs(ms: number): string | null;
}

/**
 * Lazily builds the formatter on first use (so module import stays free) and
 * memoizes results per timestamp. The memo is bounded and simply reset when
 * full: Chat threads touch a few hundred distinct timestamps at a time.
 */
export function createCachedDateFormatter(
  locales: Intl.LocalesArgument,
  options: Intl.DateTimeFormatOptions,
): CachedDateFormatter {
  let formatter: Intl.DateTimeFormat | null = null;
  const memo = new Map<number, string>();
  return {
    formatMs(ms) {
      if (!Number.isFinite(ms)) return null;
      const cached = memo.get(ms);
      if (cached !== undefined) return cached;
      formatter ??= new Intl.DateTimeFormat(locales, options);
      let text: string;
      try {
        text = formatter.format(ms);
      } catch {
        // Out-of-range dates (beyond ±8.64e15 ms) throw RangeError.
        return null;
      }
      if (memo.size >= MEMO_LIMIT) memo.clear();
      memo.set(ms, text);
      return text;
    },
  };
}

/** Same text as `date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })`. */
export const taskChatClockFormat = createCachedDateFormatter([], { hour: "numeric", minute: "2-digit" });

/** Same text as `date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" })`. */
export const exactDateTimeFormat = createCachedDateFormatter(undefined, { dateStyle: "medium", timeStyle: "long" });

/** Same text as `date.toLocaleDateString(undefined, { month: "short", day: "numeric" })`. */
export const shortMonthDayFormat = createCachedDateFormatter(undefined, { month: "short", day: "numeric" });

/** Same text as `date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })`. */
export const shortMonthDayYearFormat = createCachedDateFormatter(undefined, { month: "short", day: "numeric", year: "numeric" });
