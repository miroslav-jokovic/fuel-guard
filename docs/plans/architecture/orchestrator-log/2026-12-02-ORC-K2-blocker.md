# 2026-12-02 — ORC-K2 blocker: the schema tooling cannot see a partitioned table

- **Step:** ORC-K2 (lane K), **not started on a branch**: K2 waits on K1's merge, and on the ruling below.
- **What was done:** the K2 migration was drafted and smoke-tested in PGlite outside the repo. Six tables, the
  run/step/action RPCs (`ops_start_run`, `ops_claim_runs` with `FOR UPDATE SKIP LOCKED` + lease,
  `ops_settle_run` with lease + version + transition checks, `ops_record_step` and `ops_open_action` replaying
  on their unique keys, `ops_action_transition`), append-only triggers, and `ops_ensure_partitions()`. All
  behaved: a second claimer gets nothing, a replayed step or action key returns the first row, illegal
  transitions refuse, append-only tables refuse UPDATE/DELETE, a row for an uncreated month lands in DEFAULT.

## The blocker (Q-ORC1's condition cannot be met with today's tooling)

Q-ORC1 grants `ops` its exception on condition that runs, steps and action events are **partitioned by month
from their first migration** and declare `"partition": "month"` in `scripts/table-modules.json`. This repo has
never had a partitioned table (DATA-LIFECYCLE-PLAN §2.6, "no partitioning precedent"), and three scripts
assume it never will:

| Script | What it does | What breaks |
|---|---|---|
| `scripts/gen-schema-snapshot.mjs` | dumps `relkind = 'r'` only | Parents (`relkind = 'p'`) vanish from `schema.generated.sql`; each monthly CHILD appears under a date name (`ops_playbook_runs_y2026m12`), so a migration that creates months makes the snapshot differ every month and `lint:table-writers` red on every PR |
| `scripts/check-table-lifecycle.mjs` | `partitionedIn()` searches the snapshot for `create table … partition by range` | The snapshot renders no DDL (measured: 389 `-- table` entries, 0 occurrences of `create table`), so `"partition": "month"` can never pass |
| `scripts/schema-drift.mjs` | compares production to the migrations, `relkind = 'r'` | Production gains a child each month from the runner (ORC-K3); the migrations never build it → the nightly drift job goes red |

None of the three is a lane K file (§8.2), and PH-23 (partition `audit_logs`, `jobs`, `hos_duty_segments`,
`idle_events`) needs the identical change, so it belongs to whoever owns platform-hardening tooling.

## Candidate answers

- **(a) K2 makes the three scripts partition-aware, in K2's PR** — render a parent as its own entry with
  `partition by range (<key>)`, skip children (`relispartition`), and teach drift to ignore children of a
  parent the migrations declare. ~60 lines across three scripts, each with a self-test case. The migration
  creates only the DEFAULT partitions (deterministic, so the snapshot is stable); months are created by
  `ops_ensure_partitions()` from the runner (K3) and on deploy.
- **(b) A platform-hardening PR lands the same tooling first (as PH-23's first slice); K2 waits for it.**
- **(c) Ship K2 unpartitioned with `"partition": null`** — breaks Q-ORC1's condition; Phase 2 would then have to
  migrate live tables, which is what the condition exists to prevent. A workaround; not recommended.

**Recommendation: (a)** — the tooling is the missing capability, the fix is small and general, PH-23 then
inherits it, and K2 is the first table that needs it. It needs the owner's word because it edits files outside
lane K.
