(() => {
  const stats = { long: [], events: [], timing: [], scroll: 0, hidden: 0 };
  const controller = new AbortController();
  const add = (key, value) => {
    if (stats[key].length === 2000) stats[key].shift();
    stats[key].push(value);
  };
  const observers = ["longtask", "event"].map((type) => {
    const observer = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (type === "longtask") add("long", [e.startTime, e.duration]);
        else
          add("timing", [
            e.name,
            e.startTime,
            e.processingStart - e.startTime,
            e.processingEnd - e.processingStart,
            Math.max(0, e.startTime + e.duration - e.processingEnd),
          ]);
      }
    });
    observer.observe({ type, durationThreshold: 16 });
    return observer;
  });
  for (const type of [
    "scroll",
    "visibilitychange",
    "pointerdown",
    "pointerup",
    "wheel",
    "keydown",
    "input",
  ]) {
    document.addEventListener(
      type,
      (e) => {
        if (type === "scroll") {
          stats.scroll++;
          return;
        }
        if (type === "visibilitychange") {
          stats.hidden++;
          return;
        }
        const t = e.timeStamp,
          q = performance.now() - t;
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            add("events", [type, t, q, performance.now() - t]),
          ),
        );
      },
      { capture: true, passive: true, signal: controller.signal },
    );
  }
  return {
    stats,
    stop() {
      controller.abort();
      observers.forEach((o) => o.disconnect());
      return stats;
    },
  };
})();
