# RW-W8 — draft carries FleetPal ids; attach a bill; lane B's store reader (D-RW52, D-RW53)

Lane W (Chat 1 BLACK), 2026-12-09. No migration (uses 0752, on staging since 15:51Z per MAIN).

## What was asked

MAIN, after "0752 on staging": one TS PR —
1. the draft contract and executor carry `fleetpalWorkOrderId` / `fleetpalPurchaseOrderId` (D-RW52);
2. export `attachRepairBill` over 0737's `bill_attached` act, plus capability `maintenance.attach_repair_bill`
   (approval none, idempotent on sha256), contract and executor beside the draft one (D-RW53);
3. export an org-scoped reader of a unit's approved / in_fleetpal orders at a FleetPal store for lane B's matcher.
Executor lines in the PR body; MAIN wires them in RW-F1w.

## What was built

- `repairWorkOrderDraftSchema` gains `fleetpalWorkOrderId`, `fleetpalPurchaseOrderId` (trimmed, 1–100, nullable,
  default null) — so the action input gains them too (it spreads the shape). `draftRepairWorkOrder` sends them as
  0752's `p_input` keys `fleetpal_work_order_id` / `fleetpal_purchase_order_id`; null = not known (0752's rule).
  A second live order on the same FleetPal WO comes back RW007 → `failed` `duplicate` from the executor.
- `attachRepairBill(admin, orgId, runId, id, bill)` in `repairWorkOrders.ts`: reads `id, status, version,
  bill_sha256` org-scoped; the same sha256 already on the order → `attached: false`, no act; else
  `act_on_repair_work_order(..., 'bill_attached', payload)` as the run, one retry on RW002. Payload keys checked
  against 0742's `bill_attached` branch and `repair_wo_check_bill` (0737 line 312: invoice_number, invoice_date,
  amount, sha256, document_source_id).
- `packages/shared/src/repairWorkOrderAttachBillAction.ts`: `attachRepairBillAction` (reversible, approval none,
  idempotency required, 15 s, audit `repair_work_order.bill_attached`, section maintenance); registered through
  `repairWorkOrderActions()`; exported from shared's index.
- `apps/api/src/orchestration/repairWorkOrderAttachBillExecutor.ts`: invalid → failed; refusal → failed
  `"maintenance.attach_repair_bill: <code>: <msg>"`; throw → unknown; success → `{repairWorkOrderId, attached,
  status, version, idempotencyKey}`.
- `workOrders/billMatchReads.ts`: `listRepairOrdersForBillMatch(admin, orgId, unit, fleetpalVendorLocationId)` —
  `work_place = vendor`, that store, that unit, status in (approved, in_fleetpal), oldest approval first, limit 50.
  Answers version, approved amount and time, the bill's sha256, both FleetPal ids and each line's component.

## Checks

- Targeted vitest: 52 pass (attach executor 10, draft executor +4, reader 2, routes, opsRegistry); shared
  capabilities 25 pass.
- Mutations: dropping the same-sha256 short-circuit fails the idempotence test; dropping the store filter fails
  the reader test. Both restored.

## For MAIN

- The `opsExecutors` lines are in the PR body.
- Lane B's matcher: an order with `billSha256` set takes no second bill (0737 RW003) — the matcher should skip it.
