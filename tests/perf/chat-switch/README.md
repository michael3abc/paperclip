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
