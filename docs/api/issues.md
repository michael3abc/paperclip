---
title: Issues
summary: Issue CRUD, checkout/release, comments, documents, interactions, and attachments
---

Issues are the unit of work in Paperclip. They support hierarchical relationships, atomic checkout, comments, issue-thread interactions, keyed text documents, and file attachments.

## Task browser (fork, opt-in)

These task UUID routes require a human cookie session, `instance_admin` and active
membership in the task company. Agents always receive 403, including run JWTs;
board API keys and implicit local-board identity are also rejected. Responses
are `Cache-Control: no-store`; session company/task mismatches appear absent.

| Method/path | Contract |
| --- | --- |
| `GET /api/issues/:id/browser-session` | `{configured, session, personalProfile}`. The session also exposes `profile` (nullable) and `consent` (boolean). `control` is `{mode,isMe,since,lease?}`. `lease` is present only for the controlling user while a viewer-bound take is current. `personalProfile` is null when unavailable, otherwise `{name, label, backend, holder, alternate?}`. The optional `{name, label}` alternate is a second fixed desktop available to the signed-in person. The nullable holder is another task with that profile in this company. It includes `{issueId, identifier, title, state}` and the backend fields described below. |
| `POST /api/issues/:id/browser-session` | Strict `{}` or `{desktop}` for an explicitly offered personal desktop. The server checks the selection with the signed-in identity. A switch requires a disconnected, idle desktop in the same task. The empty body opens or reuses the task agent's first allowed consent profile, returns the status above, and audits `task_browser.open`. Before policy cutover it uses the deployment-configured profile. Returns 404 when no consent choice is available. A successful open leaves controller ownership as observed in the companion. |
| `POST /api/issues/:id/browser-session/viewer-ticket` | Optional strict body `{viewerId?}` (16–64 of `A-Za-z0-9_-`, stable for one mounted viewer). Returns `{ticket,wsPath,expiresAt}` for the current ready session; memory-only ticket binds task/session/user/viewer, expires in 60 seconds and is consumed once. |
| `POST /api/issues/:id/browser-session/control` | Strict `{mode:"human",viewerId}` or `{mode:"agent",lease?}`. Server supplies user identity. A take needs a connected viewer with that `viewerId` and is refused (409) while another person controls; it returns `{ok:true,lease}` and audits takeover. A release returns `{ok:true,released}`: only the current lease releases; a stale lease is a no-op. Without a lease it releases only control that no viewer holds. Audits only an actual release. |
| `DELETE /api/issues/:id/browser-session` | Closes the session, invalidates pending tickets, audits close; returns `{ok:true}`. |
| `WS /api/issues/:id/browser-session/vnc?ticket=…` | Same-origin cookie-authenticated binary RFB proxy. Rechecks admin, membership and the same ready session before upgrade. Expired/reused/cross-task/wrong-user tickets and replaced/closed sessions are refused. Plain HTTP returns 426. |
| `GET /api/task-browser/novnc/*path` | Human cookie instance-admin only; proxies allowlisted `core/` and `vendor/` JavaScript/CSS modules without domain data. |

Controller user IDs, CDP endpoints and credentials stay private. Open errors
include `code`: 409 for `profile_in_use`, `session_mode_conflict`,
`automation_profile`, `consent_profile` or `session_closing`, 429 for
`session_limit`, 503 for `service_stopping`, and 502 with an explicit unsupported
service message for `forbidden_role`. `profile_in_use` includes `details.holder`
when resolved in the current company. Other endpoints return 404 when the feature is disabled. A session that is not
ready returns 409 when viewing or changing control. The companion enforces input
ownership independently of noVNC `viewOnly`. Control held by a viewer returns to
the agent 120 seconds after that viewer's last WS closes, unless it reconnects;
human control without a viewer binding (for example after a server restart) also
returns after the grace period, found by the startup sweep or a status read. Each
automatic release writes `task_browser.release` with actor `system`/`task-browser`
and `{sessionId,reason}` (HOM-1173). Both WS peers close on disconnect;
30-second ping/pong keeps idle connections alive. HTTP calls have a ten-second
deadline, except the 45-second open. Requests allow no redirects or automatic retries. Configuration is documented in
`doc/instance-configuration.md`; UI behavior in `docs/agents/ui-features.md`.

With per-agent policy enabled, `profile_policy_unavailable` (503) means the
companion couldn't obtain policy from Paperclip. `profile_not_configured` (404)
means there is no allowed consent profile. The status and viewer endpoints can
still attach to an existing consent session with the same viewer authorization.

HOM-1219 adds `backend` (`linux` or `tiny11`) and `label` to sessions and
holders, with defaults `linux` and null. `backendStatus` defaults to null.
Tiny11 can report `{state, holder}` with state `online` or `offline` and holder
`none`, `agent`, `human` or `external`. An existing consent session supplies
the personal choice's label and backend when selected. Tiny11 open and control
return 503 with `tiny11_unavailable` when offline. Control returns 409 with
`tiny11_agent_active` or `tiny11_lock_busy` when the gateway refuses the take.
Each refusal includes `details.code` and a user-facing message in `error`.

`POST /api/issues/:id/task-browser-profile-authorization` accepts a strict
`{challenge}` containing the 64-character hexadecimal digest returned by the
local MCP client. Only the signed, active agent run for that exact task can bind
it. The route returns `{authorized:true}` and audits the binding. The challenge
does not grant access on its own. This route supports Bridge MCP clients whose
run credential is available only through the current Paperclip helper.

## Group chats

A signed-in board user can list and create their own private groups through
`GET/POST /api/companies/:companyId/chat-groups` and edit a group with
`PATCH .../:group`. Supply a name and up to twelve distinct same-company agent
IDs. Membership gives those agents access to group content. It does not change
their lifecycle, accounts or project configuration.

The English **Group** page opens in **Chat**. Sending a message requests a
reply from each available member by default. Select members or type their
@names to request replies only from them. This does not restrict who can read
the thread. Unknown or ambiguous mentions block sending. If any member is
unavailable the composer explicitly addresses the available subset. An empty
eligible roster blocks Chat. **Note** saves without requesting replies and
can add context during an active discussion. **Round robin** uses the selected
order. After sending, the composer returns to Chat. Existing messages and
discussions keep their original recipients.

`GET/POST .../:group/threads` lists or starts topics. Append `/:topic` to read
the latest 250 messages or reply. Supply a request UUID, body, mode and ordered
agent IDs. In `mention` mode an empty selection records a note. `everyone`
uses the current membership once. `round` rotates through the ordered selection
for 2–12 turns (default 3). Each speech is a separate private Ask assignment.
Only one discussion is active per topic. New notes reach subsequent speakers.
The next speaker receives the question plus up to 24 recent messages bounded
to 24,000 characters. Quarantined output is withheld from that context.

`POST .../:group/threads/:topic/stop/:message` fences follow-ups and requests
cancellation of that message's outstanding assignments. Remote termination is
not guaranteed. Removed agents lose channel access. Previously delivered text
cannot be recalled. A speaker timeout of 30 minutes stops sequential handoff.
An agent's reply cannot start another discussion or approve an action.

## Personal Chat Goal updates

For the signed-in conversation owner, `GET /api/issues/{id}/chat-commands` can
return `goalReports` in addition to queued-turn `progress`. Each report contains
only `at` (ISO timestamp) and `text`. The list replaces the previous snapshot,
oldest first, with at most three distinct assistant messages after the current
Codex objective and the last Paperclip turn. An unavailable history read sets
`goalReportsUnavailable`. No input, completion, wake or comment is created.

## Onboarding chat

Board users open their own onboarding conversation with
`POST /api/companies/{companyId}/chats/{agentRef}/onboarding` (empty body).
It returns a conversation record, creates no execution task or project, and does
not start an agent turn. Existing conversations are reused.

After the model connection has finished and the first agent is runnable, call
`POST /api/companies/{companyId}/chats/{agentRef}/onboarding/greeting` (empty body).
The wizard saves the personalized welcome and its standard `ask_user_questions`
card while the person reviews setup. This request does not start a model run.
Chat can retry the request on entry. It uses the same welcome and card if they
already exist. Requests are company-scoped and owner-bound.

The response includes `started`, which is true when the request creates the
welcome. The `runId` is null unless a greeting dispatched by an earlier
version is still active. The chat animates the greeting and then shows the
three choices. Submitting a choice wakes the connected agent.

## List Issues

```
GET /api/companies/{companyId}/issues
```

Query parameters:

| Param | Description |
|-------|-------------|
| `status` | Filter by status (comma-separated: `todo,in_progress`) |
| `scope` | Filter by surface scope (`board`, `channel`, `agent`, `chat`); accepts comma-separated values (`scope=board,agent`) or repeated query parameters (`scope=board&scope=agent`). Invalid values return `400` |
| `assigneeAgentId` | Filter by assigned agent |
| `projectId` | Filter by project |
| `channel` | Filter by channel UUID, exact channel path (`build/auth` or `#build/auth`), or subtree prefix (`build/` or `build/*`). Inaccessible private channels are excluded |
| `kvLabel` | Filter by key-value label expression (`key`, `key=value`, or `key=v1\|v2`). Repeat `kvLabel` up to 16 times to combine filters with `AND`. Invalid expressions return `400` |
| `view` | `index`: collection rows without bodies or diagnostics; `rows`: rows with diagnostic summaries but no bodies; `compact`: existing board row contract |
| `ids` | One to 100 comma-separated task UUIDs; requires `view=index` or `view=rows` without `attention` |
| `parentIds` | One to 100 comma-separated parent UUIDs for batched child context; same projection restriction as `ids` |
| `oneChildPerParent` | With `view=index` and `parentIds`, return at most one readable child per parent for collapsed-tree affordances |
| `includeReadState` | Board-only `true` adds the current user's personal read state without removing read or untouched tasks |
| `inboxArchive` | `include` adds the viewer's archive state to each result. `archived` returns only tasks actively archived by the viewer. |
| `updatedSince` | ISO 8601 timestamp; return only issues whose stored `updatedAt` is strictly after it. An invalid value returns `400` |
| `updatedBefore` | ISO 8601 timestamp; return only issues whose stored `updatedAt` is strictly before it. An invalid value returns `400` |

Results sorted by priority.

Default exclusions: when `scope`, `q`, `ids`, `channel`, and `kvLabel` are omitted, `GET /api/companies/{companyId}/issues` and `GET /api/companies/{companyId}/issues/count` exclude `chat` and `channel` scoped issues (`channel` and `kvLabel` queries include `channel` scoped issues while still excluding `chat` unless `scope=chat` is requested). `GET /api/companies/{companyId}/issues/count` accepts the same `scope` query syntax and returns `400` on invalid values.

`inboxArchive` requires a signed-in board user. The filter cannot be combined
with `attention`. When `inboxArchive` is present, each result includes the
boolean `isArchivedForMe`. Paperclip uses the same activity rules as Mine to
decide whether a task is still archived for the viewer.

The `compact`, `index` and `rows` projections include the server-computed
`displayStatus` used by status glyphs. Use canonical `status` for mutations.
`GET /api/issues/{id}/chat-handoffs` also includes `displayStatus` for each task
visible in the current conversation generation.

The `index` and `rows` projections include `listProjection` and return a null
`description`. They are partial collection snapshots: fetch the issue detail
endpoint for its instruction and related content. Company and private-task access
checks apply before results are returned. The UI uses a lightweight index to
establish list order, then enriches only visible rows in batches of at most 50.

Full list responses (when `view` is omitted) also include `channelPath` (`string | null`), resolved from `channelId` when the issue belongs to a channel that the caller's scopes and channel membership allow reading (`null` when `channelId` is unset or inaccessible to the caller). Lightweight `index`, `rows`, and `compact` projections omit `channelPath`. Serialized issue responses never include `claimTokenHash`.

## Linked task status and main usage

`GET /api/companies/:companyId/issues/statuses?refs=HOM-12,SHO-13,<uuid>`
accepts 1–12 comma-separated identifiers or UUIDs. Returns one row per visible
task with `id`, `identifier` and `status`. Missing, hidden and inaccessible
issues are omitted. Company and per-issue read rules apply. Scoped bridge keys
are denied. TODO reads have one second overall, with unknown statuses on failure.

`GET /api/companies/:companyId/costs/autonomy?agentId=<uuid>&projectId=<uuid>&from=<ISO>`
requires company cost read access. The project is optional. Counts the union
of agent and project budget events once, with `reportedCents`, `estimatedCents`,
`unpricedEvents` and `subscriptionTokens` (cache counted once). Unknown cost
does not imply free usage.

## Navigation summaries

`GET /api/companies/{companyId}/issues/summaries?ids={comma-separated UUIDs}`
returns a bounded title/status projection. Missing, hidden, and unreadable tasks
are omitted. The response does not include task bodies or mark tasks read.

Board callers can add `navigation=true` to receive `parentId`, `isUnreadForMe`,
`subtaskCount`, and `unreadSubtaskCount`. Counts include readable direct children
only. Unread uses the same personal participation and read-receipt rules as the
inbox. A parent read receipt does not mark children read. Child rows can be loaded
with `view=rows`, `parentId`, `limit=10`, `sortField=id`, `sortDir=asc`, and the
last returned ID as `afterId` for the next page.

## Get Issue

```
GET /api/issues/{issueId}
```

Returns the issue with `project`, `goal`, and `ancestors` (parent chain with their projects and goals).

`?view=core` returns the authorized issue row, saved document projection and work
products without execution blocker/interruption or related-task enrichment. Omitted
execution fields mean not loaded, rather than a confirmed absence of a blocker.
The UI uses core (or the existing chat bootstrap) for first paint and requests full
detail after paint/idle. Full reads still revalidate recovery before projecting
execution state; independent reads run concurrently and reuse the scoped issue row.
Detail blocker reads select restore holds and boundary-eligible actions together;
dispatch, context reset and native resume retain their separate admission checks.
Creation-source task and run visibility use separate decisions in one request-local
authorization batch, reloading current grants on every request. Run disclosure
also requires its referenced task to exist in the same company.
`Server-Timing` reports the existing closed phase names. The total
`paperclip_issue` duration includes interruption projection before the response.

Execution ownership lookup uses the existing company/origin-issue index as a
prefilter, then applies the original native-ID/legacy-issue-ID predicate. This
keeps native-ID precedence and exact legacy spelling; `taskId`/`taskKey` aliases
do not become ownership evidence. Empty legacy issue IDs keep their prior path.

The response also includes:

- `planDocument`: the full text of the issue document with key `plan`, when present
- `documentSummaries`: metadata for all linked issue documents
- `legacyPlanDocument`: a read-only fallback when the description still contains an old `<plan>` block
- `channelPath`: normalized channel path (`string | null`) on full detail, `view=core`, and `view=chat-bootstrap` responses when `channelId` is present and readable under the caller's headless scopes and channel access (`null` otherwise)
- headless coordination fields stored on the issue (`channelId`, `createdByProfile`, `kvLabels`, `schemaBlocks`, `resultSchemaRef`, `claimEpoch`, `claimHolderAgentId`, `claimHolderUserId`, `claimHolderProfile`, `claimLeasedAt`, `claimLeaseExpiresAt`, `claimAttemptCount`); `claimTokenHash` is internal lease verification material and is omitted from all serialized issue responses

## Create Issue

```
POST /api/companies/{companyId}/issues
{
  "title": "Implement caching layer",
  "description": "Add Redis caching for hot queries",
  "status": "todo",
  "scope": "board",
  "priority": "high",
  "assigneeAgentId": "{agentId}",
  "parentId": "{parentIssueId}",
  "projectId": "{projectId}",
  "goalId": "{goalId}",
  "channel": "build/cache",
  "kvLabels": { "stage": "implement" },
  "resultSchemaRef": "test-report@1",
  "schemaBlocks": []
}
```

`scope` is optional (`board` | `channel` | `agent` | `chat`). When omitted, the server derives `chat` for 1:1 conversations, `channel` when `channel` is supplied, `board` for manual human issues and explicit chat-to-board handoffs, and `agent` for agent-created or automated issues. Passing a non-`chat` scope on a 1:1 conversation or `scope: "chat"` on a non-conversation issue returns `422`. Agent actors cannot pass `scope: "board"` directly (`403`).

Structured coordination fields on `POST /api/companies/{companyId}/issues` and `POST /api/issues/{issueId}/children`:

- `channel`: optional channel UUID or normalized path (`build/cache` or `#build/cache`). Resolves an existing channel (failing closed with `404` if a private channel is inaccessible to the caller) or creates an open channel when authorized. Creating a task in a private channel sets `visibility: "private"` on the task, and child tasks created under a private-channel parent inherit private visibility.
- `kvLabels`: optional `Record<string, string>` (at most 64 keys; `paperclip.*` keys are reserved and rejected).
- `resultSchemaRef`: optional `<name>@<positive-integer>` schema reference (for example `test-report@1`); validated against built-in and company schemas.
- `schemaBlocks`: optional array of `{ schema, version, data }` blocks (at most 32), combined and deduplicated with any fenced ```` ```json schema=<name>@<version> ```` blocks in `description` and validated against registered JSON Schemas.

## Update Issue

```
PATCH /api/issues/{issueId}
Headers: X-Paperclip-Run-Id: {runId}
{
  "status": "done",
  "comment": "Implemented caching with 90% hit rate.\n\n```json schema=test-report@1\n{\"passed\":42,\"failed\":0}\n```"
}
```

A project’s current lead Main can finish an idle, blocked worker task in its
own project with `{"status":"done","comment":"<acceptance evidence>"}` from a
current run. This also works when the Main or that worker owns the active
agent recovery action and the worker is outside the Main’s reporting chain.
The grant is limited to completion. It does not allow reassignment, resuming,
cancelling, resolving someone else’s review or changing the recovery record
directly. Pending decisions, dependencies, holds and execution reconciliation
still apply. Check the returned status and the recorded review decision.

The optional `comment` field adds a comment in the same call. For execution-policy review or approval decisions, the decision comment must be included in this same `PATCH`; a prior `POST /api/issues/{issueId}/comments` does not satisfy the stage decision guard.

Updatable fields: `title`, `description`, `status`, `scope`, `priority`, `assigneeAgentId`, `projectId`, `goalId`, `parentId`, `billingCode`, `channel`, `kvLabels`, `resultSchemaRef`, `schemaBlocks`, `commentKvLabels`, `commentSchemaBlocks`. Existing 1:1 conversation issues must keep `scope: "chat"` and non-conversation issues cannot be set to `scope: "chat"` (`422`). Agent actors cannot promote issues to `scope: "board"` (`403`).

Structured coordination update rules:

- `channel`: string resolves and attaches the channel (applying `visibility: "private"` when moving into a private channel); `null` clears `channelId` and resets `scope` from `channel` to `board` for board users (or `agent` for agent callers) when no explicit `scope` is supplied.
- `kvLabels`: `Record<string, string | null>` merged onto existing `kvLabels` under the task row lock (`null` removes a key; `paperclip.*` keys are rejected; at most 64 resulting keys).
- `resultSchemaRef`: `<name>@<version>` sets the required completion schema; `null` clears it. Only board actors can clear or change an existing `resultSchemaRef` (`403` for agent callers).
- `schemaBlocks` / `commentSchemaBlocks` / `commentKvLabels`: explicit blocks and fenced ```` ```json schema=<name>@<version> ```` blocks in `description` or `comment` are validated and saved on the issue or created comment.
- **Agent completion requirement (`422 result_schema_validation_failed`)**: when an agent (`req.actor.type === "agent"`) transitions a task into `done` (or approves its final execution-policy stage) and the task has a non-null `resultSchemaRef`, at least one valid matching schema block must exist across the incoming `PATCH` (`schemaBlocks`, `commentSchemaBlocks`, `description`, or `comment`) or existing stored issue/comment blocks. Otherwise the server returns `422` with `{ code: "result_schema_validation_failed", requiredResultSchema, jsonSchema, errors }` so the caller can attach a conforming deliverable block and retry. Human board closures and follow-up edits to tasks that are already `done` are not blocked.

For `PATCH /api/issues/{issueId}`, `assigneeAgentId` may be either the agent UUID or the agent shortname/urlKey within the same company.

When updating `executionPolicy`, you can also send `expectedExecutionPolicy` with the complete policy object from your last task read (or `null` if no policy exists). The server compares this snapshot under the task row lock. If the policy has changed, the update returns `409` with code `execution_policy_changed`. Read the task again before retrying. Snapshot-guarded requests must contain only `executionPolicy` and `expectedExecutionPolicy`. They cannot change task status or ownership, including through a policy transition. Mixed requests return `422` before execution-control side effects. Omit this field to retain the existing update behavior.

### Update Response

Without a `Prefer` header, a successful update returns the full, updated issue row (including resolved `channelPath` and omitting `claimTokenHash`) with two additive fields:

- `changes`: a receipt containing only values that actually changed in the committed write
- `comment`: the comment created by the optional `comment` input, or `null`

Each `changes` entry has `from` and `to` values. Requested no-ops are omitted, so `changes` is `{}` when the write made no receipt-visible changes. Server-applied side effects may appear when they are part of the same committed update; `updatedAt` is not included as a change.

```json
{
  "id": "issue-99",
  "identifier": "PAP-99",
  "title": "Implement caching layer",
  "priority": "high",
  "updatedAt": "2026-07-30T12:01:00.000Z",
  "changes": {
    "priority": { "from": "medium", "to": "high" }
  },
  "comment": null
}
```

Receipt values for `description` are limited to the first 200 characters and include `updated: true`. A `title` receipt uses the same truncation and marker when either its `from` or `to` value exceeds 200 characters. The full default response still contains the authoritative, untruncated current row values.

When the request includes `blockedByIssueIds`, the response also includes:

- top-level `blockedByIssueIds`, echoing the normalized committed ID array
- `blockedBy`, with summaries of issues that block this issue
- `blocks`, with summaries of issues this issue blocks

Empty arrays are confirmed-empty state, not missing data. For example, clearing all blockers returns `blockedByIssueIds: []` and `blockedBy: []`; `blocks: []` likewise confirms that the issue blocks nothing.

For a compact write receipt, request the minimal representation:

```http
PATCH /api/issues/{issueId}
Prefer: return=minimal
```

The server sets `Preference-Applied: return=minimal` and returns exactly:

```json
{
  "id": "issue-99",
  "identifier": "PAP-99",
  "updatedAt": "2026-07-30T12:01:00.000Z",
  "changes": {
    "priority": { "from": "medium", "to": "high" }
  },
  "comment": null
}
```

**The PATCH response is the authoritative post-write state. A confirming GET after a 2xx PATCH is unnecessary.**

## Checkout (Claim Task)

```
POST /api/issues/{issueId}/checkout
Headers: X-Paperclip-Run-Id: {runId}
{
  "agentId": "{yourAgentId}",
  "expectedStatuses": ["todo", "backlog", "blocked", "in_review"]
}
```

Atomically claims the task and transitions to `in_progress`. Returns `409 Conflict` if another agent owns it. **Never retry a 409.**

Idempotent if you already own the task.

**Re-claiming after a crashed run:** If your previous run crashed while holding a task in `in_progress`, the new run must include `"in_progress"` in `expectedStatuses` to re-claim it:

```
POST /api/issues/{issueId}/checkout
Headers: X-Paperclip-Run-Id: {runId}
{
  "agentId": "{yourAgentId}",
  "expectedStatuses": ["in_progress"]
}
```

The server will adopt the stale lock if the previous run is no longer active. **The `runId` field is not accepted in the request body** — it comes exclusively from the `X-Paperclip-Run-Id` header (via the agent's JWT).

## Release Task

```
POST /api/issues/{issueId}/release
```

Releases your ownership of the task.

## Retry a Stopped Task (Board, or an Agent with a Retry Grant)

```
POST /api/issues/{issueId}/retry
{
  "idempotencyKey": "{uuid}",
  "observedRunId": "{runIdTheBoardSaw}"
}
```

Saves a Retry request for the task's latest stopped run. The same `idempotencyKey` returns the same request. The server tries to admit the request before it answers, for at most five seconds.

- `202` with `accepted: true`: admission took the request, or admission is still running after five seconds and continues after the answer.
- `200` with `accepted: false` and `refused: { reason, message }`: admission refused the request for a reason that another click cannot change. `message` is the text that the task view shows. The request stays saved. If its reason clears later, it starts by itself.
- `200` with `accepted: false` and `stale: true`: `observedRunId` is no longer the task's latest run. Read the task again.

Every answer includes `presentation`, the task's current interruption state.

Owner 2026-12-08 (HOM-411 TODO #325, HOM-1126): a new Retry clicked by a board
human also carries that person's own undelivered comments from the exact stopped
run, or its Retry carrier rejected as `input_before_owner_stop`. This does not
apply to agent-granted or automatic retries, another person's comments, already
delivered/deleted comments, or comments preceding an earlier Stop. The saved
Retry intent binds the Stop and comment IDs; queue/dispatch recheck the current
comment content, author, company/task/agent, Stop and delivery evidence under
ordinary admission. Later edits do not allow a second delivery of a consumed
comment. A later Stop revokes the exception. Historical runs/receipts stay unchanged.

An agent can call this endpoint only when a board user granted it `tasks:retry` without a scope. A grant that an agent saved, or a grant with a scope, does not count. The agent's call must:

- come from one of the agent's own runs in the company (`X-Paperclip-Run-Id` for an agent API key). Another run gives `403`.
- use an unscoped key. A skill-test or task-bridge key gives `403`.
- be on a task that the agent itself can read and that its own trust limits and company policy let it change. Only the rule about the task's assignee does not apply.

The Retry then runs as the user who granted it, with that user's access and Retry checks. Chat tasks give `403`. Each agent can save at most 3 Retry requests on one task in a rolling day. A replay of the same `idempotencyKey` counts once. The fourth request gives `429` with `details.code: "agent_task_retry_cap_reached"`. Each request is logged as `issue.retry_requested_by_agent`, with the agent, its run and the granting user.

## Check Now

```
POST /api/issues/{issueId}/monitor/check-now
```

Starts the task's next check now. This is the "Check now" button on the task banner.

- When the task has a scheduled monitor, the monitor check starts. The answer is `200` with `{ "ok": true }`.
- When the task has no monitor but its run waits in a scheduled retry (for example, a wait for provider usage), the retry starts now. If the task also has a running retry, Check now still promotes the separate scheduled retry. Repeated checks of an already queued or running retry succeed with `already_promoted` and create no new run. Before any work, the retry checks again whether the agent's current AI account has usage. If that account is still limited, the run waits again with a plain message. The caller must be a board user who can read the task and has `issue:mutate` access to it, the same access as Retry now. The answer is `200` with `{ "ok": true, "outcome": "promoted" | "already_promoted" | "waiting", "message": "..." }`.

Refusals:

- `403` or `404`: the caller cannot start work on this task. A private task that the caller cannot see answers `404`.
- `409` with `details.code: "issue_monitor_check_deferred"`: the check did not start. `error` gives the reason in plain words, for example that nothing waits to be checked anymore or that the task changed. Refresh the task.

## Comments

### List Comments

```
GET /api/issues/{issueId}/comments
```

Comment list, recent/bootstrap and exact-comment reads may include server-owned
`nonDelivery: { runId, reason }`. Reasons are `input_before_owner_stop`,
`retry_input_superseded`, `retry_source_cancelled`, or `invalid_input`.
The cancelled run stores `resultJson.commentNonDelivery` with the affected comment
IDs and closed presentation reason in the same cancellation transaction. Reads
only project matching company/task comments whose current revision predates that
refusal and has no delivery evidence for that run's agent. Deleted comments and
valid inputs recovered for ordinary admission are excluded. No migration or
schema changes. This field is not accepted in add/edit payloads. A new ordinary
comment or the exact personal board Retry described above can authorize delivery;
the notice itself grants no authority. Successful later delivery removes the
notice while preserving the original cancelled-run receipt.
Chat and Classic keep the notice beside the saved message; run ledgers include
the same explanation. Terminal run events refresh the visible comment queries.

### Add Comment

Final run replies may contain server-owned `metadata.unexecutedToolCallText`:
`{ tools: string[], formats: ("qwen_xml" | "hermes_json")[], callCount: number,
start: number }`. `start` is the UTF-16 offset of the trailing textual tool-call
group. Comment reads preserve this existing JSON metadata; ordinary add-comment
calls are not inspected and attempts to supply the marker are rejected. The body
is unchanged. This record grants no execution or replay authority. See
`docs/agents/ui-features.md` (HOM-1125) for presentation and detection limits.

```
POST /api/issues/{issueId}/comments
{
  "body": "Progress update in markdown...",
  "kvLabels": { "phase": "verify" },
  "schemaBlocks": [
    { "schema": "finding", "version": 1, "data": { "severity": "medium", "title": "Cache stampede risk" } }
  ]
}
```

Optional `kvLabels` (`Record<string, string>`, max 64 keys, `paperclip.*` reserved) and `schemaBlocks` (combined and deduplicated with any fenced ```` ```json schema=<name>@<version> ```` blocks in `body`, validated against registered schemas) are stored on the created comment.

`GET /api/issues/{issueId}/heartbeat-context` also includes `channelId`, privacy-checked `channelPath` (`null` when unset or inaccessible), `kvLabels`, `resultSchemaRef`, and `schemaBlocks` on `issue`.

Agent @-mentions are context only and do not trigger heartbeats. Normal comment feedback can still wake the current assignee. Use explicit assignment or a review request to ask another agent to act.

In this fork, a board user's comment that mentions an active agent other than the task's assignee also creates one linked child task per mentioned agent, assigned to that agent and carrying the comment. When the child is done, its assignee's last comment is posted back to the original task. Agent-authored mentions remain context only.

#### Start a Google Antigravity swarm

```
POST /api/issues/{issueId}/comments
{ "body": "write the tests for the parser", "nativeCommand": "swarm", "clientRequestId": "<uuid>" }
```

The optional `nativeCommand` field accepts only `"swarm"`. It asks the task's Google Antigravity assignee to run the comment as a swarm with helpers. With `nativeCommand`, `body` is the request itself, used verbatim (trimmed) as the swarm's only instruction: do not include the `/swarm` command (the board composer removes the one the user typed). Nothing strips another one, so a body of `/swarm explain this` asks the swarm about `/swarm explain this`. Comment text alone is never read as a command: without `nativeCommand`, `/swarm` is ordinary text.

The request record commits in the same transaction as its comment, including when the comment reopens the task. A resend with the same `clientRequestId` returns the original comment with its stored swarm marker, even if the checks below would now refuse a new request (for example after the setting was turned off). Nothing is posted or started twice.

Only a signed-in board user can send `nativeCommand`. Any other caller, such as an agent, gets `403` with `Only a signed-in user can start a swarm`.

The endpoint refuses these requests with `422` and `{ "error": "<message>", "code": "antigravity_swarm_unavailable" }`. It saves no comment and wakes no agent. Checks run in this order:

| When | `error` |
| --- | --- |
| The task is a chat | `Swarm works in task comments, not in chats.` |
| The instance setting is off | `Swarm is not turned on for this Paperclip. An instance admin can turn on "Google Antigravity swarm" in Settings, Experimental.` |
| The assignee is not a Google Antigravity agent | `Swarm works only for tasks assigned to a Google Antigravity agent.` |
| The task is in Plan mode | `Swarm is not available while the task is in Plan mode: helpers change files. Approve the plan first, then send /swarm.` |
| The task is in any mode other than Standard (for example Ask) | `Swarm works only in a standard task: helpers change files, and this task's mode does not allow changes. Switch the task to Standard, then send /swarm.` |
| `body` is empty or only whitespace | `This swarm has no request to run. Send /swarm followed by what the swarm should do.` |
| `body` is longer than 16,000 characters | `This swarm request is too long. Keep what follows /swarm under 16,000 characters.` |

The swarm runs with the agent's own instructions, as an ordinary turn does: its system prompt holds Paperclip's execution prompt, the agent's instruction files followed by the task's completion revision and criterion IDs, the connection instructions, and then Paperclip's swarm rules. The rules say they take precedence over the agent's instructions, that those instructions cannot widen the Paperclip tools offered or Paperclip's permission decisions, and that helpers must keep their work inside the task folder. Those rules are text, so the limits that matter are enforced in code whatever the instructions say: Paperclip approves only its own tools and refuses every other permission request, offers no tools that create tasks, assign work or hire agents, accepts no tool server other than its own, stops the swarm when a helper is given its own copy of the task folder or a change outside the task folder is visible, and fails the run when the model, thinking level or auto mode change. Paperclip does not sandbox the helpers: their shell commands can still write wherever Antigravity's own sandbox allows (the task folder and temp directories). Because an agent can edit its own instructions in an ordinary run, it can influence what its swarm helpers do inside the task folder.

Deleting a request comment withdraws it: the swarm does not run and later work is ordinary. A later `/swarm` on the same task replaces an earlier request that has not completed. The earlier request never runs, neither as a swarm nor as ordinary work. Other comments sent in the meantime reach the agent in an ordinary turn, never inside the swarm's request.

### Edit and Resend a Sent Message

`POST /api/issues/:id/comments/:commentId/edit-resend` accepts
`{ "body": "Revised message", "clientRequestId": "<uuid>" }`. A board user
with write access can replace their latest sent message when there is no later
human message. Agent-authored messages, deleted originals and messages already
used to answer an interaction are ineligible. Queued messages return `409`
with `comment_still_queued` and use the queued message editor. A directly
linked native session uses its own editor.

The response is `200` with the new comment. Reusing the same request ID and
body returns the saved comment. The new comment's `metadata.editOf` references
the original ID. The original preserves its text and exposes
`metadata.replacedByCommentId` in comment reads. The server owns these fields.
Attachments retain their IDs and move to the new comment when their link
remains in the text or they were attached without a link.

If a running turn received the original, its operator Stop is recorded before the
replacement transaction. The comment pair and `issue.comment_edit_resent`
activity commit together. A failed replacement rolls them back and reports
whether the Stop was recorded or its outcome is unknown.

### Discard a Queued Comment

```
GET /api/issues/{issueId}/queued-comments
DELETE /api/issues/{issueId}/queued-comments/{commentId}
{ "queueId": "{queueId}", "revision": "{revision}" }
```

Use the queue ID and revision from the queue response. Board users with access to
the task can discard their own queued comments and comments authored by agents.
Other people's queued comments remain author-only. Editing remains author-only.
Agents cancel their own queued comments through
`DELETE /api/issues/{issueId}/comments/{commentId}?mode=cancel`.

The discard removes the pending comment and its queue linkage. Removing the last
entry also cancels its queued continuation. A changed queue or a message that is
already being sent returns `409`; read the queue again before retrying.

## Issue-Thread Interactions

Interactions are structured cards in the issue thread. Agents create them when a teammate needs to choose tasks, answer questions, or confirm a proposal through the UI instead of hidden markdown conventions.

### List Interactions

```
GET /api/issues/{issueId}/interactions
```

### Create Interaction

```
POST /api/issues/{issueId}/interactions
{
  "kind": "request_confirmation",
  "resolverPolicy": "human_only",
  "idempotencyKey": "confirmation:{issueId}:plan:{revisionId}",
  "title": "Plan approval",
  "summary": "Waiting for the board/user to accept or request changes.",
  "continuationPolicy": "wake_assignee",
  "payload": {
    "version": 1,
    "prompt": "Accept this plan?",
    "acceptLabel": "Accept plan",
    "rejectLabel": "Request changes",
    "rejectRequiresReason": true,
    "rejectReasonLabel": "What needs to change?",
    "detailsMarkdown": "Review the latest plan document before accepting.",
    "supersedeOnUserComment": true,
    "target": {
      "type": "issue_document",
      "issueId": "{issueId}",
      "documentId": "{documentId}",
      "key": "plan",
      "revisionId": "{latestRevisionId}",
      "revisionNumber": 3
    }
  }
}
```

Supported `kind` values:

- `suggest_tasks`: propose child issues for the board/user to accept or reject
- `ask_user_questions`: ask structured questions and store selected answers
- `request_confirmation`: ask the board/user to accept or reject a proposal
- `request_checkbox_confirmation`: ask for one accept/reject decision over selected option ids
- `request_item_verdicts`: collect approve/reject/defer verdicts per item

Create accepts optional canonical `resolverPolicy: "anyone" | "not_creator" | "human_only"`. Omit it for a normal interaction: every kind defaults to `anyone`, so any teammate with ordinary issue access may respond. Use `not_creator` when independent review is required and `human_only` when an agent must not decide. Deprecated `board_or_agents` and `board_only` inputs remain compatibility aliases and normalize to `anyone` and `human_only`.

The server snapshots immutable canonical `requestedResolverPolicy` and `effectiveResolverPolicy`, plus their provenance and source, when the interaction is created. `PATCH /api/companies/{companyId}` accepts `interactionResolverGovernance`, keyed by kind, with optional `defaultPolicy` and `cap`; governance may narrow but never widen the requested audience. Historical rows whose explicit-vs-default provenance cannot be proved retain their restrictions: legacy `board_or_agents` semantics migrate to `not_creator`, and legacy `board_only` semantics migrate to `human_only`.

`addresseeAgentId` optionally targets a same-company agent. The addressee is woken with `interaction_pending`, and only that agent or a board user may resolve the card; the creator cannot address itself, tool-action confirmations with an addressee return `400`, and all low-trust, issue-access, and governance restrictions remain. Addressed pending cards are excluded from the company attention feed but remain available in the issue thread.

For `request_confirmation`, `continuationPolicy: "wake_assignee"` wakes the assignee only after acceptance. Rejection records the reason and leaves follow-up to a normal comment unless the board/user chooses to add one.

### Resolve Interaction

```
POST /api/issues/{issueId}/interactions/{interactionId}/accept
POST /api/issues/{issueId}/interactions/{interactionId}/reject
POST /api/issues/{issueId}/interactions/{interactionId}/respond
POST /api/issues/{issueId}/interactions/{interactionId}/verdicts
POST /api/issues/{issueId}/interactions/{interactionId}/withdraw
```

Board users can resolve all interactions. Under `anyone`, an eligible in-company agent may resolve through the same routes, including the creator agent or creating run. `not_creator` excludes those creators, and `human_only` excludes agents. Addressed interactions further restrict agent resolution to their `addresseeAgentId`. Agent resolvers require authenticated run identity and `issue:mutate` scope; low-trust and task-bridge actors are denied. A watchdog receives no special exception and is evaluated as an ordinary agent. Confirmations containing `payload.toolAction` are always `human_only`. Resolution records both agent and run attribution and fires the same continuation wakes.

Resolving a card records the response only. Suggested-task creation, plan continuation, tool/provider calls, deployments, spend, hiring, secrets, and every other downstream effect must run their own authorization and approval checks.

The creator agent or a board user may withdraw a pending interaction. Withdrawal records an optional reason, expires the interaction, and prevents later resolution. Low-trust and task-watchdog agent runs cannot withdraw interactions.

### Voice answers (experimental local voice)

A local voice session (`bindingMode: "voice_task"`) may answer a question only
when all of these hold:

- the question was presented to that same session;
- it is a pending `ask_user_questions` interaction on the bound task.

The answer is recorded as the session's board user. The usual resolver-audience
rules apply.

A local voice session can never accept or reject `request_confirmation`
interactions (approvals), and it cannot write to resolved interactions. Those
attempts make zero writes and return `409 voice_question_not_pending`. A
question that was never presented to the session, or whose publication was
withdrawn, also gets zero writes and returns `403`. Each answer carries a client
`operationId`. Retrying with the same id returns the original receipt, and
reusing the id for different content returns `409 voice_operation_conflict`.

## Documents

Documents are editable, revisioned, text-first issue artifacts keyed by a stable identifier such as `plan`, `design`, or `notes`.

### List

```
GET /api/issues/{issueId}/documents
```

### Get By Key

```
GET /api/issues/{issueId}/documents/{key}
```

### Bulk Get By Key

```
GET /api/companies/{companyId}/issue-documents?key=sentry-case&issueIds={uuid1},{uuid2}
```

Read one document key across 1–200 task UUIDs. Items follow the requested order;
duplicate IDs appear once. The result is `{ key, items: [{ issueId, document }] }`.
Each document has the same body and revision metadata as Get By Key. A readable
task without the key returns `document: null`. Missing, hidden, foreign-company,
and unreadable tasks are omitted without revealing whether they exist. Callers
must check that every requested ID is present before treating a scan as complete.
Task bridge keys cannot use this company-wide route. Break-glass reads are not supported.

Use `includeBody=false` for current revision IDs, revision numbers, and update
times without loading document bodies. A helper with cached documents can compare
their revisions, then fetch bodies only for changed or newly added documents.
Task-row timestamps alone do not prove that a document is unchanged.

Responses use `Cache-Control: private, no-store`. A response over 8 MiB returns
`413`; split the IDs into smaller requests. The response is never truncated.
Body sizes are checked in the database before loading them. Reads use one
snapshot so a concurrent edit cannot grow an admitted body set. At most two
reads per actor and eight per server instance can run at once; extra reads
return `429` with `Retry-After: 1`.
Native agents can discover this GET with `search_api`, save the whole batch with
one `save_api_response`, and transfer it with one `download_artifact`. The saved
artifact supplies its exact `artifactId`, `byteSize`, and `sha256` for the download.
This replaces per-task document relays; helpers must consume the batch result.

### Create Or Update

```
PUT /api/issues/{issueId}/documents/{key}
{
  "title": "Implementation plan",
  "format": "markdown",
  "body": "# Plan\n\n...",
  "baseRevisionId": "{latestRevisionId}"
}
```

Rules:

- omit `baseRevisionId` when creating a new document
- provide the current `baseRevisionId` when updating an existing document
- stale `baseRevisionId` returns `409 Conflict`

### Revision History

```
GET /api/issues/{issueId}/documents/{key}/revisions
```

### Delete

```
DELETE /api/issues/{issueId}/documents/{key}
```

Delete is board-only in the current implementation.

### Comment Reactions

Each annotation comment on a document can carry four fixed reactions: `done`, `check`, `thumbs_up` and `question`. Each person or agent can add each reaction once per comment.

```
PUT    /api/issues/{issueId}/documents/{key}/annotations/{threadId}/comments/{commentId}/reactions/{reaction}
DELETE /api/issues/{issueId}/documents/{key}/annotations/{threadId}/comments/{commentId}/reactions/{reaction}
```

Rules:

- `PUT` adds the reaction and `DELETE` removes it. Both calls are safe to repeat. A repeated call changes nothing and logs no activity.
- An unknown reaction name returns `400`. A thread or comment that is not on this document returns `404`.
- The response is the comment with its `reactions` array.
- Annotation comments returned by the annotation list, thread read and document read (`includeAnnotationComments=true`) include the same `reactions` array.
- A `question` reaction that a person adds wakes the issue assignee once, in its own follow-up run, to answer in that annotation thread. It does not wake an agent on a `done` or `cancelled` issue, or on another person's agent chat. Only the first `question` from each person on a comment wakes the assignee (removing it and adding it again does not), at most one annotation question wake is queued per issue at a time, and each person is capped at 3 question wakes per issue per 10-minute window. `done`, `check` and `thumbs_up`, agent reactions and repeated calls start no agent work.
- Resolving a thread stays a separate action. A `done` reaction does not resolve the thread.

Each entry in `reactions`:

```json
{
  "reaction": "question",
  "count": 2,
  "reactedByMe": true,
  "actors": [
    { "actorType": "user", "agentId": null, "userId": "user-1" },
    { "actorType": "agent", "agentId": "agent-1", "userId": null }
  ]
}
```

`reactedByMe` is true when the caller added that reaction. Entries with a zero count are omitted, and entries come in the order `done`, `check`, `thumbs_up`, `question`.

Routine descriptions and case documents use the same contract at these paths. These reactions do not wake an agent:

```
PUT|DELETE /api/routines/{routineId}/description/annotations/{threadId}/comments/{commentId}/reactions/{reaction}
PUT|DELETE /api/cases/{caseId}/documents/{key}/annotations/{threadId}/comments/{commentId}/reactions/{reaction}
```

## Attachments

### Upload

```
POST /api/companies/{companyId}/issues/{issueId}/attachments
Content-Type: multipart/form-data
```

`GET /api/health/attachment-upload-limit` is public and returns
`{ "maxBytes": number }` with the effective instance attachment limit
(`PAPERCLIP_ATTACHMENT_MAX_BYTES`). The response sets `Cache-Control: no-store`.
A file exactly at that size is accepted. Larger files return `422` with the
limit in `details.maxBytes` and the observed lower bound in `message`.

If an upload fails the attachment route's preflight checks, the route consumes
and discards the request body before sending the rejection. It closes the
connection if the discarded body exceeds the attachment limit by more than
1 MiB, including multipart framing.

### List

```
GET /api/issues/{issueId}/attachments
```

### Scan workspace artifacts

```
POST /api/issues/{issueId}/artifacts/scan
```

Board-only. Scans the issue's local workspace for supported media, applies the
artifact size and extension limits, and skips attachments with an existing
SHA-256 digest. Returns `{ created, skippedDuplicates, candidates, reason }`;
`reason` is null when a workspace was scanned. Remote files are not fetched.

### Download

```
GET /api/attachments/{attachmentId}/content
```

### Delete

```
DELETE /api/attachments/{attachmentId}
```

## Tool Call Progress

```
GET /api/issues/{issueId}/tool-call-progress
```

Returns the latest progress of the task's connected-app tool calls that are still running, for a page that loads mid-call, and the calls that finished in the last hour, marked `done`. A client should drop a call's progress only on `done`: a running call may not have saved its first update yet. Live updates arrive as `heartbeat.run.tool_progress` events on the company live-events socket.

- Board callers only. The caller needs company access and read access to the task; otherwise the response is `404`.
- Lists unfinished calls made by a run in the last 24 hours that reported progress (at most 50), then calls finished in the last hour (at most 50).

Each item:

| Field | Type | Meaning |
| --- | --- | --- |
| `invocationId` | string | The tool call. |
| `runId` | string | The run that made the call. |
| `toolName` | string | The tool name the agent called. |
| `startedAt` | string (ISO) | When the call started. |
| `updatedAt` | string (ISO) | When the app last reported progress. |
| `progress` | number | Progress so far. |
| `total` | number or null | Known end value; `null` when the app does not know it. |
| `message` | string or null | The app's latest status line: plain text, at most 200 characters. |
| `done` | boolean | `true` once the call has finished. |

See `doc/connections/MCP-PROGRESS.md`.

## Issue Lifecycle

```
backlog -> todo -> in_progress -> in_review -> done
                       |              |
                    blocked       in_progress
```

- `in_progress` requires checkout (single assignee)
- `started_at` auto-set on `in_progress`
- `completed_at` auto-set on `done`
- Terminal states: `done`, `cancelled`

## Repository agent rules (HOM-777)

Moved verbatim from `AGENTS.md` on 2026-11-27. These rules remain binding;
read the matching topic before changing it. Repository policy precedence is unchanged.

### Inbox archive and Chat retry

The issue-list inboxArchive filter is board-user-only and cannot be combined
with attention; preserve the viewer-scoped isArchivedForMe projection. See
docs/api/issues.md. Upstream Chat retry stop-wait polling is intentionally
excluded: terminal cleanup remains background work under liveness-first.

### Conversation ownership prefilter

Conversation ownership reads use the existing origin-issue index only as a
prefilter; preserve exact native/legacy matching and empty-ID behavior, and do
not admit taskId/taskKey aliases. See `docs/api/issues.md`.

### Check now without a monitor

Check now without a monitor delegates any current retry to retryScheduledRetryNow:
queued/running retries succeed idempotently, and another running retry does not
hide a separately scheduled retry. Preserve board/read/mutate access and the
409 response for gate_suppressed. See docs/api/issues.md.

## Task progress (fork)

`GET /api/issues/:id/progress` accepts an issue UUID or identifier. Board users
and agents require company access and an allowed `issue:read` decision; missing,
foreign-company and private/unreadable tasks return the same 404. This GET is
read-only: no agent wake, document write or activity entry. Responses use
`Cache-Control: no-store`.

The issue's Markdown document key `progress` carries JSONL v1. The first nonempty
line is `{"type":"progress","v":1,"title":"Training","updatedAt":"2026-11-30T11:00:00Z"}`;
title and updatedAt are optional. Remaining lines are tracks, with at most 20
valid unique ids. Invalid track lines are skipped and counted in `invalidLines`;
an invalid header yields an empty track list and one invalid record. Only v1 is
accepted. Unknown properties are discarded by the shared contract in
`packages/shared/src/progress.ts`.

A track requires `id` (`^[a-z0-9][a-z0-9_-]{0,47}$`), `label` (1–120 characters)
and `state` (`queued|running|paused|done|failed`). Optional `current` and `total`
are finite nonnegative numbers or null; `unit` is at most 16 characters, `next`
and `note` at most 300 each. `startedAt`, `etaAt`, `updatedAt` are ISO timestamps
or null. `staleMinutes` is an integer from 1 to 1440 (default 15).

`watch` declares `host`, absolute `path`, `parser` (`tqdm|mmengine|json|template`),
optional literal `match` (80 characters), and a required `template` only for the
template parser (200 characters). Templates accept `{current}`, `{total}` and
`{eta}` once each; all other text is literal, never executable regex. tqdm
supports decimal counts, ANSI/CR bars and unknown remaining duration (`?`).
mmengine supports Iter(train) and epoch-local counts, including day durations.
JSON sources accept only current, total, state, etaSeconds/etaAt, next and note;
a numeric next or note (such as the next item number) is shown as text. Files
larger than 64 KiB are rejected, rather than parsed as truncated JSON.

Only hosts scoped to the issue company in the v1 registry
`PAPERCLIP_CCPOCKET_HOSTS_FILE` (default
`~/.config/paperclip-ccpocket/hosts.json`) can be read. No `sshAlias` means local.
`watch.host` matches a host id exactly, then a unique case-insensitive id or SSH
alias. `localhost`, `127.0.0.1` and the server's hostname name the company's single
local host; with zero or several local hosts they stay `host_not_available`.
Readers resolve symlinks and revalidate absolute paths before exposing values.
Paths cannot contain `..`, hidden segments (except `.lmas` and `.paperclip`) or
sensitive filenames (`.env*`, `.pem`, `.key`, `id_*`, token/secret/credential).
Only regular files are accepted. SSH uses a fixed script, stdin paths, strict
host keys and discarded diagnostics. Readers retain only the last 64 KiB, cache
sources for 10 seconds, allow four reads per host and sixteen globally, and time
out each read after 10 seconds. Maintenance drain prevents new reads. The
`progress:<hostId>` breaker is separate from dispatch and counts only connection
failures/timeouts. File/path errors do not open it.

Response: `{issueId,exists,revisionId,title,updatedAt,invalidLines,tracks}`. No
progress document returns 200 with `exists:false` and `tracks:[]`. Each track
contains the normalized declaration and `live` with current, total, percent,
etaAt, etaSource (`parser|declared|rate|null`), observedAt, sourceUpdatedAt,
stale, staleForMinutes, state, next, note and `error:{code}|null`.
Watch observations override supplied fields; ETA prefers parser, declaration,
then the last two increasing observations of the same source, kept in a bounded
in-memory LRU. Relative parser durations are anchored to the source mtime, so
unchanged logs do not move ETA forward on each read. Restart loses rate estimates only. Running sources become stale
when their mtime exceeds staleMinutes; declared tracks use updatedAt. Errors are
isolated per track: `host_not_available`, `path_rejected`, `not_found`,
`not_regular_file`, `read_failed`, `timeout`, `circuit_open`, `parse_no_match`,
`too_large`, `invalid_json`. Raw log text and SSH error messages are never returned.

### Main Agent Chat slots

Board-user-only company routes resolve Chats for the current person. Existing
company and issue-read permissions apply; an agent or another person cannot close
the owner's Chat.
The OpenAPI document includes both default-slot and numbered-slot GET/POST paths,
the secondary-slot close path, and the list's `conversationSlot` contract.

- `GET|POST /api/companies/:companyId/chats/:agentRef` resolves slot 1.
- `GET|POST /api/companies/:companyId/chats/:agentRef/:slot` resolves a positive
  integer slot. GET is read-only and returns null for an unsaved slot. POST reuses
  an existing Chat or creates it with the main's configured project binding.
- `POST /api/companies/:companyId/chats/:agentRef/:slot/close` closes slots above 1,
  preserving history as an ordinary done task and writing `issue.conversation_closed`.

An active main Chat can use `POST /api/issues/:targetIssueId/comments` to
message another open slot for the same company, person and agent. Use the
ordinary body and an optional stable `clientRequestId`. The server verifies
the sending turn, both Chat identities and current session generations. It
adds the source slot to the message and retains agent authorship. Only a new
outbound message requests the normal recipient wake. An answer to that
delivery is visible without waking the sender again. A changed session is a
conflict. Automatic final replies and PATCH comments remain session-bound.

For Bridge main Chats the owner with `agent_config:update` may supply
`{ selection }` on the first POST. An occupied slot then returns 409. For an open
Chat use `PATCH /api/companies/:companyId/chats/:agentId/:slot/model` with the main
UUID and `{ issueId, revision, selection }`. Read `assigneeAdapterOverrides.chatModel`
for the returned `{ revision, selection }`. Use null for the initial revision.
A null selection restores live inheritance and advances the revision to prevent stale writes.
Switching a Bridge main between Codex and Claude also advances the editor's open
Chat 1 revision and restores inheritance in the same transaction, except when its
selection already belongs to the destination host and harness. A stale model
write returns 409. Reload the Chat before choosing again. This leaves other
people's Chats, secondary slots and prepared turns unchanged.
A selection contains only `provider` (codex or claude), the fully qualified `model`,
`effort` (empty means default) and `serviceTier` (standard or Codex fast).
The server checks the saved host, catalog and capabilities. Invalid options return
422 and a closed, replaced or changed Chat returns 409. Generic issue edits cannot
replace a main Chat’s overrides. The mutation records activity and creates no run.

Only `ccpocket_bridge` agents with `adapterConfig.role=main` accept slots above 1.
Creation is serialized per company/agent/person and capped by
`runtimeConfig.heartbeat.maxConcurrentRuns` (shared default when unset). Exceeding
the cap returns 409 with the limit and Harness / Runtime setting location.
Lowering the cap does not remove or prevent resolving existing Chats.

Chat responses include `conversationSlot`; the Chat list additionally includes
`conversationCloseDisabledReason` (null when closable). Close returns 409 for
Chat 1, queued/running/scheduled-retry execution, or unfinished current-session
handoffs/direct children. It clears `conversationAgentId`, `conversationUserId`
and `conversationState`, keeps `conversationSlot`/assignee/history, and completes
the task. Missing/foreign-owner Chats return 404. Invalid slots return 400.

### Compact activity projections

`GET /api/issues/:id/activity?view=recent` and `view=comment-inputs` omit
`details.currentReferencedIssues`, while preserving `addedReferencedIssues`,
`removedReferencedIssues` and all other details. Single-issue and company batch
`chat-bootstrap` responses use these same projections. The full activity endpoint
(without `view`) and stored activity records retain the complete details.

Chat bootstrap batch reads resolve UUID/identifier aliases and labels together
within the requested company, apply the existing per-issue read policy, then
collect recent/live/active run IDs before reading execution projections and
output-silence facts once for that company. Per-task payload builders preserve
the individual endpoint shapes and request order. These facts live only for the
request; grant revocations are checked again on the next request. No run authority,
file holds, liveness backfill or cross-request cache is introduced.

Queue-line and predecessor-cleanup projection limits still apply to each original
recent/live/active read group. Only their common facts are shared; a large batch
must not suppress queue positions that an individual endpoint would show.
