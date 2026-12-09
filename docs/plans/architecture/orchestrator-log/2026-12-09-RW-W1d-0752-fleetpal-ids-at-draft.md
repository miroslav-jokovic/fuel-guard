# RW-W1d — migration 0752: FleetPal ids at draft, one live order per FleetPal work order (D-RW52, D-RW53)

Lane W (Chat 1 BLACK), 2026-12-09. Migration 0752 (was 0749, renumbered by MAIN, D-RW58). Migration-only PR; MAIN merges.

## What was asked

MAIN ruled lane B's QB4-1/QB4-2: `draft_repair_work_order` accepts optional `fleetpal_work_order_id` /
`fleetpal_purchase_order_id` (non-empty text, stored at draft); a partial unique index makes one 360 order per
`(org_id, fleetpal_work_order_id)` while not rejected or cancelled. Matrix: ids stored; a second live draft on the
same FleetPal WO refused; a rejected one frees it; blank refused. Regenerate `schema.generated.sql`.

## What was built

- `supabase/migrations/0752_repair_work_order_fleetpal_ids_at_draft.sql`:
  - `uq_repair_work_orders_live_fleetpal_wo` (same release rule as 0737's `uq_repair_work_orders_live_bill`);
  - `repair_wo_fleetpal_id(p_in, p_key)`: absent or JSON null → null; non-empty string → trimmed; blank, number
    or object → RW004. Revoked from anon and authenticated;
  - `draft_repair_work_order` = 0742's body plus the two ids, a pre-check raising RW007 `duplicate` for a live
    order on the same FleetPal WO (after the same-bill land-on, which is unchanged), and the exception handler
    telling the two unique indexes apart by `constraint_name`;
  - `act_on_repair_work_order` = 0742's body; only the exception handler changes. Reason: 0742 mapped every
    unique_violation to "this bill is already on another open work order", which would mislabel a
    `fleetpal_recorded` that hits the new index. The bodies were generated from 0742 by exact-match
    replacements (each asserted to occur once), so nothing else moved.
- Production check (read-only `supabase db query --linked`, 2026-12-09): 0 `repair_work_orders` rows, 0 with a
  FleetPal work order id — the index builds. Staging not measured (no read path from here).

## Matrix (`supabase/tests/repair-work-orders.test.mjs` §8, 119 assertions, all pass)

Stores both ids trimmed and in the drafted event; second live draft refused RW007 naming the id; another org may
hold the same id; a purchase order id alone may repeat; empty, blank, blank PO and numeric ids refused RW004;
JSON null = not known; a rejected order frees the id; `fleetpal_recorded` of a held id refused RW007 worded as
FleetPal's, leaving no id and no event; the schema refuses a second live row around the functions (23505); anon
and authenticated cannot call `repair_wo_fleetpal_id`.

Mutations: removing the act handler's branch → 1 fail; removing the index → 3 fail; removing the draft
pre-check → still 0 fail (index + handler refuse — the race path works). All restored.

## For MAIN (not decided here)

1. An APPROVED order carrying a FleetPal work order id cannot be cancelled (0742's rule). With an id stored at
   draft this applies from approval on. Recommend keep: the work order exists in FleetPal, so cancelling only
   in 360 would leave FleetPal open.
2. A `completed` order still holds its FleetPal work order id under the index (only rejected/cancelled release
   it), as ruled. Recommend keep: a closed FleetPal work order is not reopened by a new 360 draft.
