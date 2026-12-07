# RW-F1 — the `fleetpal.*` executors, against a recorder · 2026-12-07

Step: RW-F1 · Lane: F (Chat 4) · Plan: `docs/plans/architecture/REPAIR-WORKER-PLAN.md` D-RW8, D-RW24, §4c RW-F1.

**Nothing in this step sends a request to FleetPal.** No executor is registered (the registry line is MAIN's).
FleetPal has not granted write access (RB1), no test unit exists (RB8), and the owner has not seen a request
(RW-F0). Everything runs against an in-memory FleetPal behind the real `FleetpalClient`.

## What was built

| File | What |
|---|---|
| `packages/shared/src/fleetpalWriteContract.ts` | The eight action names, the action request (`{repairWorkOrderId, lineIndex?}` only), the five request bodies from the live spec, and the look-up markers |
| `apps/api/src/modules/fleetpal/write/ports.ts` | Typed ports: the 360 order + lane W's `recordFleetpalIds`, the bill's bytes, the FleetPal writer |
| `…/write/targets.ts` | The FleetPal unit (exactly one active match) and shop (exactly one), org-scoped |
| `…/write/steps.ts` | Work order, jobs, the WORK_ORDER purchase order (found, never created), invoice, attachment, completion, issue: each looks up first, creates once, records its id before the next step |
| `…/write/outcome.ts` | `done` / `refused` / `retry_later` / `unconfirmed`, and which FleetPal error is which |
| `…/write/actions.ts` | The one gate (only `approved` or `in_fleetpal` orders), the eight actions, the production writer |
| `…/write/fakeFleetpal.ts` | The in-memory FleetPal for the tests |
| `apps/api/src/orchestration/fleetpalWriteExecutor.ts` | The outcome in the runner's words (`OpsExecution`) and a read-only Shadow precheck — the `notifyDriverExecutor.ts` pattern, because `fleetpal → ops` is not an allowed edge |

## Facts verified, with their source

Live spec = `GET https://openapi.fleetpal.io/v1/openapi.json`, 174 paths, fetched 2026-12-07 into the gitignored
`docs/FleetPal/Fleetpal API.json`. Production = `supabase db query --linked`, read-only, 2026-12-07.

| Fact the code depends on | Source |
|---|---|
| `POST /v1/work-orders` requires `unit, status, priority, repair_priority_class`; OPEN "needs `shop` and `started`" | Spec `WorkOrderRequest.required`, `.status` description |
| `vendor_location` on a work order "raises a WORK_ORDER purchase order. Not for a PENDING work order" | Spec `WorkOrderRequest.vendor_location` |
| `POST /v1/purchase-orders` raises only STANDARD and CREDIT; "vendor work order POs follow their work order" | Spec `PurchaseOrderRequest.type` → `fleetpal.create_purchase_order` finds, never POSTs |
| `POST /v1/jobs` requires `work_order, name (≤150), component` (a `/v1/vmrs-components` id) | Spec `JobRequest` |
| `POST /v1/purchase-order-invoices` requires `purchase_order, number (≤40), date, amount`; a number repeated at the same vendor location is refused | Spec `POInvoiceRequest` |
| Attachments are `multipart/form-data`, field `file` | Spec `POInvoiceAttachmentRequest` |
| `POST /v1/work-orders/{id}/complete` works on an OPEN work order; `completed` defaults to now | Spec `WorkOrderFinishRequest`, operation description |
| `POST /v1/issues` requires `unit, name (≤150), priority, component` | Spec `IssueRequest` |
| Look-up filters: work orders `unit`, `updated_after` (exclusive); jobs `work_order`; purchase orders `work_order`, `type`; invoices `purchase_order`, `number`; issues `unit` | Spec GET parameters on each list path |
| No idempotency key on any path | Plan M16; spec has no header parameter on these paths |
| Validation errors are keyed by field with a stable `code`; others are `{detail}` | Spec `ValidationError`, `Error`; `fleetpal/errors.ts` already reads both |
| A write is attempted once | `apps/api/src/modules/fleetpal/client.ts` (`maxRetries = write ? 0 : …`) |
| A `deferred` or `failed` execution tells the runner that nothing went out; `unknown` is recorded `unverified` and never resent | `apps/api/src/modules/ops/runtime.ts` `OpsExecution` doc |
| The 360 order's fields, statuses, `version`, and the `fleetpal_recorded` act (ids once; a different id is RW006) | `supabase/migrations/0737_repair_work_orders.sql` |
| `approved` and `in_fleetpal` both mean a person approved | 0737 `repair_work_orders_approved_whole` |
| One FleetPal shop | Production: `fleetpal_shops` = 1 row |
| Outside work orders hang on our shop, their PO at the same shop | Production, 90 days: 428 of 428 outside work orders have `shop` set, all equal to the PO's shop (CLOSED 263, COMPLETED 134, OPEN 31) |
| One vehicle maps to two active FleetPal units | Production: `fleetpal_units` active and matched = 445; vehicles with >1 active unit = 1 (4 counting archived) |
| Outside work orders use all three repair classes | Production, 90 days, a later read (433 outside work orders; the 428 above was read hours earlier, and the hourly sweep adds rows in between): NON_SCHEDULED 334, EMERGENCY 60, SCHEDULED 39; priority LOW 418, MEDIUM 13, HIGH 2 |
| `fleetpal → ops` import is not allowed; `fleetpal → maintenance` is | `scripts/check-feature-boundaries.mjs` `API_ALLOW` |

## Proofs (recorder tests)

`apps/api/src/modules/fleetpal/write/actions.test.ts` (31) and `apps/api/src/orchestration/fleetpalWriteExecutor.test.ts` (3):

- "the work order: the first run is unconfirmed, the next finds the row by unit + marker and does not create it
  again" — plus the same for a job line, the invoice and the file.
- "records the invoice FleetPal already holds and creates none".
- "reads the unit and the shop with this org's filter, and the order through the port with this org"
  (`expectOrgScoped`).
- Gate: draft, awaiting_approval, rejected, cancelled and completed orders are each refused with zero FleetPal calls.

Mutation runs, each reverted: removing the work-order look-up → 1 test fails; the invoice look-up → 2; the org
filter on the unit read → 1; the approval gate → 5.

## Blockers and open items

- **BLOCKED-ON lane W (RW-W2):**
  - `recordFleetpalIds` and an order reader matching `RepairOrderPort`;
  - three fields 0737 does not hold — `priority`, `repair_priority_class`, `started`. FleetPal requires each one,
    and production shows no single value to default to. Until they exist, every write stops with
    `order_missing_<field>`.
- **BLOCKED-ON MAIN:**
  - `FleetpalClient` has no multipart send, and `client.ts` is outside lane F's files. Until it has one, an attach
    is refused before anything is sent.
  - The registry line.
  - The bill-bytes port (document-reading).
  - Extending `gen-fleetpal-manifest.mjs` / `check-fleetpal-contract.mjs` so the gate also checks request schemas.
    Today it checks only read contracts.
- **Question for MAIN:** `fleetpal.create_issue` (plan D-RW9 `can_wait`) has no work order in the plan. The brief
  says writes run only from an approved 360 order, so this build gates it on one. If the `repairs` worker should
  write an issue without an order, that needs a ruling.
- **RW-F0 items (only a real call can tell):**
  - whether `updated_after` sees a row created a moment earlier (the work-order look-up depends on it);
  - whether the WORK_ORDER purchase order exists as soon as the work order is created;
  - the exact refusal shape for a role without write access.
