# DSW-F1a — the flow record's three tables (the migration half of DSW-F1)

Dispatch workers, Build 1, 2026-12-10. Migration **0766**. Plan: `../DISPATCH-WORKERS-PLAN.md` §9 DSW-F1, D-DSW16,
18, 19, 46, 75, 95, 98, and the new D-DSW102. Nothing reads or writes these tables yet, and nothing a person sees
changes.

## Why the migration comes first

D-DSW86 makes every step that adds a table two merges on separate nights: (a) the migration and its lifecycle,
(b) the code. DSW-F1's gate is "F0; R0". F0 merged on 2026-12-10 (PR 3252). R0's lane waits on Q-DSW37. Neither
the tables nor their declarations need the lane, so (a) goes now. The unit contract, the job that runs a flow
and the payload purge are (b), after the lane exists and Q-DSW38 is answered.

## Built

1. **`0766_dispatch_flow_record.sql`**, three tables of `loads` (D-DSW95), RLS on, no client policy:
   - `dispatch_unit_runs`: one row per unit run, metadata only. It holds the flow key (one of the three), the flow
     run's id, the unit's name and version, the input and output hashes, the ids it read (capped at 16 KB), the
     answer (`value | unknown | yes | no | failed`, with `unknown` if and only if a reason is given), when it
     started and its duration. **Partitioned by month on `created_at` from the first day**: the migration calls
     0759's `ensure_month_partitions`, and the daily `month-partitions` job keeps the months ahead. **Append-only**
     through 0691's `ops_append_only` trigger (OP001), the engine's one rule, not a copy of it.
   - `dispatch_unit_payloads`: a payload by value, unique per (flow run, hash), with an `id` of its own so the
     purge can delete by id.
   - `dispatch_postings`: one row per posting per read, unique per (org, source, source's id, read time). It has
     no writer until DSW-S0.
2. **Manifest** (`scripts/table-modules.json`): all three are `loads`, `core`, growing with time. Unit runs are
   `partition: "month"`. The budgets are 6,000, 12,000 and 10,000 rows a day, worked out in §17 from M27, M29 and M30.
   The payloads and the postings have no retention window yet, because the manifest mirrors a rule in force
   (D-LIFE1).
3. **`RETENTION_FORBIDDEN`** (`modules/org/dataRetentionForbidden.ts`) gains `dispatch_unit_runs`: check results are
   evidence (D-DSW56 (a)). An old month leaves by DETACH after export.
4. **Matrix** `supabase/tests/dispatch-flow-record.test.mjs`, 19 assertions: RLS and no policies; a default and
   this month and the next, each with RLS and named by the one rule; payloads and postings not partitioned; update
   and delete refused (OP001); the answer and its reason; the three flow keys only; a payload once per flow run; a
   posting once per read.

## Decided here (D-DSW102) and asked (Q-DSW38)

- A flow run is an id on every unit run, not a fourth table.
- No foreign key from a run to a payload or a posting, so the kept runs outlive the purged rows (D-DSW46).
- Rows a day count one unit run per unit per pass, the candidate set being one input.
- **Q-DSW38**: how many days a payload is kept. The recommendation is 30: the Shadow run plus a week to score it.
- DSW-S0 decides whether our own open loads are copied into postings or only named by load id.

## Checked

`node supabase/tests/dispatch-flow-record.test.mjs` 19/19; `lint:migrations`, `lint:migration-ordering`,
`lint:rls`, `lint:table-lifecycle`, `lint:table-modules`, `lint:table-writers` and `lint:filesize` all pass, and
`lint:schema-snapshot` passes with the regenerated snapshot. `apps/api` org module tests 446/446.

## Next

DSW-F1b (the code): the unit contract in `packages/shared/src/ops/playbooks/`, the writer, the flow job in the
dispatch lane, and the flow keys read through `readSwitches` and `effectiveMode` and NOT listed in `opsPlaybooks`
(D-DSW96). It needs R0's lane (Q-DSW37) and the payload window (Q-DSW38).
