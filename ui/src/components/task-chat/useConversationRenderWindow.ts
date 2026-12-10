import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { taskChatHashAnchor, useTaskChatScrollNavigation } from "./scroll-navigation";

const WINDOW_THRESHOLD = 80;
const WINDOW_SIZE = 56;
const ROWS_BEFORE_VIEWPORT = 16;
// Used for rows that have not been measured at the current width.
const ESTIMATED_ROW_HEIGHT = 144;

interface HistoryRow {
  key: string;
  hashAnchor?: string;
}

function rowAtOffset(offsets: number[], offset: number) {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2);
    if (offsets[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return Math.min(low, offsets.length - 2);
}

export function useConversationRenderWindow(rows: HistoryRow[], viewport: HTMLElement | null, enabled: boolean) {
  const history = useRef<HTMLDivElement>(null);
  const measurements = useRef(new Map<string, number>());
  const [measurementVersion, measureAgain] = useState(0);
  const [position, setPosition] = useState<{ entry: string; key: string | null }>();
  const navigation = useTaskChatScrollNavigation();
  const entry = JSON.stringify([navigation.key, navigation.hash]);
  const active = enabled && rows.length > WINDOW_THRESHOLD;
  const indexes = useMemo(() => active ? new Map(rows.map(({ key }, index) => [key, index])) : null, [active, rows]);
  const offsets = useMemo(() => {
    const result = [0];
    if (active) for (const { key } of rows) {
      result.push(result.at(-1)! + (measurements.current.get(key) ?? ESTIMATED_ROW_HEIGHT));
    }
    return result;
  }, [active, rows, measurementVersion]);

  // Use logical row identity through prepends and appends. On Back, mount the
  // saved row before the scroller restores its exact position from the DOM.
  const hash = taskChatHashAnchor(navigation.hash ?? "");
  const hashIndex = active && hash && position?.entry !== entry ? rows.findIndex(row => row.hashAnchor === hash) : -1;
  const savedKey = navigation.savedPosition?.anchor?.id;
  const readingKey = position?.entry === entry ? position.key : savedKey;
  const firstVisible = (navigation.restore && savedKey ? indexes?.get(savedKey) : undefined)
    ?? (hashIndex >= 0 ? hashIndex : readingKey ? indexes?.get(readingKey) : undefined);
  // Once the user scrolls, their current reading position takes precedence over Back's seed.
  const visibleIndex = position?.entry === entry
    ? (position.key ? indexes?.get(position.key) : undefined)
    : firstVisible;
  const start = active ? Math.max(0, Math.min(rows.length - WINDOW_SIZE, (visibleIndex ?? rows.length) - ROWS_BEFORE_VIEWPORT)) : 0;
  const end = active ? start + WINDOW_SIZE : rows.length;

  useLayoutEffect(() => {
    const list = history.current;
    if (!active || !viewport || !list) return;
    const onScroll = () => {
      const following = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 48;
      const index = following ? -1 : rowAtOffset(offsets, viewport.getBoundingClientRect().top - list.getBoundingClientRect().top);
      const key = rows[index]?.key ?? null;
      setPosition(current => current?.entry === entry && current.key === key ? current : { entry, key });
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    return () => viewport.removeEventListener("scroll", onScroll);
  }, [active, entry, offsets, rows, viewport]);

  useLayoutEffect(() => {
    const list = history.current;
    if (!active || !list) return;
    for (const key of measurements.current.keys()) if (!indexes?.has(key)) measurements.current.delete(key);
    const measure = (elements: Iterable<Element>) => {
      let changed = false;
      for (const element of elements) {
        const key = (element as HTMLElement).dataset.historyRow;
        if (key === undefined) continue;
        const height = element.getBoundingClientRect().height;
        if (measurements.current.get(key) === height) continue;
        measurements.current.set(key, height);
        changed = true;
      }
      if (changed) measureAgain(version => version + 1);
    };
    const mounted = Array.from(list.children).filter(child => child.hasAttribute("data-history-row"));
    measure(mounted);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => measure(entries.map(item => item.target)));
    for (const element of mounted) observer.observe(element);
    return () => observer.disconnect();
  }, [active, indexes, start, end]);

  return {
    active, history, start, end,
    before: active ? offsets[start]! : 0,
    after: active ? offsets.at(-1)! - offsets[end]! : 0,
  };
}
