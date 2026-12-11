# DSW-F0 — month partitions for any table, a purge that keeps up, and its health check

Dispatch workers, Build 1, 2026-12-09. Migration **0759**. Plan: `../DISPATCH-WORKERS-PLAN.md` §9 DSW-F0, D-DSW75,
E28. Nothing reads any of it until DSW-F1 declares the dispatch tables; nothing a person sees changes.

## What was built

1. **Partitions — `0759_month_partitions_for_any_table.sql`.** `ensure_month_partitions(parent, from, months_ahead)`
   is 0691's body written once for any public table range-partitioned on one `timestamptz` column: `<parent>_default`
   and UTC months `<parent>_yYYYYmMM` (the owner's Q-ORC1 naming rule), RLS on each child, at least one month
   ahead, idempotent, the same 23514 refusal when a catch-all already holds a month's rows. Anything else
   (not partitioned, by list, on a `date`) is refused with 22023. `ensure_all_month_partitions()` runs it for every
   qualifying table, and one table's refusal does not stop the rest. A **pg_cron job, `month-partitions`, daily at
   04:17 UTC**, calls it — inside the database, so one holder fleet-wide by construction, independent of any lane
   (staging has none). Both functions are closed to `anon`/`authenticated`. A stopped job shows as
   `next_month_ready = false` in `partition_health()` (0691), which platform health already pages on; that alert's
   text now names both makers of months.
2. **The purge — `mustKeepUp` on a retention rule** (`modules/org/dataRetentionRule.ts`, `dataRetention.ts`). Such a
   table is not held to the 30-batch / 12-slice daily cap; it drains until nothing is past the cutoff or
   `KEEP_UP_BUDGET_MS` (5 minutes per org per run) ends. `capped` now means "stopped with rows possibly left" for
   every table: a last batch that came back short is drained, not capped (before, a short 30th batch read as
   capped).
3. **The health check — `modules/org/retentionHealth.ts`.** For each `mustKeepUp` rule, the oldest row across
   carriers, `behind` when older than its window plus `RETENTION_GRACE_MS` (25 h: the daily tier's interval plus its
   start delay and run). `none` when no rule carries the flag (healthy), `unknown` when a table cannot be read (not
   healthy). Published as `retention` on `/api/version` and `/api/version/ready`, folded into `ok`;
   `scripts/platform-health.mjs` pages `retention:<table>:behind`, ranked above schema drift. The dynamic
   `.from(rule.table)` is pinned in `scripts/check-table-access.mjs` beside the sweeper's.

## Measured

- **pg_cron runs on both databases.** `GET /api/version` on staging and production, 2026-12-09 ~15:10 CT:
  `maintenance.state = ok`, last success 20:07 UTC on each (0360's `partman-maintenance` job), so `month-partitions`
  will be installed on both. *Caveat:* inferred from the sibling job; after `migrate-staging` applies 0759, the
  first run is at 04:17 UTC.

## Checks

- `supabase/tests/month-partitions.test.mjs`: 15 pass; with the sweep's exception handler mutated the matrix dies
  without a RESULT line (a failure to the runner). `ops-engine-partitions.test.mjs` still 18/18.
- `dataRetention.test.ts` 20 (4 new: the cap, draining past it, the time budget at exactly 69 batches, a short last
  batch), `retentionHealth.test.ts` 11, `maintenanceHealth.test.ts` and `app.test.ts` with the new key and fold;
  `src/modules/org` and both route suites: 474 pass. `platform-health.mjs --self-test` 40 (4 new).
- Gates: migrations, migration ordering, comment claims, file and function size, table lifecycle, boundaries,
  table access, schema snapshot (regenerated).

## Chosen, not measured

`KEEP_UP_BUDGET_MS` and `RETENTION_GRACE_MS` are bounds, not findings. The budget only stops one table holding the
daily tier for ever; whether the purge kept up is read from the table by the health check, never from the budget.
DSW-F1 states each dispatch table's window; the posting table's comes from each source's terms (U37), Build 3.

## Found, belongs elsewhere (named, not fixed)

- `0691_ops_engine.sql`'s header says pg_partman is "available on the project but not installed"; 0360 installed it
  and `/api/version` shows its job running on both databases. The comment is wrong; the ops tables' choice of plain
  DDL is still right, because pg_partman names a month `_pYYYYMMDD`, which the Q-ORC1 naming rule refuses. An
  applied migration is not edited; PH-23 should know pg_partman cannot be used under that rule.

## What the plan could not answer

Nothing blocking. The plan names the three parts and their reason (D-DSW75), not their mechanism; the mechanism
above follows the repo's existing ones (0691/0694 partitions, 0360 pg_cron, the `/api/version` → platform-health
alarm path).
