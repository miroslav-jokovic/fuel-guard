# RW-W1b follow-up — the drawer's FleetPal pickers and the bill file on the DTO · 2026-12-08

Lane W (Chat 1 BLACK). Plan: `REPAIR-WORKER-PLAN.md` §4e D-RW33. This is the first reader of migration 0742's columns,
which MAIN reported on staging (merged 8dc080e3d, applied by `migrate-staging`) before this branch was cut.

## What was built

- **Contract** (`packages/shared/src/repairWorkOrderContract.ts`):
  - `REPAIR_WORK_ORDER_PRIORITIES` and `REPAIR_PRIORITY_CLASSES` are FleetPal's enums, the same lists as 0742's CHECKs.
  - The draft and edit schemas take `priority`, `repairPriorityClass` and `started`. `started` must be an ISO
    datetime with its offset, the rule 0742 enforces.
  - `RepairWorkOrderDto` gains the three fields. Its `bill` gains `sha256` and `documentSourceId`, which lane F
    reads to send the file (D-RW35).
  - `repairWorkOrderMissingFleetpalFields(order)`: what an approval still lacks.
- **Service** (`modules/maintenance/workOrders/repairWorkOrders.ts`): it reads the five new columns and passes the
  three through `draft_repair_work_order` and `edited`. Sending `null` clears a field.
- **Drawer** (`RepairWorkOrderDrawer.vue`):
  - Three new facts: Priority, Repair class and Work began.
  - Edit gains a "For FleetPal" group, laid out by contract §3.5 as two-up `grid-cols-1 sm:grid-cols-2`, with
    `AppSelect` ×2 and `AppDateTimeField`.
  - While any field is empty, Approve is disabled and an info callout names what is missing.
  - The start time is typed on the carrier's clock (`useOrgTimezone`) and sent as an instant (`fieldValueToInstant`,
    D-PREC5).
- **Words** (`repairWorkOrderWords.ts`): office labels for the enums, taken from the spec's own descriptions
  ("EMERGENCY roadside or breakdown").

## Tests

- **API** `routes.test.ts`, 6 new tests:
  - the list carries the three fields and the bill's SHA-256 and source;
  - an edit sends them, and `null` clears one;
  - values outside the enums, and a start time with no offset, get 400 before the database is called;
  - 0742's RW004 on approve becomes 422 with the missing fields named;
  - a worker's proposal passes through with no default.
- **Web**:
  - `RepairWorkOrderDrawer.test.ts`, new: Approve is gated and the callout's words are right; a full order is
    approvable; Edit sends the start time on Chicago's clock as the instant it names.
  - `repairWorkOrderWords.test.ts`: the options are exactly the contract's enums.
- **Browser** `e2e-apply/repairWorkOrders.spec.ts`, desk and phone. The trailer's bill proposed only the repair
  class, so Approve is disabled and the callout shows. Edit sets the priority and keeps the proposed class, Save
  sends them, and nothing scrolls sideways. The screenshots in the PR come from this spec (`E2E_SHOTS`).

## Facts verified, with sources

| Fact | Source |
|---|---|
| 0742 is on staging | MAIN, 2026-12-08 ("merged 8dc080e3d, applied by migrate-staging") |
| The enum values and `started`'s format | 0742 header, from FleetPal's live spec, read 2026-12-08 |
| 0737's `repair_work_orders_bill_whole` keeps the five bill columns all-present or all-absent | `0737_repair_work_orders.sql` |
| The drawer section layout | `docs/DESIGN-SYSTEM-CONTRACT.md` §3.5 |
