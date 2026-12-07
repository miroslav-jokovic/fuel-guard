# RW-W1 — 360 repair work orders (migration 0737) · 2026-12-07

Lane W (Chat 1). Plan: `REPAIR-WORKER-PLAN.md` D-RW24, D-RW25, D-RW28 (Q-RW13), D-RW29. Migration-only PR; MAIN merges it.

## What was built

- `supabase/migrations/0737_repair_work_orders.sql`:
  - `repair_work_orders`: unit (truck | trailer), where the work is done (`vendor` + a staged FleetPal vendor location,
    or `own_shop`), job lines (`component_fleetpal_id`, `description`, optional `amount`), estimate, the bill
    (invoice number, date, amount, SHA-256, document-reading source), source (`bill | case | person`), breakdown,
    drafter (a person or a worker run, exactly one), status, approver + time + approved amount, reject and cancel
    reasons, close stamp, FleetPal work-order / purchase-order / invoice ids and job ids per line, version.
  - `repair_work_order_events`: append-only (`RW005`), each act names exactly one of a person or a run.
  - RLS on both, no client policy.
  - `draft_repair_work_order(p_org, p_actor, p_run, p_input)` and
    `act_on_repair_work_order(p_org, p_actor, p_run, p_id, p_version, p_action, p_payload)`: the only writers,
    service-role only. Error codes RW001–RW007 in the header.
  - Acts: `edited`, `submitted`, `bill_attached`, `approved`, `rejected`, `cancelled`, `fleetpal_recorded`,
    `completed`, `note`. The status table is in the migration header.
- `supabase/tests/repair-work-orders.test.mjs`: 73 assertions.
- `supabase/tests/rls.test.mjs`: hand-seeds for both tables (the drafter and unit pair CHECKs).
- `scripts/table-modules.json`: both tables, module `maintenance`, layer `core`, growth `time`.
- `docs/ARCHITECTURE.md`: the `maintenance` row names the two tables and their two writers.
- `supabase/schema.generated.sql`: regenerated.

## Design choices a reader should know

- **The approver check is the API's (RW-W2).** `approved`, `rejected`, `cancelled` and `note` refuse a run (RW003)
  and record the person. Whether that person holds `maintenance.approve_work_orders` is answered by
  `requireNamedPermission` before the call. The grants live in `org_role_permissions` plus shipped defaults in
  `rolePermissions.ts`, and per-person grants arrive with RW-W3, so the database cannot answer it.
- **Workers draft as a run, not as a fake person.** `p_run` must be an `ops_playbook_runs` row of the same org.
  It has no foreign key because that table's primary key is `(id, created_at)`. `source = person` requires a person.
- **A job line never holds VMRS words.** `repair_wo_clean_lines` keeps only `component_fleetpal_id`,
  `description` and `amount`. The matrix proves that an extra key is dropped.
- **Q-RW13 is enforced in the database.** Approval stores `approved_amount = greatest(estimate, bill_amount)`.
  A bill attached to an `approved` or `in_fleetpal` order goes back to `awaiting_approval` if its amount is even
  one cent above that amount. Approving again approves the larger figure.
- **One live order per bill.** A partial unique index covers `(org_id, bill_sha256)` while the order is not rejected
  or cancelled. Drafting the same bill again returns the live order with `created: false`.
- **FleetPal ids are written once.** Sending the same id again does nothing, so a retry after a timeout is safe. A
  different id is refused with RW006. The order moves to `in_fleetpal` once it is approved and has a FleetPal work-order id.
- **An order FleetPal already holds cannot be cancelled here** (RW003). Cancelling it needs a FleetPal-side act,
  which is lane F's to define after RW-F0.
- **No FleetPal shop column.** Which FleetPal shop an outside work order hangs on, and whether a vendor-location work
  order creates its own `WORK_ORDER` purchase order, are RW-F0 open items. Only the real call can answer them, so
  this migration does not guess.
- **The vendor location is NOT checked in SQL.** The first draft read `fleetpal_vendor_locations` inside the function;
  `lint:boundaries` (check-table-access) refused it, because that table is the `fleetpal` collector's raw layer and
  raw data is read only through its owner's interface (D-ARC3). A `raw-access-waiver` is meant for a collector's own
  DDL (every existing waiver is that), so using one here would have been a workaround. Instead the database holds the
  pair whole (`vendor` ⇔ a location id), and **RW-W2's API checks the id against this org's stores through
  `fleetpal`'s exported `readRepairVendorLocations`** before it calls either function. An unchecked id cannot reach
  another tenant: it is only ever sent to FleetPal under this org's key, which answers 404 for another company's object
  (`fleetpal/errors.ts:19`).

## Facts verified, with sources

| Fact | Source |
|---|---|
| Versioned-function style, SQLSTATE header, append-only guard trigger | `supabase/migrations/0681_breakdowns.sql` |
| VMRS component on a job is FleetPal's opaque id; TMC words are licensed and never written to a table | `apps/api/src/modules/fleetpal/vmrs.ts` header (D-FP8); `fleetpal_jobs.component`, 0349 |
| Vendor locations are keyed `(org_id, fleetpal_id)`; 2,799 rows; raw layer of `fleetpal` | 0672; `scripts/table-modules.json`; production `fleetpal_vendor_locations_org_location_key` + count, read-only, 2026-12-07 |
| FleetPal answers 404 for another company's object | `apps/api/src/modules/fleetpal/errors.ts:19` |
| `document_sources` has unique `(id, org_id)` for a composite FK, and `sha256` per source | 0448; production `uq_document_sources_id_org`, 2026-12-07 |
| `ops_playbook_runs` primary key is `(id, created_at)`, so there is no single-column FK | 0691; production `PRIMARY KEY (id, created_at)`, 2026-12-07 |
| Volume: 862 FleetPal work orders in 90 days, which sets the lifecycle budget | plan M1; production count of `fleetpal_work_orders` with `vendor_created_at` in the last 90 days = 862, 2026-12-07 |
| Largest outside invoice $25,033 (fits numeric(12,2)); credit invoices are a hand-off | plan M3; Q-RW9 (D-RW28) |
| Production migrations end at 0730; main's newest before this was 0735; MAIN renumbered this step 0733 → 0737 (brief, first-ready-first) | production `schema_migrations`, 2026-12-07; `git ls-tree origin/main` |

## Gates run locally

- `repair-work-orders.test.mjs`: 74 passed, 0 failed.
- `rls.test.mjs`: 1034 passed, 0 failed (both tables covered).
- `lint:migrations`, `lint:migration-ordering`, `check-table-modules`, `check-table-lifecycle`, `check-rls`, `lint:boundaries`: green.
- `pnpm ci:local` was stopped part-way by the machine running low on memory (not a failure). Before the stop, 56 steps had passed and one had failed: `lint:boundaries`, on this file's first draft (fixed above, then re-run green). test-api, test-web and the full matrix shards did not finish locally, so GitHub CI is their gate.

## Blockers

None for W1. RW-W2 waits for MAIN to say 0737 is on staging.

## For other lanes

- Lane F (`fleetpal.open_work_order`): record ids with
  `act_on_repair_work_order(org, null, run, id, version, 'fleetpal_recorded', {work_order_id?, purchase_order_id?, invoice_id?, job_ids?: {"<line index>": id}})`.
  It refuses unless the order is approved, in FleetPal or completed. RW-W2 wraps this as `recordFleetpalIds(...)`.
- Lanes B and R (drafts): `draft_repair_work_order(org, null, run, {source, unit_kind, vehicle_id|trailer_id, work_place, fleetpal_vendor_location_id, job_lines, estimate, breakdown_id?, bill?, submit})`.
  RW-W2 wraps this as `draftRepairWorkOrder(...)`.
