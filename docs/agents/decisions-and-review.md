# decisions-and-review

When the running legacy assignee submits its own task for policy-controlled
agent review, revalidate the issue, execution locks, session and run in the
write transaction. The review, attached comment, activity and outgoing write
revocation commit together. Stop the executor after commit. A rollback leaves
the worker's prior authority unchanged. Independent Stop and newer session
authority still take precedence.

An explicit `status=cancelled` through an already-authorized task update abandons
the execution-review cycle, including a pending review whose task is blocked. The
active reviewer, project lead and board retain their existing route/company
permissions; unrelated agents cannot cancel a pending stage. Clear executionState
without creating an approval/changes-requested decision, reassigning to the original
worker or enqueuing work. Ordinary request-changes and approve paths are unchanged;
the terminal task lifecycle cancels runs, queued wakes and retries.

Moved from `AGENTS.md` on 2026-11-13; read this file before acting on the topic. `/home/michael/services/docs/agents/liveness-first.md` (Owner 2026-11-13) is binding and wins over any conflicting statement here. Main decision routing, review decisions, decision delegation, secret delegation, review recovery

Independent project PM decision authority is removed; its former routes return 404.
Worker requests retain project-main and company-delegation routing with human gates.
Review decisions require evidence-linked reasons and the current assigned review;
they grant no general approval authority. For execution-policy review stages, Runner
pins the assigned stage, policy/state hashes and status version before advertising
`resolve_review`. Its receipt records a pending decision without releasing the
reviewer's execution lock. Only successful run/workspace finalization may commit
that decision, audit/comment and the original task's next wake atomically. Recheck
the saved scope under row locks; preserve later human stages and independent
approval cards. Generic status PATCH and board-only stalled-review APIs remain
subject to their existing actor permissions. During an execution-policy review, generic HTTP mutations
are also denied; hiding create_task from the tool catalog alone is insufficient.
If shutdown failure released the review lock, only the finalizer may settle its
saved decision. Require the original failed assessment, unchanged
stage/version/assignment, a terminal original run (stop evidence is not required),
no successor run and no Owner task/agent pause. Recheck in the commit transaction;
never grant lock-free tool authority or rerun the provider to recover a saved decision.
Execution-review commits and released-lock finalization read the saved accepted
outcome through `nativeEffectiveTerminal`. A transient provider refusal after a
done report must not reject that accepted completion; preserve the raw terminal
for integrity verification and retain subsequent human approval stages.
An assigned execution-review decision advances its current stage through the
saved decision, not through the worker-completion check that starts a new review.
The committer first revalidates that decision under locks before applying it.
Completion-review interactions keep their existing route. Formal delegated approval
POSTs require a current assigned request revision, an evidence-linked decision note
and the independent Owner grant; generic API access never bypasses those checks.
Company decision delegation remains a separate
human-Owner-managed permission grant. Outside an independently authorized project,
new worker questions route through their task project's main; a main's own
questions and Agent Chat questions stay with the Owner. Omit `resolverPolicy`
for ordinary delegated questions.
Use the assigned request's current revision with the controlled resolve/escalate
tools. Preserve worker checkout and the original provider callback. Never replay
old pending cards or revive cancelled work when enabling delegation. Only the
granting human may change the grant or resolve a human-reserved request; Markdown
and an agent's risk label cannot widen it. Record agent decisions as agents with
grant version, run and reason. A missing delegate or expired provider request is
an explicit unresolved failure, not consent. Test the real pinned ACP/SDK under
approve-all as well as HTTP scope, dispatch/review and save/finalization behavior.

Worker-requested human audience (Owner 2026-11-23, HOM-545): a new interaction
whose only human restriction is the worker's explicit `human_only` request
(including `board_only`) goes to the existing task main recipient at level `pm`.
Keep `requestedResolverPolicy: human_only` and `resolverPolicyProvenance: explicit`
on the card; the effective audience is delegated to that main. The main may
answer directly or use the existing escalation path (`nextDelegatedDecision`)
to send an Owner-reserved or board-only matter to the Owner. This routes the
decision, without granting the main access to a board-only API.
Governed tool/secret actions (except the existing ordinary-tool delegation),
required quality reviews, human-only company caps/defaults and kind defaults,
and server-supplied decision reservations stay human-owned. A request without a
main keeps the existing company-delegate/Owner rules; an explicit human request
there stays with the Owner. Main/Agent Chat behavior is unchanged. Existing cards,
including idempotent creates, are never rerouted. Approval/runtime routing is
unchanged.

Delegated-request delivery (Owner 2026-11-19 「好，一次發布」): the server's
`decision-delegation` sweep may wake the recipient main's idle (waiting) Chat;
other system wakes still cannot. A dropped or failed delivery keeps
`deliveryError` visible and retries liveness-first: 30 s doubling to a 30-minute
cap, unlimited, each attempt with a new receipt key (`:retry-N`), activity on the
first and fifth consecutive failure. Only `delegation_changed` is deterministic.
Delivery clears the error fields; nothing is replayed beyond the one wake.

Legacy delegated decisions (HOM-995): both wake payload and contextSnapshot carry
`delegatedRequest.kind`, `requestId`, `revision`, `replyTemplates`, and
`sourceIssues` (`id`, `identifier`) when a source exists. Interaction sources are
their original task; approvals include their linked tasks and omit sourceIssues
when unlinked. The recipient's Chat remains the wake's issueId/taskId. Delivery
keys and notifiedRevision retain their existing deduplication semantics.
`selectPaperclipPromptSections` renders this metadata on fresh and resumed turns,
including ccpocket_bridge's main and worker prompt carriers.

Without native tools, use the current authenticated helper's `api` command:
`GET /api/agents/me/delegated-requests`, then
`GET /api/agents/me/delegated-requests/:kind/:requestId`. The latter returns the
current revision, original request, delegation, sources and POST replyTemplates.
Read these before deciding; the wake's revision is a delivery snapshot.
The agent must act as itself in its company with a running run and current
delegation/grant. These routes do not claim the source task or widen permission.
List also checks the run when its result is empty and validates returned grants.

Submit on the original interaction/approval route with `delegationRevision`:
questions (`/respond`) require `summaryMarkdown` as the reason, confirmation
`/accept` and `/reject` and item `/verdicts` require `reason`, and approval
`/approve` and `/reject` require `decisionNote`. Interaction reasons must be
non-empty and at most 4000 characters. `reason` is not an alias for
`summaryMarkdown`; a missing reason's 403 names the required field. Text answers
use `{questionId, optionIds:["paperclip_text_answer"], otherText}`; option answers
use the offered option IDs. Preserve any additional original-card requirements.
For escalation use
`POST /api/agents/me/delegated-requests/:kind/:requestId/escalate` with
`{revision, reason, humanReason?}`. It uses the same current-revision check,
transaction and activity audit as the native tool, and routes to the Owner.
Do not create a replacement card or change the worker assignment.

Main-agent secret delegation is task-scoped API access through existing bindings,
not an agent-wide shared-worker grant. Reauthorize the running standard JWT,
current project lead, own task, v2 worker policy, same-host eligibility and original
source binding; pin the version and preserve structured provenance. Never copy
values, modify worker env/config, auto-answer human-only questions or wake/replay
work. Revoke source changes and ownership/policy changes at read time; preserve
transactional grant/revoke audit. See doc/DEVELOPING.md and the agent API reference.


Native execution-review recovery and explicit Owner wakes bind the current locked
issue stage even without an old executionStage envelope. Require the same active
run/assignee, pending review stage and policy; never infer authority from a prior
run or caller payload, and never reopen blocked tasks during binding.

## Repository agent rules (HOM-777)

Moved verbatim from `AGENTS.md` on 2026-11-27. These rules remain binding;
read the matching topic before changing it. Repository policy precedence is unchanged.

### Question answer delivery and audience

Question answers with `continuationPolicy: none` are caller-delivered; save the answer
without a generic continuation outbox entry. `runtimeRequestId` retains Runner's native
response delivery. Preserve source runs and test both paths with owned PostgreSQL.
Worker-only explicit human audience requests go to the task main first; preserve
governance/quality/security reservations and use existing escalation. See docs/agents/decisions-and-review.md.

### Task cancellation and AI request expiry

Explicit task cancellation by an authorized reviewer, project lead or board actor
abandons execution review without a changes-requested decision or worker wake. AI
connection requests expire only on task closure, ownership change or proven changes
to that task's effective AI requirement. Preserve worker overrides and reviewer
isolation, including blocked reviews; time, failed source runs and other Chat
successes prove nothing. Task/card/attention reads share canonical expiry; cleanup
never grants access or resumes work. See doc/connections/AI-CONNECTIONS.md and
docs/agents/decisions-and-review.md.

## Moved from `AGENTS.md` on 2026-12-28

Moved verbatim; these rules stay binding.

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
