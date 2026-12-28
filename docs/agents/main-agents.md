# Main agents and shared workers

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
