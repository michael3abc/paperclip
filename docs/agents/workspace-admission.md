# workspace-admission

Moved from `AGENTS.md` on 2026-11-13 and rewritten the same day for liveness-first.
Binding source: `/home/michael/services/docs/agents/liveness-first.md` (rule 3,
workspace = directory). Read this file before changing workspace resolution,
worktree creation or retirement.

## Workspace = directory

- Resolve the execution directory as: run-requested cwd > agent fixed cwd > project
  default cwd > `~/.paperclip/instances/default/workspaces/<agentId>`.
- Create it with `mkdir -p` (over ssh on remote hosts). A remote agent's directory is
  created on its configured host; never fall through to local execution. A non-Git
  directory is a valid workspace and is never Git-initialized for dispatch.
- Superseded as execution gates and never allowed to fail a run: workspace
  registration/admission, revision-checked selection, lifecycle generation/operation
  receipts, shared-checkout claims and holders, fixed/isolated conflicts
  (`fixed_workspace_policy_conflict`, `workspace_binding_mismatch`), remote host
  inspection, `shared_worktree_unsupported`, configured-source-only selection,
  "missing configuration fails before dispatch" and the three-admission startup
  recovery budget. Mismatches are logged only; preparation failures fall back to
  the resolved cwd.
- Paths, aliases and parent/child overlaps never serialize runs. The per-issue
  execution lock remains and keeps one run per issue.
  Local preparation does not acquire Git source-copy locks or require Git
  source proof. Remote materialization retains its own source-copy coordination.
- Configuration changes (model, provider, cwd, worker settings) start a new session for
  the next run instead of failing; they never reinterpret an in-flight run.

- Bridge main-agent configuration records the same session cwd in adapter settings
  and `runtimeConfig.workspaceBinding`.
- Setting a fixed working directory is operator-only, except for an agent whose
  permissions carry the board-granted `canConfigureFixedWorkspace` (HOM-611, default
  off, Permissions page toggle "Paperclip management", HOM-617; formerly "Can set fixed working directories"). Only a board
  `PATCH /api/agents/:id/permissions` changes it; other permission writers keep the
  saved value, and new or imported agents never start with it. Such an agent may set
  `{mode: "fixed", cwd}` on another CC Pocket agent at create or PATCH, still subject
  to agents:create/agents:configure. The host (adapter `hostId`, model prefix and any
  binding `hostId`) must agree and be in the company's host registry, `adapterConfig.cwd`
  must match, and the Bridge adapter's `testEnvironment` (allowed directories) must
  pass. Its own binding, config-revision rollback and
  `requireTaskWorktree`/`requireProjectWorkspace` stay operator-only.

Workspace row updates retain the lifecycle advisory lock, row-derived project and
source-issue lock keys, and any successfully scanned source identities and locks.
Only that row-update call tolerates `workspace_git_source_unproven` from an old
root, logs the missing proof, and omits its unproven filesystem identities. Other
scan errors propagate. Cleanup, retirement, migration and other file operations
keep strict source scans; main-managed worktree protections remain in place.

project_pm bindings are retired and rejected; only fixed bindings are accepted.

A saved remote-storage workspace incompatible with the selected runtime reports
`remote_workspace_environment_incompatible` when that run consumes remote storage.
Session-only, main-managed, fixed-directory and remote Bridge directory overrides
retain their directory precedence and do not acquire this storage gate.

## Project moves

Unbound project-derived workspace selections follow the destination project.
Explicit selections and existing bound directories retain their fork behavior.
Project moves bypass cooperative assignment derivation and use the project-move
reconciler directly. Saving the same assignee does not derive a new workspace;
review/status transitions preserve their current binding and revision.
Assigning a configured execution-policy reviewer, advancing its stage or returning
the task to its worker preserves that binding too. A policy handoff alone is not
a workspace selection, even when the assignee changes.
`sessionOnly` excludes project-default derivation. Automatic project-move binding
patches do not use the direct-edit holder gate; explicit workspace edits still do.
An active run never rejects the project move: its unchanged binding is reconciled
at admission after the run ends. A running, uncancelled task
retains its binding; terminal or cancellation-requested runs release reconciliation
and selection gates immediately, including unfinished native finalization and
lease cleanup. Cleanup remains background work.

## Worktrees created by main agents

- Main agents may explicitly create a Git worktree with the worktree tool and point
  a task's cwd at it. Explicit initialize creates only Git metadata (no add, commit
  or remote); never infer initialization authority from dispatch.
- Convergence, reopen and retire are main's lifecycle choices, not execution gates.
- Observed Git state is the truth and every worktree operation is idempotent
  (Owner 2026-11-16, `docs/agents/worktree-observed-state.md`): create, merge,
  retire and initialize answer "already done" from Git, receipts are audit only, a
  pending operation never gates the next one (it is superseded), host refusals are
  409 with the host code, and create makes a missing parent below a real directory.
- An unknown host Git operation outcome is resolved by re-inspecting the current
  host state, then retrying if needed; it never holds unrelated runs.
- Include ignored target files in merge overlap checks before any shared effect.
- Read-only source tools share files; fixed-version reads never switch branch.
  Production sources, Owner holds, permissions and real provider capacity stay intact.

## Safe retirement (kept)

- Never delete a dirty directory or force-remove a worktree. Back up irreplaceable
  ignored files (including `.lmas`) and confirm commits are
  reachable from a kept branch before non-force removal. Retire refuses a dirty
  tree, archives ignored files privately except rebuildable directories named
  `node_modules` or `dist` at any depth and the repository-relative Rust build
  directory `packages/paperclip-runner/runner/target`. Same-name files and symlinks
  remain archived, as do `.env`, settings, `.lmas`, `.paperclip`, handoff records
  and logs. Clean, merged tracked content in excluded directories is recoverable
  from the kept commit. Create/compare share literal directory exclusions; the
  SHA-256 receipt records the rules in `excluded`. A readable process working
  inside the tree or holding an open file blocks retirement (unreadable processes
  are skipped).
- `execution_workspaces.metadata.mainManagedWorktree` is server-owned and only marks
  a tree as not deletable: legacy terminal/idle retention, compaction, rehome, branch
  repair and archive never modify or destroy a marked tree. Generic PATCH preserves it.
- Repository-root retirement only unregisters metadata; it never removes the
  directory or merges a linked tree.
- Retirement does not wait for stop evidence, but it still never deletes files.
- Warm sandbox adoption requires the exported source digest to equal the final host
  digest; missing export proof makes a new turn seed the current host.

## Company-scoped adapter catalogs

Company-scoped adapter catalogs declare catalogScope=company. Model discovery and
config-schema requests require authorized companyId plus the unsaved host/provider
selection. Never serve these from global schema caches or declared fallback lists.
Keep qualified model IDs in persistence; names and source badges are display only.
Bridge host companyIds live in the external host registry. See doc/DEVELOPING.md.
Bind manual refresh feedback to the exact selection/request and reject forbidden
schema hosts before probing; never substitute another host on an invalid query.

For model discovery only, `GET /api/companies/:companyId/adapters/:type/models`
accepts optional `agentId`. The server verifies company and adapter membership
(404 if unavailable), and requires an explicit `hostId` equal to that agent's
saved host (422 `catalog_host_mismatch` otherwise). It then supplies the internal
`AdapterCatalogContext.serverVerifiedHostId` for exactly that lookup, including
refresh. Never copy this field from request queries or adapter configuration.
The adapter may read that registered host even without company membership; it
must not add it to company host choices, schema choices, terminals or quotas.
Existing-agent model saves use trusted previous configuration only when adapter
and host remain unchanged; new agents and host changes retain company checks.
Picker cache identities include the agent whenever this exception is requested;
unsaved host changes in settings use ordinary company discovery. Company catalog
failures retain safe machine codes in the 422 body's `code` field while hiding
raw transport details; `catalog_host_forbidden` has specific user-facing copy.
Paperclip and the external CC Pocket adapter changes must ship together.

## Repository agent rules (HOM-777)

Moved verbatim from `AGENTS.md` on 2026-11-27. These rules remain binding;
read the matching topic before changing it. Repository policy precedence is unchanged.

### Workspace directory and preparation semantics

Local preparation never acquires Git source-copy locks; remote materialization
keeps source-copy coordination inside its own preparation path.
Workspace = directory. The run cwd is the run-requested cwd, else the agent's fixed
cwd, else the project default cwd, else `~/.paperclip/instances/default/workspaces/<agentId>`;
it is created with `mkdir -p` (over ssh on remote hosts). Admission, registration,
generation/operation receipts, shared-checkout claims, fixed/isolated conflicts and
host inspection never fail a run; mismatches are logged only. Any number of runs may
share a directory; the per-issue execution lock still keeps one run per issue. Main
agents may still create a Git worktree explicitly with the worktree tool; non-Git
directories are never Git-initialized for dispatch. Session authority is
last-writer-wins: a claim by a running, uncancelled run of the same task takes over
(generation+1, prior authority revoked, `takeoverFrom` recorded). 30 minutes without a
run event interrupts it as `inactivity_timeout`; the server cancels runs silent for 35
minutes. A per-host in-memory circuit breaker (`server/src/services/host-circuit-breaker.ts`)
defers wakes for an unavailable host instead of failing them. One-time cleanup:
`paperclip ops liveness-reset --dry-run|--apply --receipt <path>`. Worktree retirement
never force-removes and refuses dirty trees; ignored files are archived before
removal except the rebuildable directories listed under Safe retirement;
repository-root retirement only unregisters metadata.

### Agent-pinned catalogs

Agent-pinned company catalog reads accept agentId only after company/adapter and
explicit hostId match the saved agent. Pass serverVerifiedHostId internally, never
from query/config. Include agent identity in picker caches; keep company host
choices, terminals and quota scope unchanged. Same-host model saves may use the
trusted previous config. Preserve safe adapter failure codes in 422 responses.
See docs/agents/workspace-admission.md.

## Moved from `AGENTS.md` on 2026-12-28

Moved verbatim; these rules stay binding.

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
