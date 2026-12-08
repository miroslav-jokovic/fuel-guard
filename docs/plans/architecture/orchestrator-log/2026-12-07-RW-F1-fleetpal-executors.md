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

## Wired to lane W's RW-W2 exports (MAIN, 2026-12-07)

MAIN gave the signatures, and lane W's branch `claude/rw-w2-approve-work-orders` (read only, not edited) confirms
them: `getRepairWorkOrder(admin, orgId, id) → RepairWorkOrderDto | null` and `recordFleetpalIds(admin, orgId, runId,
id, { workOrderId?, purchaseOrderId?, invoiceId?, jobIds? }) → { id, status, version } | RepairWorkOrderRefusal`.
W reads the version itself and retries once on a conflict.

- `RepairOrderPort.recordFleetpalIds(orgId, runId, id, ids)` has W's shape minus `admin`, and W's camelCase ids.
  A refusal is answered, not thrown. Before any write it means "refused"; after one it means "unconfirmed".
- **`runId` travels in the action request.** The runner hands an executor the action, not its run
  (`OpsExecuteCall`; `runnerRails.ts` `callExecutor`). The planning playbook puts its run in, as
  `followups.open_case`'s input does (`followUpCaseAction.ts`, `runId`).
- **`fleetpal.open_work_order` is in `ACTION_REGISTRY`** (`fleetpalWriteActions()`), declared as follows:
  - `risk: money`, because it enters a vendor invoice amount and the spec has no delete for an invoice
    (`/v1/purchase-order-invoices/{id}`: get, put, patch only). The registry then requires an approval and caps the
    action at `confirm`.
  - `approval: user_confirm`.
  - `timeoutMs: 120_000`, the registry's maximum. The runner records `unknown` when it passes and does not cancel
    the call (`withTimeout`), so each request inside a write run is held to 15 s with at most one read retry.
- The adapter from W's DTO to `RepairOrderForFleetpal` is written in `orchestration/` once RW-W2 is on main, because
  `fleetpal` cannot import an export that does not exist yet.

## Blockers and open items

- **BLOCKED-ON lane W (fields lane F reads that W2's `RepairWorkOrderDto` does not carry):**
  - `bill.sha256` and `bill.documentSourceId`. Without them the file cannot be read or recognised, so every
    `fleetpal.open_work_order` for a bill stops at the attachment.
  - `priority`, `repair_priority_class` and `started`. They are on neither 0737 nor the DTO; FleetPal requires all
    three; production shows no single value to default to. Until they exist, every write stops with
    `order_missing_<field>`.
  - The FleetPal purchase-order, invoice and job ids. Not a correctness gap, because every step looks up first and
    the same id recorded twice is a no-op. Without them a resumed run repeats its look-ups.
- ~~For MAIN to rule (RW-W4): `user_confirm` or the 360 approval?~~ Ruled D-RW32 and D-RW41, built as ORC-K7 (PR 3165),
  applied below (2026-12-08).
- **BLOCKED-ON MAIN:**
  - `FleetpalClient` has no multipart send, and `client.ts` is outside lane F's files. Until it has one, an attach
    is refused before anything is sent.
  - The `opsExecutors` registry line, with W's adapter and a document-reading bill-bytes port.
  - Extending the FleetPal contract gate to request schemas.
  - `fleetpal.create_issue`: the plan's `can_wait` has no work order, but this build refuses one without an
    approved order. That needs a ruling.
  - A migration number for RW-F2b.
- **RW-F0 items (only a real call can tell):**
  - whether `updated_after` sees a row created a moment earlier (the work-order look-up depends on it);
  - whether the WORK_ORDER purchase order exists as soon as the work order is created;
  - the exact refusal shape for a role without write access.

## 2026-12-08 — rebased onto ORC-K7, approval proved by the executor (D-RW32, D-RW41)

Rebased onto origin/main `4adb0377f` (ORC-K7 merged, PR 3165). The rebase was clean.

- **Declaration:** `fleetpal.open_work_order` is `money` / `record_approval`, with
  `{ permission: "maintenance.approve_work_orders", where: "Shop › Open work orders" }`. The runner runs it in
  `confirm` without a desk hold, the desk answers 409, and the ceiling stays `confirm`.
- **The request carries `version`.** Lane W's playbook on main plans `{ repairWorkOrderId, version, runId }`
  (`orchestration/playbooks/repairWorkOrders/runtime.ts:59`). F1's strict request schema had no `version`, so it
  would have refused every action W plans. `version` is now required, and it is the approved version.
- **`write/approval.ts` `proveApproval`** runs before any FleetPal call and in Shadow's precheck. It refuses:
  - `order_not_approved: no approver recorded`;
  - `stale_version` — the order's version now, minus the plan's version, must equal the number of this run's own
    `fleetpal_recorded` events. Source: 0737 `act_on_repair_work_order`, where every act sets `version = version + 1`
    and inserts one `repair_work_order_events` row carrying `run_id`; the draft insert starts at version 1 with
    one event.
  - `approver_lacks_permission` — the approver's role in this org (`org`'s `lookupMemberRole`) under
    `effectivePermission` over `loadPermissionGrants`. This is the same resolver as the Approve route's
    `requireNamedPermission`. It fails closed, and the admin always holds the permission. `fleetpal -> org` is an
    allowed edge (`check-feature-boundaries.mjs`).
- **Result:** `done` names `approvedBy` and `approvedVersion`, and `opsExecutionOfFleetpalWrite` puts both on the
  `succeeded` result. `ops_actions.approved_by` is never written (D-RW41 §4).
- **0742 (MAIN, 2026-12-08: on staging):** `priority`, `repair_priority_class` and `started` reach F1 through
  `RepairOrderForFleetpal`, which already carries them. W's `RepairWorkOrderDto` on main (`c1bf0b9ad`) does not have
  them yet, so the RW-F1w adapter maps them once W's reader exports them. Until then every write stops with
  `order_missing_<field>`.
- **BLOCKED-ON lane W:** `RepairOrderPort.readApproval(orgId, id, runId) → { approvedBy, version, recordedByRun }`.
  W's DTO names the approver by label only, and `repair_work_order_events` is W's table, so the reader must be W's
  export.
- **Proofs:** `actions.test.ts` "the executor proves the 360 approval before FleetPal is reached (D-RW32, D-RW41)"
  (5 tests); `fleetpalWriteExecutor.test.ts` Shadow precheck `stale_version`, plus the registry test "is declared
  money-risk and record-approved on Shop › Open work orders, so it never runs in act and the desk never confirms it
  (D-RW41)". Mutation runs, each reverted: stale check off → 3 tests fail; permission check off → 1; a null approver
  allowed → 1.
