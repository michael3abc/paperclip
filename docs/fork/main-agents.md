# Main agents

The fork supports a project main with shared Claude, Codex, Antigravity and Bridge
workers. The current contract is [Main agents and shared workers](../agents/main-agents.md).
The main keeps its own native session and implements work or dispatches independent
tasks. Its Worker 選用 table remains runtimeConfig.pmDelegation v2 in PROJECT.md.

The main's own heartbeat.maxConcurrentRuns and optional maxConcurrentWorkers are
separate controls. A full worker cap queues new runs and releases them through
transactional dispatch notifications. Existing per-host shared Bridge capacity,
worker model/connection selection, task continuation receipts and wake deduplication
remain in place. Worker requests route through the project main under the existing
decision policy; human-only gates remain human-only.

The former project_pm role/binding, zero-slot capacity, PM inbox/intake, provider
tool restrictions, bundle layouts, periodic follow-through and independent PM
decision grants are removed. Old bindings/layouts and old runtime tool policies
are rejected, without conversion or fallback. Saved ordinary sessions retain their
existing context digest; a saved PM runtime context fails with the named permanent
native_runtime_context_invalid error and is retained for inspection.

Release from michael/main only. This first removal phase has no migration and
leaves the unused PM sidebar DB column for a separately reviewed drop migration.
This feature branch does not change host autonomy configuration, install runtimes,
restart services or deploy. The main owns any subsequent host-file migration.
