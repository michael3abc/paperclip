# session-bridge

## Measuring startup

The existing `adapter.invoke` event for `ccpocket_bridge` includes
`context.serverPreparation` for server steps of at least 50 ms, up to 200
records per run. Each entry contains `step`, `ms` and `outcome`. The adapter
also supplies `context.adapterPreparation` with elapsed and stage times in ms.
Directory preparation and Bridge connection can overlap. Missing steps carry
no observation. The server trims only the `heartbeat.prepare.` prefix. Nested
names such as `skills.inventory` retain their namespace. Neither array nor
stage totals measure model time. Use the
dispatch receipt and the first text timestamp to measure that interval.

The recent run read checks the company, agent, issue linkage and Chat provenance
before limiting by creation time and run ID. Only those selected IDs need the
full summary projection. Keep the full history and ID batch paths separate.
Chat comment hydration requests only IDs outside the current run window.
Restored data is provisional until refreshed. A stale in-flight batch cannot
replace a completed turn with a running state. ID lookups still check company,
direct or activity membership and the Chat's own provenance.

For a comment input, inspect JSON only for comment-added and queued-steer
actions. Require a matching provider acceptance or start event before reading
a first-turn receipt. Keep the existing revision, owning run, company, issue
and agent checks. An unaccepted receipt leaves the comment pending.

## Main Chat delivery and context

Codex and Claude compact their own sessions. Paperclip sends no compaction
policy or end-of-turn maintenance call. Restore current rules and TODO on a
native context change, and keep incremental prompts in an unchanged context.

After the Owner's message is durable, the server drains the deferred text
queue on commit and when the adapter signals an accepted, owned live turn.
No browser is required. Check company, author, session generation, queue
revision and target run before transport. Preserve message order and receipts.
A file, voice, edit, explicit queue, fresh session, interaction or uncertain
delivery at the head stays in the existing queue flow. Never switch a failed
steer to an interrupt. Recheck history and card state on result, status,
permission or background changes, including events during I/O.

Moved from `AGENTS.md` on 2026-11-13 and rewritten the same day for liveness-first.
Binding source: `/home/michael/services/docs/agents/liveness-first.md`; it wins over
any conflicting rule here. Native session bridge: startup recovery to main Chat,
Codex steering, session-bridge keys.

Superseded here and never used to block work: resending uncertain input is no longer
forbidden; original-main blocker failures and their retries are no longer reserved for
Owner escalation; workspace-creator deferred admission and workspace waits no longer
exist; the three original-worker admission budget and "unsettled repair receipts
block later attempts" are removed. Unknown outcomes follow
`docs/agents/execution-semantics.md`: abandon, release and resend in the original
native session (else a new one) with the 「上一次可能已部分執行，先檢查現況再做」 prefix.

Saved native sessions may remain available after a stopped run or a task status
change. Session retention never creates a wake or overrides Owner Stop, task
cancellation, agent pause or requester ownership; a subsequent authorized input
still passes ordinary admission. Unclaimed inherited follow-ups restart preparation
without attaching to the predecessor's active execution.

External chat assignment wakes can carry a readable issue identifier as the task
key alongside its UUID. Before Bridge session lookup, heartbeat maps an exact,
non-empty identifier match on the issue loaded in that company to its UUID. The
lookup, claim and saved session use the UUID. The recorded wake, source comment
and conversation authorization retain their original values. Other task keys and
adapters follow their existing paths, including the claim's admitted-task check.

## Startup failures and original-main notices

Original-main blocker delivery uses the recovery action's evidence and the existing
delivery coordinator; keep creator/conversation identity and read permissions.
Never recursively wake the same blocked native session. A failed notice turn is
classified like any run failure (transient retries with backoff, deterministic
notifies once per issue and code). Main repairs within its existing authority and
may ask the Owner a question in the original conversation as an ordinary agent
choice; the system never parks work waiting for that answer.

Workspace bootstrap failures fall back to the resolved cwd (workspace = directory)
instead of returning a recovery action. Busy main agents wait for completion events
instead of being interrupted by recovery notices. Historical forwarding is
Owner-only and explicit. Terminal-holder reconciliation never cancels live work or
clears files based on idle status. Keep `doc/DEVELOPING.md`, validators and OpenAPI
aligned. The shared task detail page mounts the creator recovery card for
system-attributed startup failures in both new Task Chat and classic Chat; suppress
the nested duplicate card and generic Retry banner.

## Codex steering

Queued-message Interrupt acknowledges the durable queue intent and cancellation
fence before waiting for Bridge/native/process Stop. This also applies when the
owner's Chat preempts the same main agent's task. A 200 response returns the current
queue, which can still be waiting for the handoff; it is not a Stop receipt.
The original cancellation owner continues Stop, evidence collection and ordered
queue promotion in the background. Pre-acceptance failures still reject the HTTP
request; later failures are logged and preserve the saved input for recovery.
Queue revision/ownership checks, direct-input receipts and exact-run correlation
remain authoritative; acceptance never replays unknown native input.

Human Chat wakes must name the conversation owner as requester before queue
admission. An owner-authored saved comment, including `/new`, does not authorize
another human to enqueue a turn. Reject before persisting a run or wake receipt;
system and agent delivery keep their existing authority checks.

Codex main-agent Chats using ccpocket_bridge supplement the exact active turn
through adapter chatSteering and Bridge paperclip_codex_steer_v1. Persist the
effective dispatch's role/provider/model before adapter I/O, without prompts or
credentials; an adapter-type-only admission snapshot cannot select steering.
Enter saves the comment and immediately sends it through the native steer path,
awaiting its acknowledgement without a separate queue action. A browser whose
live-run cache is behind uses the server's current target, while an observed
successor to an already-known target is never substituted. Persist the
queued-comment reservation before provider I/O, preserve original run/result
correlation, and remove only acknowledged IDs from the latest queue. An unacknowledged
steer never blocks queue promotion: the comment stays queued and is delivered again
with the liveness-first prefix. Other harnesses retain Chat interrupt behavior;
ordinary task queues are unchanged. Attachments and interaction responses retain
their normal turn boundaries.

## Session-bridge keys

The remote-host-b pilot uses the explicit runtimeConfig.sessionBridge binding; Bridge
owns the pinned native session. New chat comments use a durable receipt inbox and
never fall back to a heartbeat on disconnect or re-deliver historical comments as new
input. Keep native MCP scope and the configured connector gateway separate.
session_bridge keys may invoke assigned connectors only with allowAssignedTools; they
cannot manage connections or fabricate runs. The connector HTTP boundary preserves
ToolGatewayHttpError status, reasonCode and public details (including approval and
dispatch receipts); unknown errors stay redacted. Never replace an upstream failure
with success. Uncertain provider sends follow the liveness-first resend rule. Update
the canonical contract in doc/plans/2026-11-10-session-bridge-key-scope.md with
protocol changes.


## Main → worker instructions

The project lead main's `POST /issues/:id/comments` and PATCH `comment` default to
same-active-turn steer while that task's worker is running. `deliveryMode: queue`
keeps normal wake delivery; idle workers and already queued messages retain their
original delivery boundary. `POST /issues/:id/continue` with the same handoff comment
reads its direct receipt instead of creating a second wake. System notices, external-chat tasks and
non-main comments retain their existing attributed wake boundary. Owner holds, paused workers and closed
or review-stage tasks never gain direct-input authority.

A `clientRequestId` (`commentClientRequestId` on PATCH) preserves the agent-authored
comment identity on retries. The skipped `worker-instruction:<commentId>` wake row
is a direct-input receipt, never executable queue work; its primary-key UUID is the comment UUID. Reserve it under the issue
lock before provider I/O. Preserve the active dispatch's adapter and exact native
session/turn, and wait for acknowledgement. Rejected, unsupported and unknown sends
return 409 with the comment, target run and receipt IDs; they never silently queue,
resend or create a session, including a subsequent Continue or mode change.
`GET /issues/:id/worker-instructions/:receiptId` reads the original receipt and
reconciles a late acknowledgement only for its pinned turn; it never sends input.
Existing run recovery follows liveness-first independently; these input errors do not pause
or cancel the active worker. Codex Bridge workers require the paired adapter's
`chatSteering` registration; other providers must expose steering explicitly.

## Repository agent rules (HOM-777)

Moved verbatim from `AGENTS.md` on 2026-11-27. These rules remain binding;
read the matching topic before changing it. Repository policy precedence is unchanged.

### Main-to-worker steer and decision cards

Main→worker comments default to active-turn steer for a running worker of the lead main's project;
explicit deliveryMode=queue, idle and already queued inputs keep their boundary. Direct-input
receipts are never replayed or silently queued after rejection/unknown acknowledgement. Agent Chat
cards show orange `pending` for Owner-actionable plan/approval decisions, ahead of working/waiting;
resolved, expired, draft and agent-delegated requests do not qualify. See docs/agents/session-bridge.md
and docs/agents/ui-features.md.

### Codex main Chat steering

Codex main Chat sends use native steer by default, including Enter during an
active response. Persist the effective role/provider/model before Bridge dispatch;
never derive the active run's routing from subsequently edited agent settings.
Await native acknowledgement and retain original run/thread/turn correlation.
See `docs/agents/session-bridge.md` for queue and unavailable-turn semantics.

### Human Chat requester ownership

Human Chat wake requesters must be the conversation owner before queue admission;
an owner-authored saved message never grants another requester's authority. See
docs/agents/session-bridge.md.

### Queued-message Interrupt

Queued-message Interrupt returns after durable intent and cancellation fencing;
Stop and ordered queue promotion continue under their original owner in the
background. A 200 is acceptance, not process-stop proof, including main Chat task
preemption. See docs/agents/session-bridge.md.

### Session-only MCP definitions

Session-bridge-only MCP definitions live in packages/mcp-server/src/session-bridge-tools.ts;
keep them separate from the Runner legacy MCP catalog in tools.ts. Regenerate the
Runner capability source anchors when legacy definitions move, and verify both
catalog surfaces without granting session-only tools to heartbeat clients.

## Moved from `AGENTS.md` on 2026-12-28

Moved verbatim; these rules stay binding.

For Bridge dispatch, record only step names, outcomes and durations in the
preparation fields of the existing invocation event. Never cache secrets or
share an issue read across viewers. Keep both historical redaction bindings
and recheck company, Chat provenance and activity membership on selected runs.
Limit eligible run IDs before projecting the recent window. Preserve nested
scope names when recording preparation. Check action and turn acceptance
before expanding input receipts. See
`docs/agents/session-bridge.md` and `doc/DATABASE.md`.

Bridge execution uses the issue UUID for session lookup, authority and persistence
when the wake task key exactly matches the non-empty identifier loaded in the run's
company. Preserve the original wake and its authorization. See `docs/agents/session-bridge.md`.
Before session authority is claimed, a running Bridge run may only relay an explicit
human-only, no-continuation question for its current execution/checkout issue or
withdraw its own source-run interaction. Keep the shared middleware/service fence;
never extend this exception to cancelled, superseded or formerly authorized runs.
