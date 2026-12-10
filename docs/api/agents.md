---
title: Agents
summary: Agent lifecycle, configuration, keys, and heartbeat invocation
---

Manage AI agents (employees) within a company.

## Task browser profiles

Board users with agent configuration access can save
`runtimeConfig.taskBrowserProfiles` through the existing agent configuration
API. The ordered list accepts up to 32 distinct
`{profile, chromeProfile?}` entries. `profile` is an existing company-local
browser data directory. `chromeProfile` is `Default` or `Profile N` for
a consent entry. Omit the field to use host defaults or save `[]` for
temporary sessions only. Repeated entries and invalid directory names return
400. Agent-origin writes cannot change this field, including clearing it or
restoring a different revision. Portable company bundles carry no browser
profile policy. Changes are recorded in the agent configuration activity log.

`GET /api/companies/:companyId/task-browser/profiles` requires board access
in that company. The companion supplies only directory names and display
labels (`{profiles: [{profile, chromeProfile?, label}]}`). The route returns
`null` before the companion policy credential is configured.

Project mains use ccpocket_bridge role=main and their existing project binding.
Worker settings use runtimeConfig.pmDelegation v2 through the worker-policy API.
maxConcurrentWorkers is optional (integer 1–100); omission means unlimited. At the
limit, worker runs stay queued and resume when a running worker releases capacity.
The main's own concurrency remains heartbeat.maxConcurrentRuns.

`PUT /api/agents/:id/worker-policy` keeps board configuration/instruction authority
checks. HOM-1109 also permits an available same-company agent with
`permissions.canConfigureMainWorkers: true` to save any project main in that
company. This does not grant general agent configuration or instruction editing;
external instructions remain admin-only. Policy revision and document hash must
match; stale writes return 409. Both actors are recorded in the activity log.

Only the board can grant/revoke `canConfigureMainWorkers` through
`PATCH /api/agents/:id/permissions`; it is optional and defaults to false.
Omission preserves the saved grant. Agent grant/revoke attempts (including self
and CEO) return 403 with `agent_main_workers_permission_board_only`. New agents
and imported company packages never inherit the grant. Revocation or an
unavailable actor immediately denies later saves (`MAIN_WORKERS_PERMISSION_REQUIRED`).
The Agent Permissions page exposes the switch only to board users.

Agent saves use the company worker catalog without personal account choices.
A selection with `aiConnection` may only retain an identical saved selection
for the same worker/harness, including its ID, model, thinking and permissions;
new/changed selections return 403 `PM_WORKER_CONNECTION_BOARD_ONLY`. Retaining
one checks current connection metadata and installation without acquiring a
personal account or grant. Board saves keep existing connection authorization.

Legacy project_pm workspace bindings and pmInstructionLayout are rejected.
The removed pm-workspaces, pm-intake and project-pm-decision-authority endpoints
return 404. See [Main agents](../agents/main-agents.md).

## Delegated decisions (agent self only)

Legacy adapters use these endpoints through their current authenticated API
helper when native delegated-decision tools are unavailable:

```text
GET  /api/agents/me/delegated-requests
GET  /api/agents/me/delegated-requests/{kind}/{requestId}
POST /api/agents/me/delegated-requests/{kind}/{requestId}/escalate
```

`kind` is `interaction` or `approval`; `requestId` is its UUID. Identity/company/run
come from authentication, never request data. Board identities are rejected.
A current running run belonging to this agent/company is required, including
for an empty list. Requests must be assigned to this agent with a current grant,
scope and fingerprint; human reservations and existing main restrictions apply.
List returns pending `{kind, requestId, revision, delegation}` entries (up to 100
per kind); a card whose grant, scope or fingerprint is no longer current is
omitted rather than failing the whole list, while its get/escalate still return
403/409. Get returns `{kind, requestId, issueId, revision, request, delegation,
sources, replyTemplates}`. `sources` contains the original task and document
references; unlinked approvals have an empty array. Approval payload redaction
is unchanged. Reads do not mutate or claim the source task.

Each reply template contains `{method, path, reasonField, body}` with the observed
`delegationRevision`, exact original-card path, required reason and answer shape.
Replace placeholder text with the decision/evidence; choose actual offered
options. The wake includes the same templates and source task identifiers, but
get supplies the current revision. Resolve uses the existing routes:

| Card | POST path | Required reason field |
| --- | --- | --- |
| Questions | `/api/issues/{sourceIssueId}/interactions/{requestId}/respond` | `summaryMarkdown` |
| Confirmation/checkbox/suggested tasks | `/api/issues/{sourceIssueId}/interactions/{requestId}/accept` or `/reject` | `reason` |
| Item verdicts | `/api/issues/{sourceIssueId}/interactions/{requestId}/verdicts` | `reason` |
| Approval | `/api/approvals/{requestId}/approve` or `/reject` | `decisionNote` |

All reply bodies require `delegationRevision`. Interaction reasons must be
non-empty and at most 4000 characters; missing reasons return 403 naming the
required field. `reason` is not accepted as an alias for `summaryMarkdown`.
Questions also require `answers`, for example:

```json
{
  "delegationRevision": "<current revision UUID>",
  "summaryMarkdown": "The source evidence supports this answer.",
  "answers": [
    {"questionId": "<text question ID>", "optionIds": ["paperclip_text_answer"], "otherText": "Answer text"},
    {"questionId": "<selection question ID>", "optionIds": ["<offered option ID>"]}
  ]
}
```

Send only the questions and fields required by the original card. Confirmation
selections, item verdicts (`{id, verdict, reason?}`) and budget approval
`budgetResolution` retain their existing validation and authority rules.

Escalation takes `{revision, reason, humanReason?}` (non-empty reason, max 4000
characters); kind/ID are owned by the path, and body-supplied identity is rejected.
The existing service atomically checks revision/grant, escalates the original
card to the Owner and records `delegation.escalated` with agent/run provenance.
It creates no replacement card and grants no general administration permission.
Errors match the native service: 400 invalid input, 403 unauthorized/inactive run
or stale grant, 404 missing/cross-company request, 409 stale request revision.

## List Agents

```
GET /api/companies/{companyId}/agents
```

Returns all agents in the company.

This route does not accept query filters. Unsupported query parameters return `400`.

## Get Agent

```
GET /api/agents/{agentId}
```

Returns agent details including chain of command.

## Read execution environment identity

Board users with organization access can list environments with
`GET /api/companies/{companyId}/environments` or read one with
`GET /api/environments/{environmentId}`. These routes read instance environments.
A plugin environment includes `pluginDriver`, with `pluginKey` and `driverKey`,
so clients can match the agent's `defaultEnvironmentId` to the driver even when
configuration is redacted. This field does not contain driver configuration,
environment variables, or credentials. An agent with no default inherits the
instance default.

## Get Current Agent

```
GET /api/agents/me
```

Returns the agent record for the currently authenticated agent.

**Response:**

```json
{
  "id": "agent-42",
  "name": "BackendEngineer",
  "role": "engineer",
  "title": "Senior Backend Engineer",
  "companyId": "company-1",
  "reportsTo": "mgr-1",
  "capabilities": "Node.js, PostgreSQL, API design",
  "status": "running",
  "budgetMonthlyCents": 5000,
  "spentMonthlyCents": 1200,
  "chainOfCommand": [
    { "id": "mgr-1", "name": "EngineeringLead", "role": "cto" },
    { "id": "ceo-1", "name": "CEO", "role": "ceo" }
  ]
}
```

## Create Agent

```
POST /api/companies/{companyId}/agents
{
  "name": "Engineer",
  "role": "engineer",
  "title": "Software Engineer",
  "reportsTo": "{managerAgentId}",
  "capabilities": "Full-stack development",
  "adapterType": "claude_local",
  "adapterConfig": { ... }
}
```

## Update Agent

```
PATCH /api/agents/{agentId}
{
  "adapterConfig": { ... },
  "budgetMonthlyCents": 10000
}
```

## Fixed Working Directory

Create, hire and update use the existing `runtimeConfig` JSON object:

```json
{
  "runtimeConfig": {
    "workspaceBinding": { "mode": "fixed", "cwd": "/srv/projects/example" }
  }
}
```

Only operators may set or remove this binding. Preserve other `runtimeConfig`
fields when updating. `cwd` must be an absolute path; unknown binding fields and
modes are rejected. `defaultEnvironmentId` selects the execution host. Before
dispatch, Paperclip verifies that the directory already exists on that host.
Project-path, isolation, provisioning and environment conflicts fail with
`workspace_validation_failed`; they never create a directory or fall back to an
agent home. This uses the existing JSONB column and requires no schema migration.

A fixed binding cannot replace a workspace that another policy owns. When the run
would use a fresh isolated retry attempt, remote workspace storage, or a
provider-owned placement such as the Cursor Cloud API, preparation fails closed
with `workspace_validation_failed` and `resultJson.reason` set to
`fixed_workspace_policy_conflict`. The check runs before any environment lease or
execution workspace record is created and leaves the fixed directory untouched.
Remove the binding or the conflicting policy to proceed.

The binding applies to operator Agent Chat, projectless tasks and continuations.
External chat and low-trust tasks retain their isolation requirements. Independent
sessions may share the path; each retains its own run and process ownership.
An incompatible admitted execution is never rebound. A subsequent session starts
fresh only after the old execution's termination is verified, with bounded history
handoff and no replay of the previous input. Compatible host/cwd bindings retain
native session identity. Existing workspace records and directories are retained.
### Protected environment variables

A plugin environment driver can declare `protectedEnvironmentKeys`: variables
that it sets on its own tasks. Create, hire, update and configuration rollback
check `adapterConfig.env` against them:

- If the agent's environment (its `defaultEnvironmentId`, or the instance
  default when it has none) uses a driver that protects a key, the request
  fails with `422` and code `protected_environment_variable`. The response
  details name the `keys` and the `environmentId`.
- If another active environment protects the key, the save succeeds. The
  response includes `configurationWarnings` entries with code
  `protected_environment_variable`, a `field` such as `adapterConfig.env.KEY`,
  and a `message` that names those environments.

### Harnesses a Runner environment supports

A plugin environment driver that runs Paperclip Runner tasks can declare
`supportedAdapters`: the harnesses its tasks can run. Create, hire, update and
configuration rollback check a `paperclip_runner` agent's harness against that
list, using the agent's environment (its `defaultEnvironmentId`, or the
instance default when it has none):

- A harness outside the list fails with `422` and code
  `agent_runner_unavailable`. The response details name the `harness`, such as
  `codex_local` or `copilot_runtime`.
- A driver that declares no list accepts every harness.
- Cursor Cloud agents, and instances in Kubernetes execution mode, are not
  checked: their runs do not use the agent's environment.

`GET /api/adapters?companyId={companyId}&environmentId={environmentId}`
reports the list on the `paperclip_runner` entry as `supportedAdapters`, and
adapters outside it as having no supported runners.

## Pause Agent

```
POST /api/agents/{agentId}/pause
```

Temporarily stops heartbeats for the agent.

## Resume Agent

```
POST /api/agents/{agentId}/resume
```

Resumes heartbeats for a paused agent.

## Clear Agent Error

```
POST /api/agents/{agentId}/clear-error
```

Moves an agent from `error` back to `idle` without deleting run history or runtime diagnostics.
Only agents currently in `error` can be cleared.

## Terminate Agent

```
POST /api/agents/{agentId}/terminate
```

Permanently deactivates the agent. **Irreversible.**

## Create API Key

```
POST /api/agents/{agentId}/keys
```

Returns a long-lived API key for the agent. Store it securely — the full value is only shown once.

## Invoke Heartbeat / Wake Agent

```
POST /api/agents/{agentId}/wakeup
POST /api/agents/{agentId}/heartbeat/invoke
```

Manually triggers a wakeup or heartbeat for the agent.

- Both endpoints return `202` with the created run when a run is admitted, or `202` with a skipped response when the wake is skipped.
- `paperclip_runner` agents require task scope (`issueId`, `taskId`, or `taskKey`). A taskless wake (including a payload containing only `commentId` or an empty body) does not create a run; it records a skipped wakeup receipt with reason `heartbeat.task_required`.
- When a taskless wake is skipped for that reason, `POST /api/agents/{agentId}/wakeup` returns `202` with `{ status: "skipped", reason: "task_required", message, issueId: null, executionRunId: null, executionAgentId: null, executionAgentName: null }`. The legacy `POST /api/agents/{agentId}/heartbeat/invoke` endpoint returns `202` with `{ status: "skipped" }`.

## Stop a Run

```
POST /api/heartbeat-runs/{runId}/cancel
```

Board only. Stops a run that is running or still waiting in line (`queued`). The caller must be able to read the run, or the response is 404. The run and its wake are cancelled, the task's execution lock is released, and a `heartbeat.cancelled` activity entry is logged. Paperclip does not start another run for that task by itself. The agent's next waiting task starts as usual.

When the stopped run was still waiting in line, the task also returns from `in_progress` to `todo`, and an `issue.updated` activity entry is logged with the reason `stopped_while_waiting`. The task is left unchanged when any of these is true:

- The run had already started.
- The task is not `in_progress`.
- The task is no longer assigned to that agent, or it is assigned to a person.
- Another run holds the task's execution lock, or another run for the task is queued, running, or scheduled to retry.

Send an empty body. The optional `cancellationRequestId` is only for native runs; for any other run, the response is `409`.

## Assigned-Work Invariant Report

```
GET /api/companies/{companyId}/assigned-work-invariant
```

Board only. Read-only. Classifies every open task assigned to an agent (`todo`, `in_progress`, `blocked`): it has a live run, a pending intent that will start one, a named wait that is someone else's move, or it is a violation. Paperclip continues violations automatically; after a deploy, `violationCount` should return to 0.

The response contains:

- `checked`: the number of tasks classified, newest-updated first. At most 2,000.
- `openTasks`: the number of open agent-assigned tasks the caller may read. When it exceeds 2,000, `truncated` and `violationCountIsLowerBound` are `true`: the counts cover only the 2,000 newest tasks, so the real violation count can be higher, never lower.
- Only tasks the caller may read are counted; private tasks the caller cannot read are left out of every count and sample. On an instance with a worktree execution cutoff, the sweep skips tasks created before the cutoff, but the report still counts them.
- `ok`: counts by clause, for example `live_run`, `pending:queued_wake`, `waiting:question`.
- `violations` and `violationCount`: counts by reason (`no_pending_path`, `retry_offered`, `recovery_block`, `unknown_block`, `run_owner_gone`, `native_run_stalled`). `native_run_stalled` is a native run still marked running whose restart-recovery claim nobody renewed for 5 minutes; native recovery ends it, and it stays counted until then.
- `agentsWithStalledSlots`: up to 20 agents whose run slots are held by such stalled runs, with the number of stalled runs and of queued runs waiting behind them.
- `heldByRecoveryOwner`: violations that are blocked under an active recovery hold, which the hold's owner continues.
- `staleBlocked`: tasks blocked by recovery more than 7 days ago. They are reported, not continued.
- `settling`: tasks whose last run ended moments ago and are checked again shortly.
- `sample`: up to 20 violations with the task identifier, status and reason.

## Org Chart

```
GET /api/companies/{companyId}/org
```

Returns the full organizational tree for the company.

## List Adapter Models

```
GET /api/companies/{companyId}/adapters/{adapterType}/models
```

Returns selectable models for an adapter type.

- For `codex_local`, models are merged with OpenAI discovery when available.
- For `opencode_local`, models are discovered from `opencode models` and returned in `provider/model` format.
- `opencode_local` does not return static fallback models; if discovery is unavailable, this list can be empty.

## Config Revisions

```
GET /api/agents/{agentId}/config-revisions
POST /api/agents/{agentId}/config-revisions/{revisionId}/rollback
```

View and roll back agent configuration changes.

### Rename an instruction file

Use `PUT /api/agents/{id}/instructions-bundle/file` with `path`, `renameTo`,
`content`, and the source file's current `baseHash`. Use `null` only when the
configured root file is missing; a concurrently created root returns `409`. Renames require the same
instruction configuration permission as file writes. The managed file store
checks the source hash and destination under the agent write lock, then updates
the file and the configured root path together. A stale source or occupied
name returns `409`. External bundles must be migrated to managed storage before
using this operation. A successful response contains the renamed file detail.

### Instruction history

```
GET /api/agents/{agentId}/instructions-bundle/history?path=AGENTS.md&cursor={id}
GET /api/agents/{agentId}/instructions-bundle/revision/{revisionId}?path=AGENTS.md
GET /api/agents/{agentId}/instructions-bundle/diff?from={id}&to={id}&path=AGENTS.md
```

History lists the saves of one instruction file, newest first, with the writer
(agent or user), the run and the time of each save. `cursor` is the last `id`
of the previous page. Each `id` is one of these:

- a legacy revision ID,
- a save record ID,
- the ID of the current content, which `GET .../instructions-bundle/file`
  returns as the revision. This ID is a version-8 UUID.

The revision and diff routes accept all three kinds of ID (UUID versions 1–8).
Any other value returns `422`. Only the current content is kept for a save
record. When a save's content is no longer current, a read of that save returns
`404` with code `INSTRUCTION_REVISION_CONTENT_NOT_RETAINED`. The save stays in
the history list.

## Computer File Uploads

Upload large files directly into an agent's Paperclip Computer without buffering
payloads through Node.js or hitting the 10 MB attachment limit. All endpoints
require **board authentication** and company access. Cross-company requests
return `404` to avoid revealing agent or session existence.

```
POST /api/agents/{agentId}/computer/files/upload-sessions
PUT  /api/computer-transfers/{transferId}/content
POST /api/agents/{agentId}/computer/files/upload-sessions/{transferId}/commit
```

### 1. Create an Upload Session

```
POST /api/agents/{agentId}/computer/files/upload-sessions
```

Body fields:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `remotePath` | string | yes | Destination path relative to `$HOME` (`data/archive.sqlite` or `~/data/archive.sqlite`). Rejects absolute paths, `..` traversal, control characters, and URIs. |
| `sizeBytes` | integer | yes | Uncompressed file size in bytes. Capped at `PAPERCLIP_COMPUTER_UPLOAD_MAX_BYTES` (default 10 GiB). |
| `transferSizeBytes` | integer | no | Compressed transfer size in bytes when `contentEncoding` is `"gzip"`. Defaults to `sizeBytes`. |
| `sha256` | string | yes | 64-character hex SHA-256 digest of the uncompressed file. |
| `contentEncoding` | `"identity" \| "gzip"` | no | Transfer encoding (default `"identity"`). |
| `overwrite` | boolean | no | Replace an existing file at `remotePath` (default `false`). |

Returns `201 Created` with `{ transferId, uploadUrl, uploadMethod, uploadHeaders, uploadTarget, remotePath, sizeBytes, sha256, contentEncoding, overwrite, expiresAt }`.

- When S3 storage is configured (`uploadTarget: "s3_presigned"`), `uploadUrl` is a short-lived SigV4 presigned `PUT` URL bound to the exact `Content-Length`. Send only `uploadHeaders` (never Paperclip's `Authorization` header) to S3.
- When local disk storage is configured (`uploadTarget: "local_stream"`), `uploadUrl` is `/api/computer-transfers/{transferId}/content`. Stream raw bytes via `PUT` with board credentials.
- Sessions expire after 15 minutes; abandoned staged objects are deleted automatically. Per-company quotas bound concurrent active sessions and staged bytes (`429`).

### 2. Commit the Upload

```
POST /api/agents/{agentId}/computer/files/upload-sessions/{transferId}/commit
```

Delivers the staged object into the agent's Paperclip Computer, decompresses if
`contentEncoding` is `"gzip"`, verifies uncompressed `sizeBytes` and `sha256`,
atomically installs the file at `$HOME/{remotePath}`, logs an
`agent.computer_file_uploaded` activity event, and deletes all versions of the
temporary staging object. Re-calling `commit` on an already-committed session
returns the cached `200 OK` response idempotently.

Common error responses:
- `400`: Invalid `remotePath`, symlink escape, or missing staged object.
- `401` / `403`: Unauthenticated or non-board actor.
- `404`: Agent or transfer session not found (or belongs to another company).
- `409`: Target file already exists with `overwrite: false`, or commit already in progress.
- `410`: Upload session expired.
- `413`: File exceeds maximum upload size.
- `422`: Agent does not have an active Paperclip Computer environment, checksum/size mismatch, or invalid gzip stream.
- `429`: Per-company active upload session or byte quota exceeded.
