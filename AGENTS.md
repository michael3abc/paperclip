# AGENTS.md

Keep alternate personal desktops bound to the signed-in person and company.
Show only choices supplied by the companion. Never substitute another desktop
on failure or expose personal desktop selectors to agents.

Keep Orbit in the dark workspace and leave the user's theme choice intact.
Keep wallpaper and accent preferences together per account. Clear portal styles
when the workspace unmounts or its account changes.
Use the native Tasks tab for Orbit. Scope recent tasks to the account, company
and active conversation agent. Keep TODO and actions with their conversation.
Use the agent avatar for the welcome and thinking states. See docs/agents/ui-features.md.

Use owner-scoped snapshots for Codex Goal reports between Chat turns.
Keep them in the transcript, separate from queued delivery and saved comments.
Only mark a native Goal working while the matching session is running. Keep
pending requests first and cache only the activity state for sidebar use.

In Agent Chat, let Enter accept the highlighted slash command before sending.
Keep composition, line breaks and explicit send shortcuts independent.
Keep a completed `/goal` followed by a line break on the goal path. Preserve
Markdown in the objective and never post the command as a comment.
See docs/agents/ui-features.md.

HTML attachment and asset opens use a separate preview tab. Keep the raw
response as a download and render only through the opaque HTML sandbox.
Preserve explicit downloads. See docs/agents/ui-features.md.

For Bridge dispatch, record only step names, outcomes and durations in the
preparation fields of the existing invocation event. Never cache secrets or
share an issue read across viewers. Keep both historical redaction bindings
and recheck company, Chat provenance and activity membership on selected runs.
Limit eligible run IDs before projecting the recent window. Preserve nested
scope names when recording preparation. Check action and turn acceptance
before expanding input receipts. See
`docs/agents/session-bridge.md` and `doc/DATABASE.md`.

Main does the requested work directly by default. Delegate only for a worthwhile
independent parallel deliverable or on explicit request. Preserve Owner input
priority, native harness compaction and the single-delivery contract in
`docs/agents/session-bridge.md`. See `docs/agents/execution-semantics.md` for
cancellation ancestry and routine repair ownership. A missing or conflicting
shared-worker route needs a corrected selection. Do not substitute the agent
default or relabel that setup error as a transient retry. Keep telemetry for
`model_provider_mismatch` aligned with the person-owned configuration codes.
A resolved unsafe archive requires a matching isolation and settlement receipt
before an automatic fresh run can proceed. Never apply files from the old root.

Private discussion groups use private channel topics and separate Ask assignments.
The English Group composer asks all available members by default. Restrict
replies to explicit selections and mentions. Only Note saves without asking
for replies, including while a discussion is active.
Only a human session starts a discussion. Recheck speaker membership, assignment
authority and source trust each turn. Preserve personal chats, stopped rounds,
and paused or terminated identities. See docs/api/issues.md under Group chats.

HOM-1710 keeps Bridge main Harness, model, effort and Fast personal to a Chat.
HOM-411 keeps the effective Harness fixed in the composer model picker, including
when reverting or restoring main defaults. Preserve saved billing selections.
In Chat, list Claude Opus 5.6 and Sonnet 5.6 fallback families first and omit
their subscription-only choices. Keep the full catalog for saved selections.
Only the owner with main configuration access may write the Chat revision.
Pin each turn and preserve source-run interaction routing. Pair with CC Pocket
`9228f165d` for fresh handoff on provider return. See `docs/agents/main-agents.md`
and `docs/api/issues.md`.

Fork note: this is the `michael3abc/paperclip` fork. Paragraphs that cite the
Owner, HOM issue keys or `/home/michael` paths are the maintainer's host rules and
bind every agent on that host. Public host/company examples are fictional;
retain executable default-host, model/billing/routing contracts and real canonical
host policy paths. Cleanup applies to the tip only, not Git history. See
`docs/fork/host-operations.md`. On another machine, read
`docs/fork/host-operations.md` to see which rules apply to you.

Guidance for human and AI contributors working in this repository.

For a read-only comparison of visible connection grants, use the inventory
view in `docs/api/tool-connections.md`. Keep its read guard and grant filter
identical to the editor's. Never infer edit rights from an inventory.

Main settings: keep the main's concurrency control on Harness / Runtime even
when Identity is hidden. Project main Chat POSTs create or adopt only their
configured project's conversation; Chat GETs stay read-only. Bridge main Chats
use positive conversation slots, with per-person open-tab limits from the main's
heartbeat.maxConcurrentRuns. Conversation creation/adoption writes scope `chat`; closing a secondary slot
derives its ordinary task scope from creation provenance. Chat 1 is permanent; closing another slot preserves
its history as a done task and refuses pending runs or unfinished handoffs. See
`docs/agents/main-agents.md`. Task notifications follow the latest authorized Chat
handoff: answering/accepting/rejecting an interaction, main Continue, or a Chat-run
comment repoints it transactionally. Worker runs cannot repoint it; hidden or
stale-generation handoffs use the documented routing fallbacks.

For same-agent Chat transfers use only the explicit comment POST for another
open slot of the same company and person. Verify both sessions, preserve agent
authorship and source slot, and never wake again for a return. Keep automatic
final replies scoped to their original Chat. See `docs/api/issues.md`.

HOM-1109: only the board grants/revokes `canConfigureMainWorkers` (default off).
An available holder may save any same-company project main's worker-policy only;
keep general configuration/instruction authority, external-instructions admin
checks, revision/hash concurrency and actual-actor audit. Agent AI connection
choices must exactly retain saved selections; new agents/company imports never
inherit this grant. See `docs/api/agents.md`.

Execution is liveness-first (Owner 2026-11-13):
`/home/michael/services/docs/agents/liveness-first.md` overrides conflicting
fail-closed rules here. Unknown outcomes abandon, release gates and resend with
「上一次可能已部分執行，先檢查現況再做」; terminal runs release gates while stop
proof is collected in the background. Owner Stop/cancel/pause still apply.
Saved native sessions survive stops/status changes without authorizing a wake; Owner
Stop/cancel/pause and ordinary input admission remain authoritative. Directory
overrides do not acquire remote-storage compatibility gates.
Rejected queued comment input keeps a server-owned `commentNonDelivery` receipt
in the cancelled run result (HOM-1114), projected as read-only `nonDelivery` on
comment reads. Show the persistent notice beside that comment in Chat and Classic,
without granting replay authority. Exclude recovered valid inputs, edited revisions,
foreign-company/task comments and inputs with later delivery evidence. See
`docs/api/issues.md` and `docs/agents/execution-semantics.md`.
Final run replies ending in textual tool calls retain server-owned
`metadata.unexecutedToolCallText` (HOM-1125). Chat and Classic show the tool names
with an inert, collapsed raw suffix; never execute or retry it. See
`docs/agents/ui-features.md`.
An accepted `/swarm` comment records its request in the same transaction even
when reopening a task. A duplicate returns the saved marker without another
wake. See `docs/api/issues.md`.
Runner receives assigned MCP tools through the controller's PRP relay. The
retired HTTP gateway environment names remain reserved and must stay out of
provider environments and materialized homes. See `packages/paperclip-runner/README.md`.
HOM-1684 checks direct cancellation and same-scope retry ancestry before a
saved-work claim, continuation, delivery or fold. Keep dispatch revalidation.
A legacy worker handing its own task to a policy-selected agent reviewer
commits the write fence with the review and stops the executor after commit.
Gate release grants no input authority: each saved comment needs its own receipt
(invalid input cancels without a hold or retry). Owner 2026-12-08 (HOM-411 TODO
#325, HOM-1126): a new personal board Retry may deliver that same person's
undelivered input from its exact Stop once; agent/automatic retries and earlier
Stops never acquire this exception. Recheck saved authority at queue/dispatch.
Unsafe archives and retained unsaved files keep their scoped file hold until
verified repair, completed recovery or a fresh-workspace readiness receipt.
Missing input receipts are unknown: warn and dispatch under ordinary admission;
only persisted scope/deletion or Owner Stop evidence cancels input (HOM-1003).
An unstarted queued carrier behind a scoped file-repair hold keeps its original
row, wake and comments; recheck ordinary admission after repair, without requiring
strict human-receipt pairing merely to preserve the input (HOM-1031).
Completed recovery with no special continuation source returns saved input to
ordinary admission; only an explicit continuation refusal creates a recovery wait.
Missing, reassigned or terminal tasks are explicit continuation refusals, never
the no-source outcome of completed recovery.
Recorded Owner Stop still bounds saved input when cleanup proof is pending;
only a later authorized message or the exact personal board Retry above can renew its admission.
See `docs/agents/execution-semantics.md` for retry and input rules.
Certified temporary Git-scan setup failures keep their bounded preparation retry;
general deterministic classification must not consume that lane's bootstrap proof.
Promoting an interrupted-preparation retry clears only its exact same-task terminal
legacy predecessor's stale checkout. Active or unrelated claims still gate promotion.
Sandbox provider outages keep one probe per environment and retry with backoff
up to 30 minutes between attempts. The fifth consecutive failure posts one
notice with the saved retry time. See `docs/agents/execution-semantics.md`.
Scheduled disposition-repair supersession proofs cover slots 2 through the saved
episode's 2/5-attempt limit and bind the immediately preceding source slot.

Bridge execution uses the issue UUID for session lookup, authority and persistence
when the wake task key exactly matches the non-empty identifier loaded in the run's
company. Preserve the original wake and its authorization. See `docs/agents/session-bridge.md`.
Before session authority is claimed, a running Bridge run may only relay an explicit
human-only, no-continuation question for its current execution/checkout issue or
withdraw its own source-run interaction. Keep the shared middleware/service fence;
never extend this exception to cancelled, superseded or formerly authorized runs.

Automatic project-move bindings avoid the direct workspace-edit holder gate;
explicit workspace edits keep it. Moves reconcile unbound project-derived selections; active
uncancelled runs retain their binding, while terminal/cancellation-requested runs
never gate reconciliation on finalization or cleanup. Project moves use their
reconciler without cooperative assignment derivation; saving an unchanged assignee
does not select a workspace or advance its binding revision. See
`docs/agents/workspace-admission.md`.

Workspace = directory: resolve run cwd > agent fixed cwd > project default > per-agent
cwd, create if missing, never gate dispatch on Git registration or initialize Git
for dispatch; see `docs/agents/workspace-admission.md`, including safe retirement.
Workspace row updates alone tolerate `workspace_git_source_unproven`; keep the
lifecycle lock, row-derived source keys and all successfully scanned source locks.
File operations retain strict source proof and main-managed worktree protection.
Retire backups exclude directories named `node_modules` or `dist` at any depth
and `packages/paperclip-runner/runner/target`; same-name files, symlinks and other
ignored files remain archived. See `docs/agents/worktree-observed-state.md`.

## 1. Purpose

Paperclip is a control plane for AI-agent companies.
The code and its tests are the source of truth for current behavior.
The focused docs under `doc/` are background. They can be out of date, so do not treat them as requirements when they disagree with the code or with the task.

## 2. Read This First

Read the doc that matches your change before you start:

| Your change touches | Read |
| --- | --- |
| Product behavior or scope | `doc/GOAL.md`, `doc/PRODUCT.md` |
| Setup, commands, testing, worktrees | `doc/DEVELOPING.md` |
| Schema, migrations, DB clients | `doc/DATABASE.md` |
| An Apps catalog connection | `doc/connections/CONNECTOR-PLAYBOOK.md` (the canonical connection authoring runbook) |
| Anything under `ui/` | `DESIGN.md` |

### Scoped repository rules

`rules/*.mdc` contains scoped architecture rules: `description` states the rule,
`globs` its files, and `alwaysApply: true` covers the repository. List headers:

```sh
grep -E '^(description|globs|alwaysApply):' rules/*.mdc
```

Follow applicable descriptions and nested `AGENTS.md` files. Read a rule body
when making a design decision in its area, when its description leaves compliance
unclear, or when a reviewer cites it. See `rules/README.md` for authoring and Greptile.

## 3. Repo Map

- `server/`: Express REST API and orchestration services
- `ui/`: React + Vite board UI
- `packages/db/`: Drizzle schema, migrations, DB clients
- `packages/shared/`: shared types, constants, validators, API path constants
- `packages/adapters/`: agent adapter implementations (Claude, Codex, Cursor, etc.)
- `packages/adapter-utils/`: shared adapter utilities
- `packages/plugins/`: plugin system packages
- `packages/skills-catalog/`: app-shipped skills catalog (`@paperclipai/skills-catalog`)
- `packages/teams-catalog/`: app-shipped teams catalog (`@paperclipai/teams-catalog`)
- `cli/`: `paperclipai` CLI package (published bin, agent-facing commands)
- `skills/`: Paperclip runtime/operational skills (not part of the app catalog)
- `doc/`: operational and product docs
- `doc/plans/`: dated repo plan docs, named `YYYY-MM-DD-slug.md`. A plan for a Paperclip issue goes in the issue's `plan` document instead.
- `rules/`: scoped repository rules (see section 2)

## 4. Dev Setup

```sh
node scripts/agent-preflight.mjs   # prepare a new or updated worktree
pnpm dev                           # API and UI at http://localhost:3100
```

Leave `DATABASE_URL` unset to use the embedded database. See "Agent worktree
preflight", "Start Dev", "Quick Health Checks", and "Database in Dev" in
`doc/DEVELOPING.md`.

## 5. Core Engineering Rules

1. Keep changes company-scoped.
Every domain entity should be scoped to a company and company boundaries must be enforced in routes/services.

Instance-wide exceptions must preserve company membership checks and grant no
authority; see `rules/company-scope-exceptions.mdc` before changing them.

2. Keep contracts synchronized.
If you change schema/API behavior, update all impacted layers:

- `packages/db` schema and exports
- `packages/shared` types/constants/validators
- `server` routes/services
- `ui` API clients and pages

3. Preserve control-plane invariants.

- Single-assignee task model
- Atomic issue checkout semantics
- Approval gates for governed actions
- Budget hard-stop auto-pause behavior
- Activity logging for mutating actions
- A terminal run status releases every gate (workspace, holders, slots, retirement), including remote writer admission. Writer-only legacy board escalations settle with one durable continuation; explicit Owner controls and board-owned unsaved-file export protection remain. Stop evidence is collected best-effort in the background and never blocks admission or dispatch.
- External Runner reads classified by the server settle definite failures as tool errors. An unknown mutation outcome does not block: the run is resent with the liveness-first prefix so the agent checks current state before repeating it.
- The system never sets an agent pause, `needs_attention`, `uncertain` or an Owner-intervention requirement; only the Owner pauses or cancels.

4. Do not replace strategic docs wholesale unless asked.
Prefer additive updates. Keep `doc/SPEC.md` and `doc/SPEC-implementation.md` aligned.

5. Keep repo plan docs dated and centralized.
When you are creating a plan file in the repository itself, new plan documents belong in `doc/plans/` and should use `YYYY-MM-DD-slug.md` filenames. This does not replace Paperclip issue planning: if a Paperclip issue asks for a plan, update the issue `plan` document per the `paperclip` skill instead of creating a repo markdown file.

6. Attach inspectable generated artifacts.
Follow the `paperclip` skill and `doc/AGENT-ARTIFACTS.md`: upload deliverables,
register work products, link them in the final issue comment, then set status.
Use workspace-relative work-product metadata for intentionally workspace-only files;
a bare local path is insufficient. Match delivery to the actual runtime.

6. Keep deployment policy out of Core.
Do not hardcode Cloud allowlists, provider choices, or deployment-specific
defaults here. Core provides generic, documented configuration mechanisms;
the deployment repository supplies and owns its policy. Changing a Cloud
policy must not require a Core code change. See
[harness availability](doc/harness-availability.md) for an example contract.

7. Name the three data paths correctly.
Apply Telemetry, Observability and run-log review by file path, not word matches;
see `rules/data-paths.mdc` and `docs/agents/platform-notes.md` for paths and review levels.

Web Push company/agent mutes are personal and company-scoped. Preserve event-author
plus task conversation/assignee/creator attribution, enqueue and delivery checks,
permanent skipped receipts, and the dedicated test-push bypass. Mutes never hide
Inbox, task or Chat content. See `doc/DEVELOPING.md` (Web Push).

Antigravity Runner uses upstream `agy acp` 1.5.19 without an
`ANTIGRAVITY_HARNESS_PATH` helper declaration (HOM-904 main decision).
Keep the generic verified helper mechanism and its tests; `agy_local` shared
host workers retain their own PATH command and subscription policy. See
`doc/DEVELOPING.md` for callback semantics and the Sunday live-acceptance gap.

## 6. Database Change Workflow

Fork migration compatibility checks compare SQL blobs at ancestor merge bases of
`origin/michael/main` and `upstream/master`; published byte-preserving renumbers
are inherited history. This guard never substitutes for pending-migration review,
production backup/history reconciliation, or the isolated clone upgrade. Keep
published SQL bytes unchanged. See `doc/DATABASE.md`.
HOM-998 keeps upstream 0515–0518 and shifts the fourteen fork migrations from
0515–0528 to 0519–0532, preserving SQL bytes and journal `when`. This sync branch
stays off main and is not deployed. Owned qualification starts from HOM-997's
527-entry release: apply only upstream 0515–0518, with zero fork replay, valid
concurrent indexes, `user_recent_tasks` and `tool_invocations.execution_run_id`.
Keep the five newest snapshots; regenerate with Drizzle and require no extra SQL.
The filename/hash map is in HOM-998 `sync-decisions`; services profile work is
reserved for the next release and is outside this sync task.

Sunday HOM-997 upgrade qualification uses the services reviewed profile
`upstream-sync-0511-0514` (523→527 entries, prefix 509). Preserve its pinned
SQL, journal metadata and fourteen byte-identical fork migrations; require
complete public/plugin preservation, scope backfill and existing attachment
`issue_level=false` checks. See the host's `services/docs/paperclip-release-cutover.md`.

When changing data model:

1. Edit `packages/db/src/schema/*.ts`
2. Ensure new tables are exported from `packages/db/src/schema/index.ts`
3. Generate migration:

```sh
pnpm db:generate
```

4. Validate compile:

```sh
pnpm -r typecheck
```

Notes:
- `packages/db/drizzle.config.ts` reads compiled schema from `dist/schema/*.js`
- `pnpm db:generate` compiles `packages/db` first

## 7. Verification Before Hand-off

HOM-1567 single-page Chat retention checks run sequentially against synthetic
loopback data. See `tests/perf/chat-switch/README.md`. Keep heaps local.

Run the smallest relevant checks first; keep behavior with its owning module
(`rules/module-boundaries.mdc`). Use owned disposable DBs/test notifications;
never wake real agents. See `docs/agents/testing-and-maps.md` before changing
test fixtures, verification, maps, stories or recipes.
Client-mirror fixtures reset their in-memory modules as well as browser storage.
Parameterized test titles identify distinct rows for exact-case release receipts.
Recovery fixtures must name the fork rule they exercise and retain its actual
file-hold evidence; terminal Stop cleanup alone is not a hold. Plain-directory
fixtures verify no ancestor `.git` without altering host metadata (HOM-1051).

`pnpm verify --base <ref>` runs affected checks; add `--explain` to inspect selection.
Reuse passing evidence only while inputs and required coverage are unchanged.
Exit 2 requires explicit scoped verification, never a full-suite fallback. Browser
suites stay opt-in for changes touching them or explicit CI/release verification.
For PR handoff, require applicable CI checks for the final revision and record scope,
revision, environment and result links. Local selection does not replace release,
browser or platform acceptance. Invalidate changed evidence; report failures,
interruptions and gaps. Attach deliverables per `doc/AGENT-ARTIFACTS.md`.

Owner policy for this fork (2026-11-07): never run the full test suite, including
at hand-off, deployment, recovery or as a selector fallback. Run only tests related
to the change. Use the managed `fork-checks.py --since-release <previous release>`
workflow; unsupported selection stops explicitly. If a selection expands to
essentially the whole suite, narrow it and record the file-level rationale before
execution. Keep build integrity, database backup/history and service readiness
checks. See `/home/michael/services/README.md` for the deployment contract.

`pnpm test` and `pnpm test:run` run the full suite. If memory is limited, use
`node scripts/typecheck-low-memory.mjs` instead of `pnpm -r typecheck`. See
"Typecheck memory" in `doc/test-infrastructure.md`.

## 8. API and Auth

For remote MCP connections with `headerPolicy.requireVerifiedAgent`, emit
the company, agent and gateway-session headers only from authenticated Agent
run or scoped Bridge credentials. Reserve these names against header
configuration and caller input. Scope the upstream session cache to the
verified credential, and keep Apps Test from selecting an Agent identity. An
approved action rechecks the exact saved credential and run or Bridge scope
before dispatch. A Tool Gateway session inherits protected control only from
its authenticated signed run. Verify the run, expiry and responsible identity
again on use; API keys and request-supplied run IDs confer no protected control.
Authorized standing instructions can add the per-Agent
Profile from the configured connection mapping. See
`doc/connections/GENERIC-REMOTE-MCP.md`.

Native execution-review commit and released-lock finalization use the saved
accepted outcome via `nativeEffectiveTerminal`, preserving the raw terminal for
integrity verification and later human gates. See `docs/agents/decisions-and-review.md`.
An assigned execution-review decision advances its saved stage after locked
revalidation; it does not re-enter the worker's new-review admission check.

Delegated-decision wakes carry the original source tasks and reply templates.
Legacy agents use `/api/agents/me/delegated-requests` to list/get/escalate under
their own running run and current grant. Reply on the original card with
`delegationRevision`: questions use `summaryMarkdown`, accept/reject and item
verdicts use `reason`, approvals use `decisionNote`. See `docs/api/agents.md`.

Every route under `server/src/routes/` that reads or writes company data checks
company access and actor permissions, logs mutations to the activity log, and
returns consistent HTTP errors. See [`rules/api-route-expectations.mdc`](rules/api-route-expectations.mdc).

Connected-account saved sign-ins cannot be deleted or disabled while referenced
by an active connection/grant; see `docs/api/secrets.md`. Responsibility rollups
include routine agent IDs and the dashboard routine filter; see `doc/PRODUCT.md`.

## 9. UI Expectations

HOM-1808 keeps the Compass Astra 6.3 standard-price estimate in an alternate
display total and preserves the recorded chart. Use a validated by-provider
subset when present. Only a fully unpriced legacy row with zero recorded and
exact cost may use aggregate tokens under an explicit standard-tier assumption.
See `docs/guides/board-operator/costs-and-budgets.md`.

HOM-265: both mobile layouts use the sidebar for navigation. Omit the standalone
browser toolbar and bottom navigation, including their reserved space. Preserve
safe areas. HOM-1565 keeps the narrow Chat composer visible while focused, even
without a soft keyboard. Resume scroll tracking after blur without restoring
focus. See `docs/agents/ui-features.md`.

The Bridge main Chat model picker refreshes expired catalogs on open. Exact options
take precedence. Hidden Codex selectors use only complete `collapsedMembers` records
that match their saved qualified ID and the current host and provider. Effort and tier
edits keep the original selector. See `docs/agents/ui-features.md` (HOM-1413).

Task browser viewers require a human cookie instance_admin plus active task-company
membership; agents always receive 403. Keep task/session/user-bound one-use tickets,
upgrade-time scope/readiness checks and companion-enforced input ownership. The
viewer dialog declares aria-modal so task shortcuts cannot archive or navigate
away while it owns keyboard input. The Chat/task side-panel tab (HOM-1101) is not
modal: its viewer container is a shortcut-guard target and connects only while
selected and visible. No configuration disables the feature. See `docs/agents/ui-features.md`,
`docs/api/issues.md` and `doc/instance-configuration.md` (HOM-1057).

Task-browser canvas presses take control only from the agent while connected,
ready and idle; replay the first click only after refreshed status confirms this
user owns input. Never auto-take another human's control or replay into a replaced
viewer. See `docs/agents/ui-features.md` (HOM-1106). HOM-1173 (Owner 2026-12-09):
no control buttons; a viewer-bound lease returns control on a press outside the
viewer region, leaving the panel or `pagehide`, and on the server 120 seconds after
the viewer's last connection closes. Stale leases never release later control.
HOM-1195: the coarse-pointer keyboard opens an in-region local field only while
this viewer owns input. Forward committed text, Backspace, Return and system
paste after releasing modifiers. Paste shares the desktop limits and warning.
Blur and remove the field on control loss, disconnect or leave. See
`docs/agents/ui-features.md`.

HOM-1171: the optional named personal consent profile stays in the task and
Agent Chat resource menu. Only explicit Linux Chrome selection while idle or
its open button may create a session. Restored tabs and holder links only
attach through existing per-task viewer authorization. Keep the holder
projection company-scoped and preserve controller ownership on open and attach.
See `docs/api/issues.md` and `doc/instance-configuration.md`.

HOM-1197 stores the ordered `runtimeConfig.taskBrowserProfiles` only through
board-authorized configuration. Absence uses the host default and `[]` permits
temporary sessions only. Imports preserve the local policy on existing agents
and never copy it to new agents. On policy cutover, named MCP requests require
the signed active run of the task assignee or conversation agent. The companion
reads policy through its separate credential with no host fallback on failure.
The human open selects the first allowed consent profile and retains viewer and
controller authorization. See `docs/api/agents.md` and `doc/instance-configuration.md`.

HOM-1219 uses the companion label and lock state for Tiny11 Chrome under the existing viewer lease. An offline Tiny11 session stays on Tiny11.

Conversation Tasks includes TODO (HOM-1103 / HOM-411 prototype; Owner 2026-12-09):
keep PROGRESS, NEEDS YOU, WORKING, TODO and RECENTLY FINISHED in order with one shared
uppercase heading style, no GOAL card, reuse TODO mutations and one live-work query
owner. WORKING cards use the blue in-progress spinner unless the task waits on someone
(blocked, queued, review). The TODO tab is retired: saved tabs become Tasks in
conversations and the read-only TODO document on standalone tasks. See
`docs/agents/ui-features.md`.

- Keep routes and nav aligned with available API surface
- Use company selection context for company-scoped pages
- Surface failures clearly; do not silently ignore API errors
- Follow `DESIGN.md` for every UI design decision, including the token-only rule and form footers.

Artifacts V1 Chat/file rows preview audio in `ArtifactPreviewProvider`. Untyped
same-origin attachment/asset content opens the window before header-only type
lookup; unsupported types offer Download there, and lookup failures stay visible.
Preserve modifier clicks and raw/download actions. Open raw serves explicitly listed
audio MIME types inline; attachment `?download=1` still forces a download. See `docs/agents/ui-features.md`.

HOM-1332: issue attachment uploads preflight against the server's effective
inclusive limit. Keep the anonymous, no-store attachment limit endpoint in
OpenAPI. Chat reports byte progress, separates stall and response
deadlines, and aborts removed uploads. Route preflight denials drain the body
up to the attachment limit plus 1 MiB before replying. See
`docs/api/issues.md` and `docs/agents/ui-features.md`.

Progress documents use the shared JSONL v1 contract and the company/issue-authorized
`GET /api/issues/:id/progress`; filesystem/SSH parsing stays server-owned. Preserve
bounded reads and per-track errors without raw logs. See `docs/api/issues.md` and
`docs/agents/ui-features.md` (Classic exposes the panel only).

Chat edit and resend preserves the original, stops only its receiving turn, and excludes superseded input from replay. See `docs/api/issues.md`, `docs/agents/ui-features.md` and `docs/agents/execution-semantics.md` (HOM-1325).

Sidebar and Recents aggregate numbered Chat slots into one row per agent, preserving slot-aware links.
Agent Chat warmup uses the existing account-scoped task bootstrap cache, at most
five recent saved Chat slots. Warmup never creates issues; draft/onboarding cold
opens keep their existing paths. Recent/comment-input activity projections omit the full current
reference list; full activity and writes retain it. See `docs/agents/ui-features.md`
and `docs/api/issues.md`.
Persisted paged Chat resources follow the saved comment window; preserve pending
and recently resolved interactions, same-run output and transitive file references.
The per-task cap is 512 Ki UTF-16 code units including aliases/query state, with
the existing 1 Mi per-user total. Network reads replace these saved projections.
Agent Chat opens on the recent comment window, pages up on scroll and bounds
mounted rows as history or live replies grow. Preserve reading anchors, links,
and live and pending controls. Chat and task file row images wait for visibility.
Video tiles use the saved thumbnail or a play affordance. Playback starts on demand.
Task and Agent Chat first paint uses core/bootstrap without execution projections.
Visible agent/system task status and execution-lock updates refresh detail immediately;
updates whose raw details were omitted also refresh conservatively. Ordinary updates
with known details retain deferred refetches. Chat and Classic suppress synthetic
Working on the observed run's successful finish, preserving new sends, continuations
and recovery (HOM-1501). Runless Task Chat `in_progress` placeholders recheck
detail/live/active queries. In both layouts, an observed Working run in `in_progress`
or `in_review` also rechecks linked runs. Rechecks run every five visible seconds,
at most six per episode. Hidden tabs pause without resetting the budget. See
`docs/agents/ui-features.md`.
Full detail and task-sidebar reads start after paint/idle (bounded by five seconds);
saved completed Chat transcripts follow the same deferral. Live or missing-answer
transcripts remain immediate. Known UUID/identifier aliases share the canonical
in-flight detail query. Company Chat bootstrap batches resolve aliases before per-issue
authorization and share request-local execution/output-silence facts across
recent/live/active runs; preserve individual endpoint payloads and recheck grants
on every request. Queue-line and predecessor-cleanup projection limits remain
per original recent/live/active read group even when their facts are shared.
Recovery revalidation still precedes blocker projection.
Detail-only blocker candidate reads may combine restore and boundary selection;
locked dispatch, context reset, native resume and recovery-only admission retain
their ordered checks. The owned-DB detail comparison is in `doc/test-infrastructure.md`.

## 10. Fixing a Bug

When you are asked to fix a bug, attempt to use test-driven development and prove the fix red-green:

1. Reproduce the error yourself.
2. Write a test that fails because of the bug.
3. Write the fix.
4. Run the test and confirm that it passes.
5. Verify that the fix worked: repeat the reproduction from step 1 and confirm that the error is gone.

## 11. Pull Requests

Fill in every section of [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md), however you create the pull request. Do not write an ad-hoc body. See "PR Requirements" in `CONTRIBUTING.md` for the details and thinking-path examples.

## 12. Definition of Done

A change is done when all are true:

1. Behavior matches what the task asked for and preserves the invariants in section 5
2. Relevant local verification and required CI typecheck, test, and build checks pass for the final revision, with any acceptance or platform-specific gaps resolved (section 7)
3. Contracts are synced across db/shared/server/ui
4. Docs updated when behavior or commands change. `doc/DEVELOPING.md` holds setup, commands, and everyday workflow only, and `doc/DATABASE.md` holds database setup and the rules for every schema change. Put a note about how a subsystem behaves in that subsystem's doc (see "More documentation" in `doc/DEVELOPING.md`), or leave it in the PR description when the code and tests already say it.
5. PR description follows the [PR template](.github/PULL_REQUEST_TEMPLATE.md) with all sections filled in (including Model Used)

## Design system

`DESIGN.md` at the repo root is the source of truth for UI design decisions. The token-only rule applies to all `ui/` changes: every color, spacing, radius, type, shadow, and motion value in `ui/src/components/**` and `ui/src/pages/**` comes from the token layer in `ui/src/index.css` — no hex, raw px, arbitrary Tailwind bracket values, or raw `font-size`/`fontSize` declarations in components, outside the documented allowlist in `ui/src/index.css`. Run `pnpm check:token-gates` (`scripts/check-token-gates.mjs`) before committing UI changes — it fails on any violation not covered by that allowlist.

# Moved details (read the file when the task touches the topic)

Moved rules stay binding. Read the matching file before acting.

- `/home/michael/services/docs/agents/liveness-first.md` — Binding execution policy; overrides conflicting rules.
- `docs/agents/execution-semantics.md` — Retry/cancel, classifiers, monitors, wake admission, LRH, preflight, Runner replay, input receipts.
- `docs/agents/workspace-admission.md` — Directory resolution, preparation, safe retirement and agent-pinned catalogs.
- `docs/agents/worktree-observed-state.md` — Main worktree API, Git state and idempotent operations.
- `docs/agents/main-agents.md` — Main worker policy, concurrency, dispatch and retired PM contracts.
- `docs/agents/decisions-and-review.md` — Questions, decisions, review recovery, cancellation, AI-request expiry.
- `docs/agents/ui-features.md` — Sidebar/live cards, Chat pins/origins, pending status, PDF preview and image gallery.
- `docs/agents/session-bridge.md` — Startup recovery, compaction, steering, requester ownership, bridge keys, session-only MCP.
- `docs/agents/platform-notes.md` — Host sign-in/terminals/quotas, Web Push, Runner/PRP, Dot, artifacts, data paths, skill/capability contracts.
- `docs/agents/testing-and-maps.md` — Owned fixtures, scheduler/Retry tests, verification, maps/Storybook.
- `docs/api/issues.md` — Inbox archive and conversation-ownership reads.
- `docs/api/attention.md` — Attention caching, invalidation and scoped overlapping reads.
- `docs/guides/board-operator/costs-and-budgets.md` — Compass receipts, cache TTL pricing and incomplete usage.
  HOM-1632 validates tiers before live, complete and lost-receipt estimates.
  Each uses the current receipt's pricingContext
  and fills missing fields only from its validated pricingProvenance. Reject
  malformed or conflicting evidence for both settlement and reference estimates.
  HOM-1627 keeps GPT-6.3 Astra receipt pricing separate from the optional
  byProvider referenceUsage subset. Preserve explicit receipt tiers through lost-receipt
  settlement and cost-event projection. Never reprice historical events or include
  that display estimate in totals, chart shares or budgets.
  Reviewed rate-card model additions bump VERSION and sync dashboard subscription estimates; existing priced receipts remain immutable.
- `doc/connections/AI-CONNECTIONS.md` — AI request lifecycle, cost reports, subscription estimates and project usage.
- `doc/connections/LOCAL-VOICE.md` — Voice preferences/media, endpoints, answer provenance, natural Chat routing, Speko outbound opening messages and voice-owned health; report projection is in `doc/idle-voice-call-reports.md`.
- `doc/connections/GENERIC-REMOTE-MCP.md` — Human browser login and vault/access boundaries.
- `docs/fork/artifacts-and-mobile.md` — Artifact PDF thumbnails and mobile preview.
- `docs/adapters/agy-local.md` — Antigravity shared CLI workers, subscription bindings and permissions.
- `rules/README.md` — Scoped rule loading, authoring and Greptile setup.
- `rules/company-scope-exceptions.mdc` — Instance-wide data exceptions and membership/authority limits.

- Personal CC Pocket Claude and Codex chats offer one native planning mode. Keep task document decisions and saved historical plans independent. Native command reads and controls must resolve the signed-in owner's current Chat binding on the server. Keep the goal outside the editor. Render the preceding turn's latest progress once in the live Chat transcript. Keep delivery details in /status and never submit progress as a message. Open the goal editor only on explicit edit or creation. Never replay an unconfirmed change or route it through ordinary chat. See docs/agents/ui-features.md.
