# RW-W9 · migration 0754 — an order FleetPal holds stays in step; one live order per breakdown case

Lane W (Chat 1 BLACK), 2026-12-09. MAIN's audit rulings for lane W (migration 0754 reserved): refuse reject and edit
on an order holding a FleetPal WO id; allow `fleetpal_recorded` in `awaiting_approval` after a prior approval (W#10);
a partial unique index on (org_id, breakdown_id) for live statuses (W#8); matrix cases for the send-back from
`in_fleetpal` (W#3).

## What was built

- `uq_repair_work_orders_live_breakdown` (org_id, breakdown_id) where the order is not rejected or cancelled.
- `draft_repair_work_order` = 0752's + a breakdown pre-check that lands a second draft of a case on its live order, and
  the same landing in the `unique_violation` handler (constraint named by `get stacked diagnostics`).
- `act_on_repair_work_order` = 0752's + `edited`, `rejected` and `cancelled` refused (RW003) on an order that holds a
  FleetPal work order id AND was approved before (`approved_at` set), + `fleetpal_recorded` accepted in
  `awaiting_approval` after a prior approval (the status stays waiting).
- Matrix §9 (17 new assertions; 136 pass). Section 7's case draft moved to its own case (CASE2): with one live order
  per case it would otherwise land on §5's order.

## Two readings of the ruling, stated for MAIN

1. **"Holding a FleetPal WO id" is read as "holding one AND approved before".** Since 0752 a bill's draft may carry
   the work order a shop opened in FleetPal itself (D-RW52). Its approver must still edit it (0742's three fields are
   set through `edited`), and 0752's matrix rejects one ("a rejected order frees its FleetPal work order"). Refusing on
   the id alone would break both. An order approved before with an id is exactly the one 360 put in FleetPal or the
   one a bill sent back from it.
2. **Cancel is refused too, not only reject and edit.** Found by the first run of the new matrix: 0737 allows
   `cancelled` from `awaiting_approval`, so a sent-back order holding its FleetPal work order could be cancelled —
   the same hole as reject (FleetPal left open, its work order freed for a second live order).

## Verification

- Matrix: `node supabase/tests/repair-work-orders.test.mjs` → `RESULT: 136 passed, 0 failed`.
- Mutations (each run, then restored): refusal removed → the matrix stops at the first act it no longer refuses;
  `fleetpal_recorded` after a send-back removed → stops the same way; index not unique → 2 failed. Removing the
  breakdown pre-check alone still passes — the index's handler lands the second draft, by design (the pre-check
  answers without a failed insert; PGlite's one connection cannot race two drafts).
- `check-migration-versions` ok (727), `check-migration-ordering` ok, `schema.generated.sql` regenerated (one index).
- Production, read-only 2026-12-09: 0 `repair_work_orders` rows, 0 live with a case — the unique index builds.

## Left open (not in this migration)

- An approver who disagrees with a bill that sent an in-FleetPal order back can now only approve it. Disputing a bill
  (a "bill refused" act that releases the bill and returns the order to `in_fleetpal`) is not ruled.
- `repairWorkOrders.ts`'s read-then-insert `liveOrderForBreakdown` is now redundant; the code PRs remove it.
