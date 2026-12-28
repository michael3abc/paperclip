# execution-semantics

When a shared Bridge worker lacks a host-qualified model, has an invalid host
configuration or conflicts with its pinned provider, setup records
`bridge_worker_route_invalid`. The normal deterministic-failure notice applies
once. Automatic retries and saved-work continuations cannot select a different
host. The responsible agent must correct the selection on the original task,
then resume through normal admission. Existing fixed-host settings, Owner stops
and permissions still apply.

A scheduled disposition repair with a matching active owner and retry agent
remains with that agent. Recheck ownership under lock before recording an
original-main notice. A cancelled source in the same task and agent ancestry
forbids an automatic successor, including a renamed wake. Preserve Stop,
pause, handoff and stale rejection receipts. Finalize review and rework
ownership before interrupting the previous run. Keep transient backoff and
deduplicate actionable deterministic notices until their cause changes.

Moved from `AGENTS.md` on 2026-11-13 and rewritten the same day for liveness-first.
Binding source: `/home/michael/services/docs/agents/liveness-first.md` (Owner
2026-11-13); it wins over any conflicting rule here or in `doc/execution-semantics.md`.
Read this file before acting on run retry/cancel, stop, session authority or input.

The superseded fail-closed rules (stop proof and the 0/30/120/300s settlement
ladder as a gate, never-replay of unknown input/session/operation outcomes,
non-delivery proofs as admission conditions, session-authority/generation CAS,
`binding_reconciliation_required`, permanent `agent_run_superseded`, uncertain or
`needs_attention` handoffs, recovery budgets that return work to the Owner) must
not block, pause or refuse work. Historical runs, receipts and audit records are
kept unchanged; nothing here rewrites history.

## Unknown outcome: abandon and resend

- Unknown outcomes include an uncertain session start, a lost ack, an unconfirmed
  stop, a lost process, a Bridge restart and a server restart.
- Abandon the prior run (`abandoned_prior`), release every lock, claim, holder and
  slot, and resend. Resend in the original native session when it still exists,
  otherwise in a new session.
- Prefix the resent prompt with 「上一次可能已部分執行，先檢查現況再做」 so the agent
  inspects current state before repeating any mutation.
- On startup, runs left `running` by the previous process become `failed` /
  `process_lost` (transient). Shutdown interruptions use `server_shutdown_interrupted`.

## Terminal releases everything

A run in `succeeded`, `failed`, `cancelled` or `timed_out` releases every gate at
once: workspace, holders, slots, retirement and the next run. Native-stop
verification, stop evidence and cleanup receipts are collected best-effort in the
background and never block admission, dispatch, retirement or another run.
Owner Recheck may still inspect a cancelled run; it is diagnostic only.
A terminal remote writer also releases its admission hold before save/lease cleanup.
Legacy stranded-work escalations attributable only to that writer are settled
and owe one durable continuation; the later cleanup/released-writer pass does not
owe another. Explicit Owner decisions, pauses/cancellation, task dependencies,
newer runs and board-owned export recovery for accepted unsaved files retain
their independent controls. Gate release never deletes the retained dirty root.
An unsafe archive (`restore_unsafe_archive`) is a file-integrity failure, not
unconfirmed stop evidence. Its action/source-run pair must match company and
task; it remains a workspace repair obligation until scoped verified repair,
completed workspace recovery or a saved fresh-workspace readiness receipt is
present. For an automatic handoff, match the resolved system action, source
run, isolated directory decision, retained-file disposition and recording
time on both fresh continuation receipts. Mismatches retain the hold. This
only releases admission into the fresh workspace. It never certifies the
old archive as safe or releases a separate retained export or ownership hold. Board-owned unsaved native export recovery
retains its existing separate protection.
Failed restores with a bound retained source also preserve their unsaved files.
The predicate checks company, task, stopped run, native descriptor, lease and
remote path together; a cleanup receipt alone cannot create this hold. A board
action retains that protection when the existing system-recovery service adopts
it. Agent-owned retrying exports do not acquire it. Verified copyback, completed
recovery, the Owner's saved fresh-workspace choice, or the existing automatic
fresh-isolation exit for saved input releases it automatically. The fresh exit
must retain its scoped readiness receipt and source IDs; it never writes into
the retained source.
`resumeNativeWorkspaceSync` leaves ordinary cancelled exports rescue-only. The
recovery service supplies its separate `assertRecoveryWriteAuthority` capability
only for this exact retained-file hold, and rechecks maintenance ownership,
source allocation and current writers at the host-write boundary. No saved
descriptor or session format changes; prior-release references keep their
existing validation and refusal behavior.
A reconciliation cause alone is not a file-recovery candidate: batched reads
must also prove the scoped unsafe archive or retained real files. A Stop
coordinator with an outstanding file hold must not enqueue saved input while
its executor or finalization owner is unverified; the input remains saved for
the authorized coordinator. This does not restore a global Stop-evidence
admission gate. After the files are saved, the startup owner's scoped
before-provider-turn cancellation receipt plus the absence of provider events
or results can prove that no turn ran. With no active executor or finalization
owner, ordinary saved-input admission does not need a later physical cleanup
receipt for that source.

Queue claims return null for an already terminal row without changing the row
or its wake; the existing running-row path is unchanged.

Saved-message recovery follows the same rule: a terminal native source does not
need a committed finalization record. Preserve missing or failed finalization
evidence while the next authorized input passes normal admission.
Queue claim and provider dispatch distinguish missing evidence from definite
invalid input (HOM-1003 main decision, 2026-12-06). Missing, mismatched-actor or
terminal receipts are unknown: log `Saved input authority could not be verified;
continuing under liveness-first`, then retain ordinary admission and dispatch.
This includes system card notices, Owner question answers carried by an agent,
cross-agent comments, provider-limit retries and mixed carriers. Do not require
a separate human receipt for these established producer shapes.
Only persisted invalidity cancels with `queued_input_authority_invalid`: a
referenced comment is deleted or belongs to another company/issue, a run or
referenced wake names another company/agent/issue, the primary wake is bound to
another run, or the input is
older than a recorded Owner Stop without its own explicit continuation authority.
An "interrupt and send" stop (`queued_message`, naming
`queuedCommentInterruptQueueId`) is the request to deliver that saved queue: it
never bounds a carrier whose primary or source wake is that queue (HOM-411,
2026-12-08). It still bounds every other carrier, and a later Owner Stop still
bounds the queue's own carrier.
Source wake IDs are historical provenance and may retain an earlier retry run;
only the primary wake claims the carrier's current run binding. Source receipt
company, agent and issue scope still apply. Missing records alone do not prove
a scope mismatch. The early queue check applies
only these definite-invalid predicates; other gates retain their original position.
Cancelling an invalid unstarted carrier atomically saves independently receipted
human inputs with their source provenance for normal, exactly-once admission.
Unknown receipts add no hold and do not relax pause, budget, review, assignment,
Stop or retained-file protection.
If a scoped file-repair hold meets an already queued, unstarted carrier, leave
that run and its wake/comment context in the queue and notify file recovery.
Do not cancel it through the older strict human-receipt defer path: unknown
receipts, system carriers and mixed-author input still need preservation.
Once the file hold releases, claim the same carrier through ordinary admission;
the definite-invalid input check still precedes this file wait (HOM-1031).
After repair, a continuation probe returning no source without an explicit
blocked reason is a no-op. Relay the saved input through ordinary admission;
do not leave it waiting for already completed recovery. The normal queue still
enforces Owner Stop, assignment, pause, budget and review controls.
The probe explicitly refuses a missing task, a changed assignee or a terminal
task, so saved input cannot reopen an Owner-cancelled task or wake its old agent
through the completed-recovery no-op path.
Ordinary queued comments must include a message after the user's recorded Stop
request, even when stop acknowledgement or cleanup proof is still pending and
the special continuation probe has no source. Compare the request time,
not delayed workspace-finalization time; an explicit continuation retains its
separate later authorization. The personal board Retry exception below also applies. Stop evidence reads are company/agent/issue scoped
and paged with only the cancellation projection, rather than full run results.
A fresh task Retry retains its exact terminal source as `interruptedRunId` in
its continuation envelope, including a refused pre-dispatch admission. This
renders the inspect-existing-work / never-replay-tool-history notice in both fresh
and resumed prompts; the marker grants no preparation continuation authority.
An automatic `transient_failure_retry` also retains this notice for its exact,
task-scoped terminal parent, including a parent with an unknown result body.
After that Retry is queued, lift only its ancestry's system failure block, using
the existing status-version, human attribution and dependency checks. A human,
declared, dependency or newer block stays in place.
Preparation-only Retry can retain its saved directory after automatic retries
are exhausted. The host exhaustion event must match the run's failure class and
durable retry accounting; promotion must occur after the recorded due time.
Provider events, changed retry metadata and execution evidence still invalidate
that preparation-only certificate. Requested adapter strategy is distinct from
the realized directory; verify placement and preserved files.

Git scan timeout/saturation failures certified by
`failedPreparationOwnsBoundedRetry` retain the bounded preparation retry budget.
These codes stay deterministic in the general classifier to prevent a second
retry lane; only the legacy bootstrap proof with `providerWorkStarted: false`
selects the preparation exception. Permanent scan failures and configuration
errors do not acquire retries from caller-supplied budgets or retry metadata.
Typed workspace restore failures with `remoteWorkspaceRestore.retryable=false`
retain that refusal at setup settlement and at the general retry scheduler.
They cannot enter a retry lane through the broader preparation error code.

## Failure classes

`server/src/services/recovery/failure-classification.ts` (`classifyRunFailure`)
is the single classifier for every retry and re-wake path (bounded retry, release
recovery, stranded-issue reconciliation).

- Transient: Bridge/host unavailable, `inactivity_timeout`, `session_busy`,
  `process_lost`, server shutdown, `abandoned_prior`, provider transients, lease
  lost, and every former ccpocket "uncertain" or gate code. Retry automatically with
  30s×2ⁿ backoff capped at 30 minutes, unlimited attempts; one deduplicated notice
  at the 5th consecutive failure.
- Deterministic: bad configuration a retry cannot fix. No automatic retry; one
  notice per (issue, code). Notices never block dispatch.
  A refused Antigravity `/swarm` (`antigravity_swarm_unavailable`) is also
  deterministic; automatic continuation never repeats a refused command.
  This includes sandbox disk exhaustion (native_sandbox_disk_full and
  sandbox_disk_full) and permanently denied agent-interaction delivery
  (agent_interaction_delivery_denied), and Bridge model/provider configuration
  mismatch (`model_provider_mismatch`); all recovery paths use this same table.
  Explicit retry budgets and persisted transient metadata cannot override a
  deterministic code. Attributed system cancellation keeps its transient policy.
  Bridge model/provider mismatch is also a configuration choice in
  `continuation-cause.ts`; fresh-continuation JS and SQL reads must not treat it
  as system-owned work to resend. Run telemetry reports this configuration
  mismatch as `waiting_for_person`, even with a generic provider category.
  An invalid shared-worker selection is a separate platform setup error.
  Telemetry does not create a wait, change assignment or authorize a retry.
- Unknown codes: retry 3 times as transient, then treat as deterministic.

An authorized Retry of a verified pre-dispatch cancellation uses that saved
non-delivery receipt; it does not wait for provider delivery evidence. If the
cancelled admission never owned the preserved workspace, retain a fresh attempt
and leave the original saved snapshot intact.

Shutdown and process-loss recovery keep the chain's persisted failure counter and
backoff; they do not implicitly open a separate upstream server-restart window.
Preparations interrupted by shutdown, process loss or controller loss before
provider work retain their own durable counter without a retry limit. An ordinary
bootstrap failure keeps its failure counter and provider retry deadline; proof
that provider work did not start does not turn a failure into an interruption.
When an interrupted-preparation retry becomes due, its exact same-company,
same-task and same-agent terminal legacy predecessor's checkout is released in the
promotion transaction. A different execution or checkout owner still prevents
promotion, and pause, review and dependency checks still apply.

Sandbox provider lease acquisition failures retry automatically through an
outage. After the initial retry delays, the wait grows to at most 30 minutes
between attempts. One eligible waiter probes per environment until a lease is
acquired. The automatic-run brake can defer starts and schedules another check.
The fifth consecutive failure posts one notice with the scheduled retry time.
Owner Stop, cancellation, pause, and budget limits still govern admission.

Immediate release recovery obeys the same backoff. A per-host in-memory circuit
breaker (`server/src/services/host-circuit-breaker.ts`) defers wakes for an
unavailable host until its `openUntil` (30s doubling to 30 min); deferrals are not
failures, and one notice is allowed after an hour open.

## Inactivity

30 minutes without any new run event: the adapter interrupts and fails the run with
`inactivity_timeout` (transient). As a fallback the server cancels any run silent for
35 minutes, which also frees its PM slot. Output-silence watchdog signals are
informational and never create a decision the Owner must clear.

## Session authority

Resident Bridge session authority is server-owned and last-writer-wins. A claim
succeeds when the run is `running`, not cancel-requested and bound to the same
task; it writes generation+1, revokes the prior authority and records
`takeoverFrom`. The advisory lock waits (bounded statement timeout) rather than
failing busy. Legacy bindings without authority and deleted conversations get a new
binding instead of a refusal. A late finalizer or adapter JSON never grants
authority to a run that is not running.

A running `ccpocket_bridge` run that has never acquired authority may relay
`ask_user_questions` with explicit `human_only`, `none` and its own `sourceRunId`
only while it is the issue's current `executionRunId` or `checkoutRunId`, or withdraw
an interaction with its own `sourceRunId`; middleware and transactional checks share
this narrow exception, and cancellation, fresh-continuation supersession, revoked
or replaced authority and every other write remain fenced.

## No system-imposed stops

The system never sets an agent pause, `needs_attention`, `uncertain`, "Owner
intervention required" or any state a human must clear. Owner pause, Stop and
cancellation still apply: a cancelled run is not resent automatically, and the GUI
cancels only the selected run.

## Input and comments

Issue-bound wakes use `wakeQueue.admitIssueWake` to lock the company-scoped issue
and persist admission plus saved-input receipts in one transaction. Heartbeat
keeps workspace/main request validation in that callback; `prepareRecovery`
provides busy/fresh admission after checking continuation ownership, including
saved Retry and queued-comment requests. The lightweight preflight preserves
conversation-requester ownership; a saved owner message does not authorize another
requester. Recovery deferral retains one-shot review, approval and changes handoffs
as durable receipts. Fresh admission preserves deferred durable Chat promotion
and reassignment input ownership. Notifications and dispatch follow commit; authorization
contention rolls back all writes and buffered effects. Native terminal failures
retain the fork failure scheduler and never restore automatic blocked recovery.

- Before claiming assigned work or restoring a block, check the selected
  source and its same-company, task and agent retry lineage using dispatch's
  cancellation rules. Recheck before recording a continuation and when delivering
  or folding a pending record. A prior retry denial alone grants no Stop.
  A rejected source cannot become an ordinary sweep wake. Independent input
  and personal Retry keep their own admission checks. Dispatch checks again.
- New human or project-main input supersedes automatic retry of a failed
  predecessor. Fresh explicit comments keep their own input receipt and never merge
  into a retry/continuation envelope. Save comments and reopen under the issue lock.
  A `worker_instruction` receipt belongs to the comment with the same ID.
  Receipts on the same company/task/worker retry lineage are inputs already
  assigned to that lineage. An acknowledged instruction is excluded from the
  superseding check. Rejected, uncertain or still-sending instructions are also
  excluded and travel in the retry's `wakeCommentIds` and `commentIds`.
- An automatic `retry_input_superseded` or `retry_source_cancelled` denial
  describes a past admission check. Each new attempt checks for independent
  input again and walks through those denials to any actual Stop or other
  authority-revoking gate. Explicit task-control attribution, Owner Stop,
  cancel and pause retain their existing authority.
- A main-dispatched worker task in `todo` or `in_progress` can notify the main
  after a non-operator automatic continuation refusal leaves no queued or running
  run, or after the fifth transient failure. Paperclip saves one system notice
  and one `worker_task_stalled` wake receipt in the main's current Chat, using the
  current handoff or the creating project main. The receipt key identifies the
  source task, error code and episode. Another provider attempt opens a new
  refusal episode and success resets transient-streak notices. The wake uses
  ordinary Chat admission, including pause and input checks. The notice leaves
  task disposition to the main and the existing retry policy.
  The saved receipt is its own outbox (HOM-1170): a busy main keeps that one
  deferred row, and periodic rescans never add a busy duplicate. Delivery waits
  15 seconds after the notice, so that superseding input becomes visible. The
  sweeper and the release drain then recheck the stalled task. Newer queued or
  running task work, a later source-agent success, a newer notice, a `waiting`
  external wait, or a task that is no longer the worker's open task sets the
  wake to `skipped` with `worker_stall_resolved`. The notice comment stays.
  A transient-streak notice ignores newer work and newer notices, because its
  automatic retries continue. A real new stall saves a new receipt and notifies once.
- A board actor or the task project's main may supersede an issue-bound automatic
  retry with an explicit assignee/status change while it is `scheduled_retry` or
  `queued`. Cancel that retry with a status guard and release its execution lock
  before applying ordinary mutation checks. A retry already `running`, or an
  ordinary queued assignment, retains the existing ownership protection.
- Main Bridge agents execute with their own adapter and AI connection even when
  review handoff leaves worker selections on the task. Preserve those selections
  for subsequent worker reassignment; rejecting a confirmation keeps the current
  assignee and does not convert the worker configuration into main configuration.
- Worker output and interaction answers are not new execution intent.
- Ordinary agent comments keep their verified agent-author namespace; saved-user
  recovery remains human-only.
- Show the concrete cause of a failed run; only queued/running work, a scheduled
  retry or active recovery displays waiting.
- Notification hints project only company/run identifiers; never serialize caller
  DB handles or private payloads.

## Answer to an agent's own blocking question (HOM-424)

- An answered `wake_assignee` question continues the task its asking agent
  blocked to wait for it. Native agents prove the wait through the status
  decision's `awaitingInteractionIds`. Legacy adapters (ccpocket_bridge) prove it
  when the current blocked state, pinned by `statusVersion`, was set through the
  issue API by one of that agent's own runs after it asked the question.
- A person, or a main agent deciding on the person's behalf, may answer; the
  asking agent answering itself proves nothing.
- A later block by anyone else changes `statusVersion`; the answer then cancels
  as `issue_not_in_progress`, and checkout re-checks the same version.
  Implementation: `server/src/services/blocked-question-answer.ts`.

## LRH external waits (HOM-543)

`issue_external_waits` is the narrow exception to
`PAPERCLIP_AGENT_ISSUE_MONITORS=disabled`. It registers an external LRH run;
there is no timer, polling, monitor reschedule or check-now permission.
Agent monitor create/update/check-now still returns 403
`agent_issue_monitors_disabled`.

The current agent assignee (without a user assignee), or a board actor with issue
mutation access, may call these company-scoped endpoints:

- `POST /api/issues/:id/external-waits` with `{service, externalRef}` returns
  `{wait, created}`. Closed issues return 409 `external_wait_issue_closed`.
  Existing identities return their unchanged row with `created:false`.
- `POST /api/issues/:id/external-waits/complete` accepts the same identity plus
  optional `outcome` and `commentId`, returning `{wait, woke, reason?}`.
  A comment must belong to this issue. Completing without prior registration
  supports jobs armed before this release.
- `POST /api/issues/:id/external-waits/cancel` changes waiting to cancelled,
  returns `{wait}`, and never wakes. A missing identity returns 404.
- `GET /api/issues/:id/external-waits` lists rows with ordinary issue read access.

Only `service:"long-running-harness"` is accepted. `externalRef` is 1–128
characters matching `^[A-Za-z0-9._:-]+$`. Other agents receive 403
`external_wait_not_assignee`. Identity is unique by company/issue/service/ref.

Waiting counts as a durable disposition only on an open issue and for its
current assignee (or a board registration with null agent). Completion/cancellation
removes that path; old assignees cannot keep a reassigned task waiting.
Recovery, assigned-work and run-end handoff use the same SQL existence predicate.
The read-only `displayStatus` projection uses it too: an `in_progress` task with
no queued/running run, open recovery hold or pending review, but a waiting external
wait, shows as `monitoring` (blue clock) instead of the not-running `todo` glyph.
The lifecycle status and the wait row are unchanged.

Completion and its heartbeat receipt commit together under normal issue wake
admission. Only the first completion can wake: repeated completed/cancelled refs
return `woke:false, reason:"already_settled"`. Only `in_progress`/`in_review`
issues with an agent assignee and no user assignee wake; other statuses record
completion with `reason:"issue_<status>"`. The unique receipt key is
`external-wait-completed:<issueId>:<service>:<externalRef>`, reason
`external_wait_completed`. Payload and context retain `externalWait` and the
completion comment reference (`LRH_COMPLETION v1`). Busy execution retains a
separate deferred wake for promotion after the active turn. An admission failure
is surfaced and rolls back the completion, so it cannot consume a waiting target
without its wake receipt. No monitor columns change.

## Repository agent rules (HOM-777)

Moved verbatim from `AGENTS.md` on 2026-11-27. These rules remain binding;
read the matching topic before changing it. Repository policy precedence is unchanged.

### Due monitors

Due monitors and claimed wake_owner recovery can wake a waiting main Chat only through their persisted schedule
and claim guard. Named admission waits retain the monitor; unclassified null
admissions consume the existing attempt ledger and clear at three total attempts
or the smaller configured limit. Deferred monitors, including unchanged recovery
holds, recheck with exponential backoff from 30 seconds to at most 60 minutes;
claim eligibility and the next scheduler wake use the same deadline. Deferrals
preserve issue updatedAt until the monitor clears. Record static refusal reasons; preserve stale
wake rejection and the agent scheduling API switch. See doc/execution-semantics.md.

### Liveness-first classifier and retry ownership

Execution is liveness-first (Owner 2026-11-13). The binding source is
`/home/michael/services/docs/agents/liveness-first.md`; it supersedes every
fail-closed rule in this repository's docs (stop proof, settlement ladders,
never-replay of unknown input, session-authority CAS, workspace admission gates,
system-set pause/`needs_attention`/`uncertain`). Historical runs and receipts stay
unchanged. An unknown prior outcome abandons that run, releases every lock, claim,
holder and slot, and resends in the original native session if it still exists,
else a new one, prefixed 「上一次可能已部分執行，先檢查現況再做」. A terminal status
releases every gate; stop evidence is background best-effort. Failures are
transient (30s×2ⁿ backoff capped at 30 min, unlimited, one notice at the 5th
consecutive failure), deterministic (no auto retry, one notice per issue and code)
or unknown (3 transient retries, then deterministic). Bridge model_provider_mismatch
is deterministic. Board/project-main assignee or status changes supersede only
not-started automatic retries; running and ordinary queued ownership stay protected.
Main Bridge runs use their own adapter/AI settings despite retained task worker
selections. Shutdown/process-loss retries
retain the durable backoff counter instead of opening a fresh restart window; see
`server/src/services/recovery/failure-classification.ts`. Owner Stop/cancel and
manual pause still apply and revoke automatic retry. New human or project-main
input supersedes automatic retry of a failed predecessor and keeps its own input
receipt. See `docs/agents/execution-semantics.md`.
Sandbox disk exhaustion (native_sandbox_disk_full, sandbox_disk_full) and permanent
agent_interaction_delivery_denied and antigravity_swarm_unavailable are deterministic in the unified classifier.
Bootstrap non-delivery alone does not select interrupted-preparation retry accounting:
require system interruption, process loss or controller loss. Ordinary failures keep
their failure counter and provider retry deadline.

### LRH wake admission, preflight and Retry

LRH external waits settle with their one-shot heartbeat receipt under issue admission; see docs/agents/execution-semantics.md.
Issue wake admission belongs to wake-queue.admitIssueWake: retain the company-scoped
issue row lock and durable receipt writes in one transaction, run fork workspace/main
policy in its callback, and dispatch only after commit. Do not restore automatic
blocked recovery or transaction-scope compatibility shims. See
docs/agents/execution-semantics.md.
Lightweight preflight preserves conversation-requester ownership; prepareRecovery
checks saved Retry and queued-comment ownership before busy/fresh admission. Keep
one-shot execution review/approval/changes handoffs durable in recovery deferral.
Verified pre-dispatch cancellation receipts need no provider delivery evidence.
Keep a fresh attempt when that admission never owned the preserved workspace.
Fresh task Retry keeps its exact terminal source in interruptedRunId for the
inspect-existing-work prompt, without borrowing preparation continuation authority.
Only after queue admission may it lift its ancestry's system failure block;
preserve human, declared, dependency and newer blocks.

### Terminal-run saved input

Saved input behind a terminal native run must not wait for finalization to become
committed; retain the original evidence. See docs/agents/execution-semantics.md.

### Runner replay responsiveness

Runner replay must keep authenticated lease renewals and order-independent command
results responsive during slow event commits; bound the queue without pausing TCP ingress.

### Edited Chat input (HOM-1325)

Edit and resend records an ordinary user Stop for the exact running turn that
received the original, then saves the replacement as new input. The replacement
postdates the Stop and is admitted through the existing comment wake path.
The wake identifies the original timestamp and says to use the replacement.
If the stopped turn had started, it includes
「上一次可能已部分執行，先檢查現況再做」.

Superseded comments are readable history. The saved replacement marker excludes
the original from the outbox, fresh session replay, pending-run admission, the
personal Stop Retry exception and non-delivery notices. A failed replacement
transaction preserves both the original and any Stop already recorded.

## Rejected queued comment presentation (HOM-1114)

Dispatch cancellation for invalid saved input, a superseding retry input, or a
cancelled retry source writes `resultJson.commentNonDelivery` in its existing
run CAS transaction. Its scoped comment IDs exclude valid inputs recovered into
ordinary admission. This receipt is visibility only, never a retry or admission
permission. Comment reads derive read-only `nonDelivery` from it, suppressing
edited/deleted revisions and delivery-proven inputs; Chat/Classic retain a nearby
繁中 explanation asking for a new message. Run ledger compact projections carry
only the closed reason, not the comment ID list. The notice grants no input authority; the personal board Retry exception below
uses its own durable authorization. See `docs/api/issues.md` for the wire contract.

## Personal board Retry of undelivered Stop input (HOM-1126)

Owner 2026-12-08, HOM-411 TODO #325: only a newly saved Retry personally clicked
by a board human may carry that same person's undelivered pre-Stop comments once.
The HTTP route distinguishes a human click from an agent using a Retry grant;
automatic restart/provider recovery, maintenance, agent requests and other users'
comments retain existing behavior. No new migration or alternative admission path.

`task-retry` records `ownerStoppedInput` on its durable intent only for that click.
Candidates come from the exact stopped run, or an unstarted Retry carrier whose
saved rejection is `input_before_owner_stop` and whose same-company/task/agent
ancestry reaches that Stop. Do not search unrelated task history for input.
A comment at or before an earlier Stop is excluded, and a newer Stop invalidates
the saved authorization. The author must be the clicker, with user provenance,
no creating agent run, a nonempty body and no deletion. All persisted task bindings
must agree. Missing or mismatched authority grants no exception.

Queue admission attaches the selected IDs to the new run. The shared queued-input
classifier rechecks the durable Retry's generation, actor, Stop, exact admitted
run and company/task/agent scope; queue claim, dispatch and recovery keep that
classifier's authority. Current saved content is assembled at dispatch, including
edits since Stop. Existing delivery evidence excludes consumed comments even if
later edited, so repeated Retry cannot reuse the same Stop to deliver them twice.
A copied run context or automatic child has no independently bound Retry receipt.
Other Stop/cancel/pause/hold, budget, assignment, review and Retry admission gates
remain in place. A Retry deferred by those gates does not consume input.

HOM-1114 continues to remove a comment's `nonDelivery` projection when later
delivery evidence exists; immutable rejection receipts remain. This only affects
new Retry intents after rollout. Never rewrite historical cancelled runs or
receipts, recalculate old intent authority, or replay historical messages.

## Moved from `AGENTS.md` on 2026-12-28

Moved verbatim; these rules stay binding.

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

- A terminal run status releases every gate (workspace, holders, slots, retirement), including remote writer admission. Writer-only legacy board escalations settle with one durable continuation; explicit Owner controls and board-owned unsaved-file export protection remain. Stop evidence is collected best-effort in the background and never blocks admission or dispatch.
- External Runner reads classified by the server settle definite failures as tool errors. An unknown mutation outcome does not block: the run is resent with the liveness-first prefix so the agent checks current state before repeating it.
- The system never sets an agent pause, `needs_attention`, `uncertain` or an Owner-intervention requirement; only the Owner pauses or cancels.
