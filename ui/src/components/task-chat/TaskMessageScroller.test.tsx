// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskMessageScroller } from "./TaskMessageScroller";
import { TaskChatScrollNavigation } from "./scroll-navigation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SCROLLER = '[data-testid="task-chat-scroller"]';
type Navigation = { key: string; restore: boolean; hash: string };

/** Per-test fake layout for the scroll viewport; jsdom has none. */
const layout = {
  scrollHeight: 1000,
  clientHeight: 400,
  clientWidth: 600,
  scrollTop: 0,
  scrollTopWrites: 0,
  reads: [] as string[],
  /** What `data-scroll-active` was when each geometry read happened. */
  readsWhileScrollActive: [] as string[],
};
const isScroller = (el: Element) => el.matches(SCROLLER);

function patch(proto: object, name: string, get: (el: HTMLElement) => number, set?: (el: HTMLElement, v: number) => void) {
  const original = Object.getOwnPropertyDescriptor(proto, name);
  Object.defineProperty(proto, name, {
    configurable: true,
    get(this: HTMLElement) {
      if (!isScroller(this)) return original?.get?.call(this) ?? 0;
      layout.reads.push(name);
      if (this.dataset.scrollActive === "true") layout.readsWhileScrollActive.push(name);
      return get(this);
    },
    set(this: HTMLElement, value: number) {
      if (isScroller(this) && set) set(this, value);
      else original?.set?.call(this, value);
    },
  });
  return () => { if (original) Object.defineProperty(proto, name, original); else delete (proto as Record<string, unknown>)[name]; };
}

describe("TaskMessageScroller measurement cost", () => {
  let container: HTMLDivElement;
  let root: Root;
  let restores: Array<() => void> = [];
  let resizeCallbacks: Array<() => void> = [];
  const originalResizeObserver = globalThis.ResizeObserver;
  let rectCalls = 0;
  const originalRect = Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    Object.assign(layout, { scrollHeight: 1000, clientHeight: 400, clientWidth: 600, scrollTop: 0, scrollTopWrites: 0, reads: [], readsWhileScrollActive: [] });
    resizeCallbacks = [];
    rectCalls = 0;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) { resizeCallbacks.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    restores = [
      patch(Element.prototype, "scrollHeight", () => layout.scrollHeight),
      patch(Element.prototype, "clientHeight", () => layout.clientHeight),
      patch(Element.prototype, "clientWidth", () => layout.clientWidth),
      patch(Element.prototype, "scrollTop", () => layout.scrollTop, (_el, v) => { layout.scrollTop = v; layout.scrollTopWrites += 1; }),
    ];
    Element.prototype.getBoundingClientRect = function (this: Element) {
      rectCalls += 1;
      return originalRect.call(this);
    };
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    globalThis.ResizeObserver = originalResizeObserver;
    Element.prototype.getBoundingClientRect = originalRect;
    restores.forEach((restore) => restore());
    vi.restoreAllMocks();
  });

  function mount(navigation: Navigation | null) {
    act(() => {
      root.render(
        <TaskChatScrollNavigation.Provider value={navigation}>
          <TaskMessageScroller contentKey="a">
            <div data-thread-anchor="m1">one</div>
            <div id="target-row" data-thread-anchor="m2">two</div>
          </TaskMessageScroller>
        </TaskChatScrollNavigation.Provider>,
      );
    });
    return container.querySelector<HTMLElement>(SCROLLER)!;
  }

  it("follows the bottom on mount", () => {
    mount({ key: "chat-a", restore: false, hash: "" });
    expect(layout.scrollTop).toBe(layout.scrollHeight);
  });

  it("does not measure the viewport rect when nothing needs it (no saved reading, no hash)", () => {
    mount({ key: "chat-a", restore: false, hash: "" });
    expect(rectCalls).toBe(0);
  });

  it("still measures the viewport rect to land on a hash target", () => {
    mount({ key: "chat-a", restore: false, hash: "#target-row" });
    expect(rectCalls).toBeGreaterThan(0);
  });

  it("skips the redundant first ResizeObserver delivery when geometry is unchanged", () => {
    mount({ key: "chat-a", restore: false, hash: "" });
    const writesAfterMount = layout.scrollTopWrites;
    const rectsAfterMount = rectCalls;
    expect(resizeCallbacks.length).toBeGreaterThan(0);
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(layout.scrollTopWrites).toBe(writesAfterMount);
    expect(rectCalls).toBe(rectsAfterMount);
    expect(layout.scrollTop).toBe(layout.scrollHeight);
  });

  it("still follows the bottom when content grows before the first ResizeObserver delivery", () => {
    mount({ key: "chat-a", restore: false, hash: "" });
    layout.scrollHeight = 1600;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(layout.scrollTop).toBe(1600);
  });

  it("keeps following on later resizes after the skipped first delivery", () => {
    mount({ key: "chat-a", restore: false, hash: "" });
    act(() => resizeCallbacks.forEach((callback) => callback()));
    layout.scrollHeight = 1300;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(layout.scrollTop).toBe(1300);
  });

  it("shows scrollbar activity on scroll, after reading geometry rather than before", () => {
    const scroller = mount({ key: "chat-a", restore: false, hash: "" });
    layout.reads.length = 0;
    layout.readsWhileScrollActive.length = 0;
    layout.scrollTop = 100;
    act(() => { scroller.dispatchEvent(new Event("scroll")); });
    expect(layout.reads).toContain("scrollHeight"); // isPinned ran
    expect(scroller.dataset.scrollActive).toBe("true");
    expect(layout.readsWhileScrollActive).toEqual([]);
  });

  it("unpins when the reader scrolls up and holds position on new content", () => {
    const scroller = mount({ key: "chat-a", restore: false, hash: "" });
    layout.scrollTop = 100; // far above the bottom
    act(() => { scroller.dispatchEvent(new Event("scroll")); });
    expect(document.querySelector('[aria-label="Scroll to latest"]')).not.toBeNull();
    layout.scrollHeight = 1400;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(layout.scrollTop).toBe(100);
  });
});
