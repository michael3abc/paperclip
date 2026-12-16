# Chat tab / cross-agent switch latency rig (HOM-1531)

Isolated, synthetic diagnostics for the wait between a click on a Chat tab or an
agent contact and the moment the latest message is readable. It changes no product
code and never talks to a real service.

## What it does

- `mock-api.mjs` serves a production build of `ui/dist` statically and answers every
  API route the Chat page calls from fully synthetic data (two agents, three chats,
  64 comments each, pending question on two chats). `/events/ws` is stubbed in the
  browser with `page.routeWebSocket`, so the test can inject live events.
- `run.mjs` drives a dedicated headless Chromium with real page clicks. The browser
  resolves only loopback; any other request is aborted and counted
  (`blockedNonLoopbackRequests` must be 0).
- Per click it records: click time, route change, first data, readable first paint
  (latest message inside the scroller viewport, no hidden/inert ancestor, then two
  paint frames), background completion (quiet for `--quiet-ms`), request counts by
  category, long tasks, duplicate GETs, and whether the previous chat was still visible
  (never counted as success).
- Delay groups add a fixed latency to one request category at the mock server.

## Run

```sh
# build ui once (or point --dist at a read-only copy of a production ui/dist)
pnpm --filter @paperclipai/ui build

node tests/perf/chat-switch/run.mjs --exp smoke --dist ui/dist --out /tmp/chat-switch-smoke
node tests/perf/chat-switch/run.mjs --exp a1 --dist ui/dist --out out/a1 --repeats 5 --warm 5
node tests/perf/chat-switch/run.mjs --exp a2 --dist ui/dist --out out/a2 --repeats 3 --delay-ms 800
node tests/perf/chat-switch/run.mjs --exp a3 --dist ui/dist --out out/a3 --repeats 3 --switches 10
# HOM-1534: saved messages first. Groups control / slow-four (800 ms on pending-questions, decision-receipts,
# chat-handoffs and the comment runs summaries), first + warm switches, same-agent tab and cross-agent.
node tests/perf/chat-switch/run.mjs --exp hom1534 --dist ui/dist --out out/hom1534 --repeats 5 --delay-ms 800
# HOM-1534 late-card scroll check: non-empty receipts/handoffs arrive after the messages are readable; reader
# pinned at the bottom (gap must stay 0) or scrolled up (anchor message must not move on screen).
node tests/perf/chat-switch/run.mjs --exp hom1534-anchor --dist ui/dist --out out/hom1534-anchor --repeats 5
# follow-ups: split groups (run only on request) and rapid switching with in-flight background reads
node tests/perf/chat-switch/run.mjs --exp a2 --dist ui/dist --out out/a2b --cond control,detail-only,list-only,detail-documents-only,detail-other-only
node tests/perf/chat-switch/run.mjs --exp rapid --dist ui/dist --out out/rapid --repeats 3 --rapid-gap-ms 400 --switches 10
```

`playwright-core` is resolved from `PLAYWRIGHT_ROOT`, the repo root, or
`/home/michael/runtimes/playwright-mcp/0.0.83/`.

Outputs per experiment: `<exp>-raw.json` (every click with timeline), `<exp>.csv`,
`<exp>-summary.json` (medians and ranges).

## Experiments

- **A1** same-agent tab switch and cross-agent switch; first click vs warm clicks.
- **A2** control plus one 800 ms delay per request group (initial data, related-run
  summaries, questions/handoffs, full detail + list, completed-history reads), and a
  `prod-like` condition that applies all production-verified latencies together.
  Read the per-group "hit" counts first: a group that was not hit proves nothing.
- **A3** the same Alpha/Beta back-and-forth with no event, an `issue.read_marked`
  event, or an `issue.document_updated` event injected over the WebSocket after each click.

- **HOM-1534** `hom1534` compares the control with four delayed supplementary reads.
  `readableBeforeMetaDoneMs` is the time of the first delayed response minus the time the message
  became readable. A positive value means the message appeared before any delayed response.
  The column is blank when no supplementary read was delayed.
  `hom1534-anchor` serves non-empty late cards (two receipts, one handoff) and reports pinned gap,
  anchor shift, duplicates and in-order placement.

## Caveats

- Server latency is zero unless a delay group is set, so the control numbers are the
  client-only cost on this machine (CPU speed matters; compare ratios, not absolutes).
- The fixture keeps the idle chat in `in_review`. `in_progress` without a live run
  causes a 1 s polling loop that is a fixture artifact.
- Latencies in `prod-like` for lookup, related-runs, interactions and history are
  assumed round numbers; only bootstrap, list and detail come from production measurements.

- **rapid** clicks the next tab `--rapid-gap-ms` after the previous one became readable (no quiet wait), so earlier
  background reads are still in flight; conditions control, completed-history, detail+list, prod-like.
- `*-only` groups (detail-only, list-only, detail-documents-only, detail-other-only) are excluded from the default A2 set.

## Already visible Chat 2 interactions (HOM-1561)

Use a dedicated Chromium installed for the root Playwright dependency. Build the
baseline at bc0b8005d7 and the candidate in their respective clean source trees
with `pnpm --filter @paperclipai/ui exec vite build --minify=false`. Keep each
`ui/dist` separately and pass its absolute path below. Disabling minification
preserves names in CPU samples. Run the candidate's script for both builds.

```sh
probe=tests/perf/chat-switch/interaction.mjs
for mode in idle single plain ws return; do
  node "$probe" "$BASE_DIST" "$mode" || exit 1
done
for dist in "$BASE_DIST" "$FIX_DIST" "$BASE_DIST" "$FIX_DIST" "$BASE_DIST" "$FIX_DIST"; do
  node "$probe" "$dist" live || exit 1
done
node "$probe" "$FIX_DIST" panel
```

The default two pages use Alpha and Alpha/2. After a 2.2 s settling period the
probe applies 3× CPU throttling, delays mock API responses by 600 ms (log reads
are fulfilled directly), drags across eight table characters and ten paragraph
characters, then types 15 keys interleaved with wheel input. Each completed
Bridge run has 1,000 synthetic log records by default. The optional third
argument changes that count. Older answers contain 60 formatted list items each
to stress repeated parsing. This synthetic size does not estimate user content.

- `idle` adds no background stimulus. `return` simulates a 600 ms hidden interval
  via visibility events. `ws` injects document updates every 150 ms.
- `live` combines both. `plain` removes the last table and link. `single` uses
  four short messages in one tab with a visibility change.
- `panel` uses the current issue's document instead of the cross-task link.
  It clicks the link, verifies the synthetic body and closes the panel.

Each JSON line includes selection equality and anchor identity, focus tags,
DOM mutation batches, scroll count, typing equality and request counts.
Times are milliseconds except CDP duration metrics (seconds). `queue` ends at
the capture listener and `paint` at the second animation frame after the event,
a presentation proxy. `blocking` sums time above 50 ms per long task.
`stacks` and `hot` summarize approximate profiler samples during the longest
task, aligned to the page clock immediately before Profiler.start. Sample counts
are inclusive per function in `hot`. Compare distributions on the same idle host.

For the viewport and tab comparison, run the following on the same baseline.

```sh
result=0
for mode in wide narrow fresh other; do
  node "$probe" "$BASE_DIST" "$mode" || result=1
done
test "$result" = 0
```

Each condition opens two tabs at the same URL in one new context, waits for
the target text in both, brings the measured tab forward and injects 30 rounds of
document updates to all intercepted sockets at 150 ms intervals. The same visibility sequence
runs in each condition. Compare the original Alpha/2 tab at 1440×1050 (`wide`)
and 390×1050 (`narrow`) with the newly opened Alpha/2 tab at 1440×1050
(`fresh`). The `other` control uses the original Alpha/1 tab at 1440×1050
with its ordinary shorter answers and the same final selection targets.
Narrow Chromium tests responsive layout only. The original tab has one
additional open interval, so this comparison cannot exclude long-session effects.

### HOM-1566 desktop soak

From the repo root with the production UI built as above, run sequentially on
an idle host. Keep stderr alongside JSONL for the history and checkpoint checks.

```sh
node tests/perf/chat-switch/soak.mjs > live.jsonl 2> live.log
node tests/perf/chat-switch/soak.mjs --quiet > quiet.jsonl 2> quiet.log
node tests/perf/chat-switch/soak.mjs --between > between.jsonl 2> between.log
node tests/perf/chat-switch/summarize.mjs < live.jsonl
node tests/perf/chat-switch/summarize.mjs < quiet.jsonl
```

One Chromium, two pages in one context, 1440×1050, normal CPU speed, no added
network latency. Background throttling switches are disabled. Each numbered
cycle clicks Chat 1 then Chat 2 on the original page and checks both the URL
and the rendered reply. Each checkpoint also makes a control trip to Chat 1.
The second page is replaced at 10 and 50. Both pages scroll up through 24
recent plus 50 and 10 older comments (markers 10 and 2), then back to the
same table. Cached history may already contain both markers. The diagnostic
throws on missing markers. The short control has the same fixture count with
short bodies and no added Bridge transcript. It is contextual, not a
single-variable comparison.

During replay each mock socket gets a document update every 150 ms. Compare
live and stopped rows on the same page, then compare with the independent
quiet run through cycle 10. The --between run repeats the quiet schedule but
replays updates outside sample windows. Compare cumulative start IDs to check
traffic between samples. Sent counts are socket sends across both pages,
requests are mock HTTP activity including unrelated and in-flight reads.
The active window includes real pointer drags, a 350 ms retention check,
15 key presses, and a wheel gesture. Selection reports retained lengths with
the same anchor node. Queue and second-frame times are measured from event
timestamp to capture and to the second animation callback. Processing and
estimated presentation use Event Timing (only reported events ≥16 ms,
rounded duration). Triples give p50/p95/max in ms by nearest rank. With 15
keys p95 equals max. A callback is only a proxy for presentation. Sequential
automation cannot sample inputs while waiting on a previous command.

DOM counts live elements. Nodes, listeners and JS heap are CDP counters after
clearing the draft, returning to the bottom and forcing GC outside timing.
TaskDuration and ScriptDuration are cumulative seconds per page. Stderr
checkpoint maxima cover the original page's last 2,000 long tasks including
navigation. Check visible, hidden, scroll and host one-minute load in JSONL.
A heap investigation can add `--heap=/new/local/file.heapsnapshot` to the
synthetic run only. Keep snapshots local and discard after inspection.

For local timing alone, review probe.js and evaluate its IIFE once in the
foreground Chromium DevTools console, assigning the result to
`const sample = ...`. Reproduce a drag and typing, then evaluate
`sample.stop()` to disconnect. Compare an affected tab with a fresh tab.
The probe keeps up to 2,000 entries per series in memory without text, keys,
URLs, targets or network calls. Events contain type, timestamp, queue and
second-frame delay. Timing rows contain type, timestamp, queue, processing
and estimated presentation. Long tasks contain start and duration. Compare
overlapping timestamps. High queue suggests work before dispatch, high
processing points to handlers and high residual time warrants checking
rendering. Discard hidden intervals. Do not share console dumps or profiles.

### HOM-1567 single-page retention

Build the production UI as above. Run sequentially from the repository root.
Each command launches one isolated Chromium with no interaction probe.

```sh
for mode in switch update mixed; do
  node tests/perf/chat-switch/soak.mjs --retention="$mode" > "$mode.jsonl" || exit 1
done
node tests/perf/chat-switch/soak.mjs --retention=mixed --long > mixed-long.jsonl
```

One round visits Chat 1 then Chat 2, checking route and reply. In update-only
the page stays on Chat 2 and waits 550 and 1150 ms in place of those clicks.
These approximate the switch durations on the investigation host. Mixed and
update send one document event at the start and end of each step, then wait
95 ms. The mock serves a PNG and synthetic report, plan and TODO documents.
Compare the initial sample with 10 rounds (30 with --long), then another
10 and 50 seconds of idle time. Delay 0 includes 1.1 s settling and network
idle. Ordinary polling continues. The script drains requests, clears console
entries and forces GC. HTTP errors, transport failures other than aborted
requests, missing fixture reads and wrong send counts fail the run.

JSONL reports cumulative requests, cancellations, errors, document reads and
socket sends, DOM elements, text length, decoded image count, CDP document,
node and listener counts and JS heap bytes. Times are per-step wall milliseconds
(including automation, or synthetic waits for update-only). Check visible
counts across modes before attributing deltas. A surviving delta at 60 seconds
does not establish unbounded growth. For local inspection only, append
`--heap=/new/local/file.heapsnapshot` to capture after the final sample.

The final sample fails at 1,000 or more extra nodes over the initial sample.
This is a regression threshold for this fixture, well above the tens of nodes
seen in controls. It is not a general memory budget. For a separate interaction
check run `node tests/perf/chat-switch/soak.mjs --retention=mixed --interact`.
This loads history and checks for a loaded responsive avatar, then runs the
original probe with live events every 150 ms. Inspect typed and selections
for focus, equality and anchor identity. Do not mix this row into GC results.
