// Read soak JSON Lines on stdin. Retain individual samples for checking outliers.
import { readFileSync } from "node:fs";
function distribution(values) {
  const a = values.sort((x, y) => x - y);
  return a.length
    ? [0.5, 0.95, 1]
        .map((q) => Math.round(a[Math.ceil(q * a.length) - 1]))
        .join("/")
    : "-";
}
console.log(
  "cycle role live sent requests typed focus selection keys queue_ms frame2_ms processing_ms presentation_ms longs longest_ms chars DOM nodes listeners MiB",
);
for (const line of readFileSync(0, "utf8").trim().split("\n")) {
  const r = JSON.parse(line);
  const keys = r.events.filter((e) => e[0] === "keydown");
  const timed = r.timing.filter((e) => e[0] === "keydown");
  const retained = r.selections
    .map((s) => (s.ok && s.same ? s.length : "fail"))
    .join("+");
  console.log(
    r.n,
    r.role,
    +r.live,
    r.end - r.start,
    r.requests,
    r.typed.correct ? r.typed.length : "fail",
    r.typed.focus,
    retained,
    keys.length,
    ...[2, 3].map((i) => distribution(keys.map((e) => e[i]))),
    ...[3, 4].map((i) => distribution(timed.map((e) => e[i]))),
    r.long.length,
    Math.max(0, ...r.long.map((e) => e[1])),
    r.chars,
    r.dom,
    r.nodes,
    r.jsEventListeners,
    Math.round(r.JSHeapUsedSize / 1048576),
  );
}
