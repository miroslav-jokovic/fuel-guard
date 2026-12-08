# RW-W2 — approving 360 repair work orders (lane W, Chat 1), 2026-12-07

Plan: `docs/plans/architecture/REPAIR-WORKER-PLAN.md` D-RW24, D-RW25. Built on migration 0737 (RW-W1, on staging
18:46Z per MAIN).

## Built

- **Permission** `maintenance.approve_work_orders` in `EDITABLE_PERMISSIONS` (`packages/shared/src/rolePermissions.ts`),
  shipped to `rolesThatManage("maintenance").filter(isEditableRole)` — derived, `roster.home_time`'s pattern. No
  migration: 0564's CHECK on `org_role_permissions.permission` is a shape (`^[a-z][a-z_]{1,40}\.[a-z][a-z_]{1,60}$`),
  not a list.
- **Contract** `packages/shared/src/repairWorkOrderContract.ts`: statuses, draft/edit/approve/reject schemas, the DTO,
  `repairWorkOrderAskedAmount` (the figure approval approves: 0737's `greatest(estimate, bill_amount)`).
- **API** `apps/api/src/modules/maintenance/workOrders/`: `GET /api/maintenance/repair-work-orders` (`maintenance:
  view`); `PATCH /:id`, `POST /:id/approve`, `POST /:id/reject` behind `requireNamedPermission`. Each act audited
  (`repair_work_order.approved|rejected|edited`). 0737's SQLSTATEs become refusals: RW001→404, RW004→422, the rest 409.
  Mounted at `/repair-work-orders` because `/work-orders` is FleetPal's open list (`shopSummary.ts`).
- **Vendor store check** in the API through `readRepairVendorLocations` (D-ARC3 forbids 0737 reading the raw table).
  Unknown or archived store → 422. Repair stores only is right: production, last 180 days, every `WORK_ORDER`
  purchase order (3,292 at 1,446 stores) is at a `REPAIR_SERVICES` store; the 55 parts-only stores carry only
  STANDARD (800) and CREDIT (39) purchase orders (`fleetpal_purchase_orders` × `fleetpal_vendor_locations`, read-only).
- **Page**: the existing Open work orders tab (`ShopWorkOrdersPanel.vue`) gains `RepairApprovalsSection` on top — a
  queue of rows in one card (not a second `DataTable`: contract §9 rule 9, one table per tab), hidden when nothing
  waits. Each opens `RepairWorkOrderDrawer` (`?rwo=`): facts, lines, Approve (confirm names the amount), Edit (lines'
  words and amounts, estimate), Reject (reason required). A bill above an earlier approval shows both figures
  (Q-RW13), `warning` tone.
- **Exports for other lanes** (`modules/maintenance/index.ts`):
  - `draftRepairWorkOrder(admin, orgId, by: { runId } | { userId }, input: RepairWorkOrderDraftInput)` →
    `{ id, created, status, version } | RepairWorkOrderRefusal` — lanes B, R.
  - `recordFleetpalIds(admin, orgId, runId, workOrderId, { workOrderId?, purchaseOrderId?, invoiceId?, jobIds? })`
    → `{ id, status, version } | RepairWorkOrderRefusal` — lane F; reads the version itself, retries once on conflict.
  - `getRepairWorkOrder(admin, orgId, id)` → `RepairWorkOrderDto | null` — lane F reads before writing.

## Not built — moved to RW-W4 by MAIN's ruling D-RW31 (2026-12-07)

"Approve enqueues `fleetpal.open_work_order` by name" and "bell + desk row for approvers through `followups.open_case`"
have no door in the engine today:

- An action runs only as a planned step of a registered playbook. A run whose playbook is not loaded is settled
  **failed** `no_playbook` (`apps/api/src/modules/ops/runner.ts:128`), not held.
- An action not in `ACTION_REGISTRY` fails `undeclared_action` (`runner.ts:273`); `fleetpal.open_work_order` is not
  in it yet (lane F's contract).
- Held `no_executor` (`runner.ts:330`) needs a loaded playbook, the registry entry, and a mode above Watch; in Watch
  it records `would_act` with `wouldStop: no_executor` (`runnerRails.ts:209`); Off skips.
- `followups.open_case`'s playbook input needs a playbook key and run id (`followUpCaseAction.ts`).

Recommendation sent to MAIN: one `repair_work_orders` playbook, subject = the 360 order — opens the approvers' case
while `awaiting_approval`, plans `fleetpal.open_work_order` once `approved` with no FleetPal id, and its detector
sweeps approved-without-FleetPal-id orders so no approval is lost. Approve/submit call `startRun` for the subject.

MAIN accepted it as D-RW31: RW-W2 ships with no enqueue (Approve and Reject only move the 360 order and write its
event); the playbook, the approvers' case and the FleetPal hand-off are RW-W4 (`claude/rw-w4-work-order-playbook`).

## Open for later

- Component labels: a line's VMRS component shows nowhere on the page (TMC words are fetched live per org via
  `describeComponents`; not wired here). The drawer keeps each line's component as drafted.
- Changing the store or a line's component from the drawer needs FleetPal's store search and VMRS catalogue; a wrong
  store is a Reject with the reason until then.
- Per-person grants ("a person we assign") are RW-W3.

## Gates

API route test 17/17; web words test 3/3; e2e-apply `repairWorkOrders.spec.ts` 7/7 (desk 1440, phone 390); api and
web typecheck clean; `lint:ui-adoption`, `lint:tokens`, `lint:boundaries`, `lint:filesize`, `lint:funcsize`,
`lint:comment-claims` green.
