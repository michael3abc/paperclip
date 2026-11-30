# Main agents and shared workers

Binding execution policy: /home/michael/services/docs/agents/liveness-first.md.

A project main is a ccpocket_bridge agent with adapterConfig.role=main and a
project UUID. It can implement work itself and dispatch shared workers using the
Owner-maintained runtimeConfig.pmDelegation v2 policy. PROJECT.md contains the
managed Worker 選用 table and stable workerSelectionId values. Only the worker-policy
API changes that policy and its document together; agent file writes preserve the
managed block. Saved model, connection, permission, speed and host selections
remain authoritative. Main dispatch is company/project scoped and retains source
trust, human approval and review requirements.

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

There is no database migration in this change. The unused
company_user_sidebar_preferences.excluded_pm_status_agent_ids column and historical
watchdog rows remain stored; runtime code neither reads nor writes the sidebar
column. Historical periodic PM watchdogs are not scheduled or evaluated.

Host main autonomy settings and their migration belong to the adapter/host owner;
this repository does not modify those host files or deploy services.
