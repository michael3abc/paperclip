# Main agents and shared workers

## Restricted collaboration

The company owner can grant individual mains and workers under Members.
Collaborators enter through their private invitation or bookmarked workspace.
Each main keeps an independent conversation for the signed-in person.
A text task can go to up to three workers in order and back to the main for
review. The server intersects each grant with the main's current worker policy,
the host, the provider, the lifecycle state and the operator's approved model
mapping. A changed seat invalidates pending handoffs. An explicit retry resumes
from saved outputs with the original task and worker order. A stale or failed
attempt has no automatic replacement.

The shared agent identity supplies the name and delegation policy. Collaborator
instructions are separately reviewed for disclosure. The portal has no board
task permissions, persistent native session, source checkout, host tools or
access to the ordinary agent's files. A reply or delegated result stays in the
initiating person's seat. See `doc/connections/AI-CONNECTIONS.md` for setup.


Binding execution policy: /home/michael/services/docs/agents/liveness-first.md.

A project main is a ccpocket_bridge agent with adapterConfig.role=main and a
project UUID. It can implement work itself and dispatch shared workers using the
Owner-controlled runtimeConfig.pmDelegation v2 policy. The board may grant an
available same-company agent `canConfigureMainWorkers` to save it (HOM-1109;
see `docs/api/agents.md` for connection-retention and authorization limits). PROJECT.md contains the
managed Worker 選用 table and stable workerSelectionId values. Only the worker-policy
API changes that policy and its document together; agent file writes preserve the
managed block. Saved model, connection, permission, speed and host selections
remain authoritative. Main dispatch is company/project scoped and retains source
trust, human approval and review requirements.

After verifying a finished worker deliverable, the current project Main can
record completion on a blocked, idle task in that project. Use the evidence
comment and status update together as described in `docs/api/issues.md`.
Preserve required reviews, human decisions and Retry-only recovery. A worker
model retained on a review task does not establish why a review failed.

Default to direct execution, even across files and repositories. Use native
subagents for worthwhile parallel research, LRH for long observable jobs,
and the configured worker table only for independent parallel deliverables
or an explicit assignment. Verify each result once. Continue to the requested
goal, then stop unless exploration was requested. Simple edits need no TODO.

`PAPERCLIP_CHAT_COMPLETION_SETTLE_MS` defaults to zero. Ready completions can
still coalesce. Pending Owner messages take precedence in the same Chat.

## Concurrency

The main's own 同時執行數 appears on Harness / Runtime and edits
heartbeat.maxConcurrentRuns, including when Identity and run-policy sections
are hidden. It is independent of
pmDelegation.maxConcurrentWorkers, an optional integer from 1 through 100. An
omitted worker cap is unlimited. The cap counts distinct running tasks created by
that main, assigned to a worker, and carrying workerSelectionId. Queued tasks do
not consume capacity. Claims across Claude, Codex and Bridge workers serialize on
the main row in the existing claim transaction. At capacity, a run stays queued;
it does not fail, gain a blocker or change task status. Other mains can proceed.

Leaving running status publishes the existing company-scoped queue-dispatch
notification transactionally, so a queued run on another worker can start after
success, failure, cancellation or scheduled retry. The worker's own run limit and
bridgeWorkerHostCapacity remain independent limits. No timer or polling loop is
added.

## Main Chat slots

HOM-1710 stores a personal Chat model in the conversation issue. Turn preparation
pins the effective selection under the issue lock. Interaction continuations use
their source run in the same company, Chat, agent and generation. Steering follows
the live dispatch. Switching harnesses starts a fresh native session with bounded
history from the current generation. Returning to an earlier provider also starts
fresh. Settings writes leave messages, handoffs and Stop receipts intact.

When a person switches a Bridge main between Codex and Claude, their open Chat 1
inherits the new defaults unless its saved choice already matches the new host
and harness. The configuration transaction advances the Chat revision when
restoring inheritance, including for an already inherited Chat. This rejects
delayed picker saves. Changes within a harness preserve personal choices.
Other people, secondary tabs and pinned turns keep their settings.

Every Bridge main (`ccpocket_bridge`, `adapterConfig.role=main`, with or without
projectId) supports personal Chat 1, Chat 2, ... tabs. Their cap is the main's
`heartbeat.maxConcurrentRuns`, defaulting to `AGENT_DEFAULT_MAX_CONCURRENT_RUNS`.
Creation enforces the cap transactionally per company/agent/person. Reducing the
cap keeps existing Chats and prevents additional creation.

`/chats/:agentRef` stays Chat 1; `/chats/:agentRef/:slot` selects another positive
slot, including through refresh/bookmarks. GET never creates; + opens the smallest
free slot as a draft, saved only on the first send/upload. Tabs follow the agent
switcher in both shell modes, scroll horizontally, and show running/unread state.
Tab spinners follow work bound to the individual conversation. An active
conversation alone does not disable closing. The server still checks pending
runs and unfinished handoffs when closing a tab.
The sidebar and Recents aggregate all slots into one agent row and reopen the last viewed
still-open Chat, otherwise Chat 1. Onboarding and proactive messages use Chat 1.

When asked to send a message to another numbered tab, look up the open
Chat for that same person and main, verify the slot and post only the requested
content there. The receiving Chat sees the source number and can answer in
its own context. A return to the sender is visible without another automatic
turn. These messages carry agent authorship and cannot confer owner approval.
No history, model settings or Goals are copied between tabs.

Chat 1 cannot close. Closing another slot confirms that its history remains in
Tasks, then atomically clears conversation identity/state, derives ordinary task
scope with `deriveDefaultIssueScope` from creation provenance, and sets status done.
Conversation creation and POST adoption always write `scope=chat`; GET stays read-only.
Slot, assignee, comments and documents stay intact; `issue.conversation_closed`
records the action. Pending execution or unfinished tasks handed off by that Chat
refuse closure with 409. Freed slots can be reused by a new conversation.

## Removed project PM contract

Opening a project main's Chat binds the new conversation to its configured
project. POST also binds an existing unbound Chat and rejects a different
project with 409; GET remains read-only. This uses the main configuration,
without restoring the retired project_pm binding.

project_pm workspace bindings, PM homes/worker slots, pmInstructionLayout,
coordination-only provider policies, PM intake and independent PM decision
authority are removed. Old configuration is rejected explicitly. The retired
pm-workspaces, pm-intake and project-pm-decision-authority routes return 404.
PM-specific sidebar attribution and exclusions are removed; status comes from
an agent's own live work and pending requests.

The project-PM retirement required no database migration. The unused
company_user_sidebar_preferences.excluded_pm_status_agent_ids column and historical
watchdog rows remain stored; runtime code neither reads nor writes the sidebar
column. Historical periodic PM watchdogs are not scheduled or evaluated.

Host main autonomy settings and their migration belong to the adapter/host owner;
this repository does not modify those host files or deploy services.

## Task notification Chat

An authorized task interaction answer/accept/reject (including suggestions and item
verdicts), main Continue, or task comment from a current Chat run updates that
task's `chat_task_handoffs` audience in the action's transaction. The run, agent
and task must share a company; the source must be that agent's unhidden Chat at
its recorded session generation. Worker/task runs do not move the audience.
Creation still records the initial handoff without replacing an existing one.

Worker-card notifications prefer the current valid handoff, then the origin Chat,
then the latest available Chat. Delegated decisions use the interaction's task or
an approval's linked tasks (oldest link first), require the recipient and Owner to
match, and otherwise retain the oldest unhidden recipient/Owner Chat. Both paths
reject hidden or stale-generation handoffs. Pending completion deliveries join the
current handoff and retain completion's existing generation checks.

Live-task indicators and decision/task receipts move with the handoff; its original
`createdAt` stays unchanged, so taking over an old task does not make it newly
created. Direct subtasks retain their parent-based projection. Conversation idle
proof also follows pending deliveries to the new Chat. The global chat-channel
idle-history proof compares delivered comments and target runs with the current
handoff: moving a task after a delivered completion can invalidate that historical
proof (and postpone idle sleep), because the old reply remains in the old Chat.
This change does not rewrite those delivery receipts or their comments.

## Moved from `AGENTS.md` on 2026-12-28

Moved verbatim; these rules stay binding.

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
