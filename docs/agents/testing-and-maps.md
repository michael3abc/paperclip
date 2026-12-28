# testing-and-maps

Moved verbatim from `AGENTS.md` on 2026-11-13. These rules and records stay binding; read this file before acting on the topic. Scheduler test rules, feature/access/storybook maps and their check commands

Database-backed scheduler tests must separate fake deadline advancement from
wall-time batch completion and join execution cleanup before fixture teardown.
Assert persisted absolute deadlines after I/O; never assume a fixed startup duration.
Isolate each test's database-client work-signal owner; truncation cannot clear
uncertain transaction notifications retained in memory after deliberate rollback.
Timing-only recovery fixtures retain real Drizzle query/locking composition;
event persistence, rollback and contention require owned PostgreSQL coverage.

[maps/feature-map/README.md](maps/feature-map/README.md) is an optional reference for user
entry points, verification recipes, and coverage gaps. The map records coverage
scope, not proof that a live journey passed.

The sibling [agent access map](maps/agent-access-map/README.md) records APIs,
agent entry points and permission boundaries using the same capability IDs.
Follow [the feature-map scope rule](rules/feature-map-scope.mdc): additions require
substantial new features. Routine fixes, polish, refactors, and test changes do
not require map updates. Follow [the map contract](maps/README.md) for minimal
corrections when existing entries become materially inaccurate, and run
`node scripts/check-maps.mjs` after map edits.
Its structural checks do not prove live behavior or authorization.

Storybook has a downstream [feature catalog](maps/storybook-map/README.md).
Use `maintain-storybook` for story/fixture drift and `review-storybook` for browser
evidence. Keep the feature-map skills independent of this catalog. After story or recipe changes, update the affected source annotations or
recipe and run `node scripts/storybook-catalog.mjs`. Indexes are generated and
ignored; never commit aggregate catalogs, refresh review fingerprints, or append
a shared review journal. Use Git diffs and keep review evidence in the PR or issue.
Structural checks are not production acceptance.

## Repository agent rules (HOM-777)

Moved verbatim from `AGENTS.md` on 2026-11-27. These rules remain binding;
read the matching topic before changing it. Repository policy precedence is unchanged.

The Owner policy in `AGENTS.md` section 7 (2026-11-07) overrides the
historical full-suite options quoted below: never run the full suite or use it
as a selector fallback. Keep related-test scope explicit.

### Owned test resources

Use owned disposable databases and dedicated test notifications; do not wake real
agents. Non-Git workspace tests require a clean owned temporary root with no
ancestor Git metadata. Chromium injection tests do not qualify APNs or physical iPhone delivery.
Client-mirror fixtures clear their module state as well as browser storage;
Recents consumers use `resetRecentTasksForTests()` around each mounted fixture.
Test titles include the provider or distinguishing parameter values so raw
exact-case identities stay unique without filtering or deleting coverage.
Page fixtures explicitly model optional companion status; enabled companion
behavior belongs in its component tests and candidate acceptance.
On Linux, the close-readiness plain-directory fixtures use `/var/tmp` and check
every ancestor with `lstat`, including dangling `.git` markers. Do not remove
host-owned Git metadata to make a fixture pass (HOM-1051).

Recovery fixtures must distinguish terminal Stop cleanup from scoped file holds
(`execution-semantics.md`, Terminal releases everything). A retained-file case
needs its saved recovery markers and exact descriptor/lease/path binding; a
normal warm predecessor completes before copyback, while cancelled exports stay
rescue-only. Unsafe archives keep their file hold after isolation. Completed
recovery without a special continuation source returns comments to ordinary
admission (HOM-1003/1031); it need not synthesize `previousRunId`. A queued
carrier can predate repair and must keep its identity. Check the scoped blocker
and repair receipt instead of treating queue presence as provider dispatch.
An authorized fresh-isolation exit may release the hold before repair; assert its
saved readiness mode, source run and retained lease IDs. An abandoned prepared
epoch can still offer explicit Retry while the unsafe-archive action remains;
check that action's scoped blocker separately from its UI Retry flags.
Terminal historical cleanup retains its source binding while a pending directory
selection applies (`workspace-admission.md`).

### Local verification workflow

Default local/agent test path:

Keep behavior with its owning module; shared contracts stay narrow and normalized.
See `rules/module-boundaries.mdc`. Instance-wide exceptions are catalogued in
`rules/company-scope-exceptions.mdc`.

```sh
pnpm verify
```

This selects affected Vitest files with the same conservative dependency policy
as CI. It includes committed, staged, unstaged, and untracked changes against the
merge base with local `origin/master` (or `master`), and it reuses passing checks
whose inputs are unchanged. Use `--base <ref>` for another base, `--explain` to
inspect the selection, and `--no-cache` for fresh execution. See "Incremental
local verification" in `doc/DEVELOPING.md` for how reuse and invalidation work.

Follow these rules:

- **Exit 2 means the change needs broader verification.** Run focused checks and
  let required CI supply that coverage, or explicitly use `pnpm verify --full`
  for the full local Vitest suite. Do not automatically follow exit 2 with a full
  local run.
- **Do not default to repo-wide checks.** Do not run repo-wide typecheck, build,
  or test on every heartbeat when a narrower check is enough to prove the change.
  Use the broad checks below only when they resolve an actual remaining gap, such
  as a local platform fault or explicit full-suite qualification.
- **Browser suites stay opt-in.** Run `pnpm test:e2e` and
  `pnpm test:release-smoke` only when your change touches them or when you are
  explicitly verifying CI/release flows.
- **CI covers the final revision.** For a PR-ready handoff, run the relevant local
  checks and require the applicable CI typecheck, build, and test checks to pass
  for the final tested revision. Record their scope, revision, environment, and
  result links. Fresh CI can supply broad coverage; do not duplicate a full local
  run merely to prepare a PR, resume a chat, or repeat unchanged passing
  verification. A selected local pass does not replace required CI, release
  qualification, browser acceptance, or a local/platform-specific regression.
- **Evidence expires.** After edits or a rebase, rerun affected checks and
  invalidate evidence whose inputs or required coverage changed. Failed or
  interrupted attempts are never passes.
- **Report gaps.** If anything cannot be run, explicitly report what was not run
  and why.
- **Attach deliverables.** When you work a Paperclip issue and produce a file for
  the user to inspect, attach it as the `paperclip` skill and
  `doc/AGENT-ARTIFACTS.md` describe. A local filesystem path is not enough.

For normal issue work, run the smallest relevant verification first. Do not default to repo-wide typecheck/build/test on every heartbeat when a narrower check is enough to prove the change.

### Maps and Storybook

The [feature map](maps/feature-map/README.md) and the sibling
[agent access map](maps/agent-access-map/README.md) are optional references for
user entry points, agent entry points, permission boundaries, verification
recipes, and coverage gaps. They record coverage scope, not proof that a live
journey passed. Routine fixes, polish, refactors, and test changes do not require
map updates. When you do edit a map, follow
[the feature-map scope rule](rules/feature-map-scope.mdc) and
[the map contract](maps/README.md), then run `node scripts/check-maps.mjs`.

After story or recipe changes, update the affected source annotations or recipe
and run `node scripts/storybook-catalog.mjs`. Indexes are generated and ignored;
never commit them. See the [Storybook feature catalog](maps/storybook-map/README.md)
for the full workflow. Structural checks are not production acceptance.

### Preparation Retry fixtures

Preparation Retry fixtures must promote an actually due durable retry. Preserve
saved directory identity and content; do not assert placement from adapter config.

## Moved from `AGENTS.md` on 2026-12-28

Moved verbatim; these rules stay binding.

Fork migration compatibility checks compare SQL blobs at ancestor merge bases of
`origin/michael/main` and `upstream/master`; published byte-preserving renumbers
are inherited history. This guard never substitutes for pending-migration review,
production backup/history reconciliation, or the isolated clone upgrade. Keep
published SQL bytes unchanged. See `doc/DATABASE.md`.
HOM-998 keeps upstream 0515–0518 and shifts the fourteen fork migrations from
0515–0528 to 0519–0532, preserving SQL bytes and journal `when`. This sync branch
stays off main and is not deployed. Owned qualification starts from HOM-997's
527-entry release: apply only upstream 0515–0518, with zero fork replay, valid
concurrent indexes, `user_recent_tasks` and `tool_invocations.execution_run_id`.
Keep the five newest snapshots; regenerate with Drizzle and require no extra SQL.
The filename/hash map is in HOM-998 `sync-decisions`; services profile work is
reserved for the next release and is outside this sync task.

Sunday HOM-997 upgrade qualification uses the services reviewed profile
`upstream-sync-0511-0514` (523→527 entries, prefix 509). Preserve its pinned
SQL, journal metadata and fourteen byte-identical fork migrations; require
complete public/plugin preservation, scope backfill and existing attachment
`issue_level=false` checks. See the host's `services/docs/paperclip-release-cutover.md`.

HOM-1567 single-page Chat retention checks run sequentially against synthetic
loopback data. See `tests/perf/chat-switch/README.md`. Keep heaps local.

Run the smallest relevant checks first; keep behavior with its owning module
(`rules/module-boundaries.mdc`). Use owned disposable DBs/test notifications;
never wake real agents. See `docs/agents/testing-and-maps.md` before changing
test fixtures, verification, maps, stories or recipes.
Client-mirror fixtures reset their in-memory modules as well as browser storage.
Parameterized test titles identify distinct rows for exact-case release receipts.
Recovery fixtures must name the fork rule they exercise and retain its actual
file-hold evidence; terminal Stop cleanup alone is not a hold. Plain-directory
fixtures verify no ancestor `.git` without altering host metadata (HOM-1051).

`pnpm verify --base <ref>` runs affected checks; add `--explain` to inspect selection.
Reuse passing evidence only while inputs and required coverage are unchanged.
Exit 2 requires explicit scoped verification, never a full-suite fallback. Browser
suites stay opt-in for changes touching them or explicit CI/release verification.
For PR handoff, require applicable CI checks for the final revision and record scope,
revision, environment and result links. Local selection does not replace release,
browser or platform acceptance. Invalidate changed evidence; report failures,
interruptions and gaps. Attach deliverables per `doc/AGENT-ARTIFACTS.md`.

Owner policy for this fork (2026-11-07): never run the full test suite, including
at hand-off, deployment, recovery or as a selector fallback. Run only tests related
to the change. Use the managed `fork-checks.py --since-release <previous release>`
workflow; unsupported selection stops explicitly. If a selection expands to
essentially the whole suite, narrow it and record the file-level rationale before
execution. Keep build integrity, database backup/history and service readiness
checks. See `/home/michael/services/README.md` for the deployment contract.
