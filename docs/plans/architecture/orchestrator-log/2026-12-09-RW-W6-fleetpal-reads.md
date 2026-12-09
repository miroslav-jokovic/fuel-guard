# RW-W6 — the two reads lane F's RepairOrderPort needs (D-RW51)

Lane W (Chat 1 BLACK), 2026-12-09. No migration.

## What was asked

MAIN (D-RW51): export from `maintenance`'s index two org-scoped reads for lane F's `RepairOrderPort`
(`apps/api/src/modules/fleetpal/write/ports.ts`):

1. `readRepairOrderForFleetpal(admin, orgId, id)` — the 0737 row in maintenance's own type.
2. `readRepairOrderApproval(admin, orgId, id, runId)` → `{ approvedBy, version, recordedByRun } | null`.

## What was built

- `apps/api/src/modules/maintenance/workOrders/fleetpalReads.ts`, exported from `modules/maintenance/index.ts` with
  its types `RepairWorkOrderForFleetpal` and `RepairWorkOrderApproval`.
- The order read selects 0737's columns plus 0742's three: status, version, unit kind and ids, work place, vendor
  location, job lines, the bill's five (incl. `bill_sha256`, `document_source_id`), priority,
  repair_priority_class, started, approved_at, `approved_by` as the raw user id, and the four FleetPal id columns.
  Column names checked against `supabase/migrations/0737_repair_work_orders.sql` lines 77–153.
- The approval read is two queries: the order's `approved_by, version` (null → returns null and counts nothing),
  then a head-only `count: "exact"` on `repair_work_order_events` filtered by org, order, `kind =
  'fleetpal_recorded'` and `run_id` (0737 lines 173–187: `run_id uuid`, `kind` CHECK includes
  `fleetpal_recorded`). A missing count throws rather than reading as zero — zero tells the write it may write.
- Names stay maintenance's (`fleetpalVendorLocationId`, `started`, as on `RepairWorkOrderDto`); lane F's adapter
  in `orchestration/` maps them onto `RepairOrderForFleetpal` (`vendorLocationId`, `startedAt`).

## Checks

- `fleetpalReads.test.ts`, 5 tests; the fixtures answer only rows matching the query's own `.eq()`s.
- Mutation: dropping `.eq("run_id", runId)` fails the count test; dropping the org filter on the approval's order
  read fails the other-org and count tests. Both restored.
- `pnpm --filter @silvicom/api typecheck` clean; `check-feature-boundaries` ok.
