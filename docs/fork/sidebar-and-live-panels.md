# sidebar-and-live-panels

Moved verbatim from `FORK.md` on 2026-11-13. These rules and records stay binding; read this file before acting on the topic. Sidebar status, live work panels, worker/subagent cards, mobile task panel

2026-11-12 Antigravity worker-card proof: a provider-specific persisted Bridge
turn receipt binds the separately accepted input, native session and saved-answer
hash without inventing native input/turn IDs. Current authority and activity gates
remain required; no historical success backfill, replay or resource mutation.

2026-11-12 worker-card presentation: a project-scoped session-bridge read endpoint
proves the current worker run/input and saved successful result. Existing durable
status delivery and control events invalidate cards; late session publication
re-arms that same queue. The host additionally verifies native turn/tools/input
before display collapse. Unknown, pending, failed or superseded turns remain
visible. No native archive, stop, history removal or workspace release is involved.
Worker-card invalidations use their authorized issue binding independently of
generic status broadcasts, preserving canonical legacy identity redaction.

- Mobile conversation task-panel access (2026-11-11): show the page-owned
  panel control in mobile headers and route it to the mobile sheet, keeping the
  lower Tasks list reachable for runtime identity inspection.

The michael/codex-subagent-card-model feature adds run-owned and child-owned harness/model/source
labels to Agent Chat live work cards. It consumes normalized adapter activities, preserves unknown
metadata and does not create tasks, change agent configuration or add a database migration.
Deployment remains serialized by the existing Paperclip release writer on michael/main.

### Agent sidebar status

Listed agents show their own readable working runs and pending Owner requests
through useAgentSidebarStatus and SidebarNavItem. Pending requests take priority;
queued, retrying and answer/access-wait runs are not working. There is no
project-based PM attribution or per-person PM exclusion preference. The unused
sidebar DB column remains stored for a later migration and is not read or written.
Status failures surface through the existing company/source-deduplicated toasts;
loaded attention data remains visible on refetch failures. Listed agents share the
complete coordinatorAttentionQueryKey feed with the page and its invalidations,
with a 60-second cadence; no listed agents means no status feed read. Count-only
summaries remain separate. Status changes no authority, dispatch or row order.

The former project PM status and exclusions are removed. No migration is added:
the old excluded_pm_status_agent_ids column is retained but unused. Historical
release receipts and migration SQL remain unchanged.

### Main agent live work panel (2026-11-08)

Feature branch michael/main-agent-panel adds a live work panel above the agent
chat's task list. The top card shows the agent's current or most recent run: issue,
in-progress checklist step (`plan` provider activity), last tool, elapsed time and
run link. Each card below is one native subagent (`delegation` activity merged by
`delegationId`), with status, type, tool/token usage and the result after completion.
It reads the existing run transcript; adapters without these activities show only
the top card. Publish from michael/main through the existing UI overlay after
relevant UI tests, typecheck, token gates and build; retain rollback assets. No
backend, schema, restart or agent-state changes are part of this panel.

Commits: `01cc81f48` (panel), `9e29855c0` (context fill and subagent progress) and
`1749aacfe`. The last one fixes an upstream bug: the sandboxed adapter UI parser
worker never started in Chromium, so external adapters' run transcripts were empty
in the browser. Its lockdown assigned to getter-only WorkerGlobalScope accessors
such as `indexedDB`, which throws in strict mode. The bootstrap now shadows each
blocked global with a non-writable own property and fails closed when a global
cannot be hidden. `ccb7f7e4b` makes the panel independent of parse order: the
sandboxed parser is one shared, line-cached instance per page, so a tail-only
reader (compact chat) could freeze a partial checklist and name a subagent card
from progress text. The panel rebuilds the checklist from the TodoWrite /
TaskCreate / TaskUpdate tool entries and their results, names a subagent only
from its `started` event, and reads the run log from the start (up to 2 MB).
Published as UI-only overlays on b6ae191596-r1.

- Coordinator starred agents (2026-11-09): project main agents use an ordinary role, so
  the Coordinator sidebar's Agents section (primary, `ceo` and `pm` only) never listed
  them. It now also lists agents the person starred, through the existing per-user
  agent membership stars; terminated, `process` and left agents stay hidden, the
  primary-first/alphabetical order is retained, and dispatch and
  roles are untouched. No schema change.
- Main agent working and pending status now use the shared own-agent contract
  above; retired PM binding and exclusion lookups are removed.

### Task progress panel (HOM-827)

The Progress tab reads the current task/conversation's `progress` JSONL v1
through the company- and issue-authorized `/api/issues/:id/progress` endpoint.
Task Chat adds a collapsed progress row above the composer, expandable without
covering the input on mobile; its Progress action opens the existing side-panel
host. Agent Chat's Tasks tab shows the same card above live work. Classic tasks
expose only the Progress side-panel tab because they have no composer dock.
General documents and Artifacts exclude the reserved `progress` key.

Only visible running watches poll (15 seconds); relative time uses a local
minute timer. Document live events invalidate the existing documents query
prefix. Per-track source errors and staleness do not block other tracks. Server
reads never wake agents or return log text. The canonical format and reader
limits are in `docs/api/issues.md`; the shared contract owns declaration parsing,
the server owns filesystem/SSH and log parsers, and UI owns display and cadence.
