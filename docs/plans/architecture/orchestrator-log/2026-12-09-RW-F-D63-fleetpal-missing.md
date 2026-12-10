# RW-F · D-RW63 — `fleetpalMissing`: what FleetPal still lacks for one 360 order (lane F)

**Ruling:** D-RW63 (MAIN, audit rulings 2026-12-09): `repair_work_orders` is done only when FleetPal holds everything
the order needs. Lane F adds the pure list to shared; lane W's playbook resolves `fixed` only when it is empty and
plans `fleetpal.open_work_order` for `approved` AND `in_fleetpal` orders while anything is in it.

## What was wrong (audit F#1 / W#1, measured on origin/main ac49693a2)

`repairWorkOrdersResolved` (`packages/shared/src/ops/playbooks/repairWorkOrders.ts:60-63`) returns `fixed` as soon as
`fleetpalWorkOrderId` is set, and `plan` (`playbooks/repairWorkOrders/runtime.ts:52`) plans only for `approved`.
0752 lets a draft carry the office's work order id (`:329` coalesce, same column), a bill can be attached to an
`in_fleetpal` order (`0752:219`), and a run can stop after recording its work order (`no_work_order_po`, an
unconfirmed job or invoice). Each of the three resolved green with its bill never in FleetPal.

## What this step adds

`fleetpalMissing(order: FleetpalProgress): FleetpalMissingItem[]` in `packages/shared/src/fleetpalWriteContract.ts`,
pure. It reads only what 360 records of each step (0737's columns, as lane W's reader exposes them):

| item | missing when |
|---|---|
| `work_order` | no `fleetpal_work_order_id` |
| `job_line_<n>` | `fleetpal_job_ids` has no key for line n − 1 |
| `purchase_order` | `work_place = vendor` and no `fleetpal_purchase_order_id` |
| `invoice` | a bill and no `fleetpal_invoice_id` |
| `bill_file`, `completion` | a bill and the order is not `completed` |

**Why the file has no fact of its own:** FleetPal returns no attachment id (`POInvoice.attachments` is read-only,
`Attachment` "never written through this API", spec 2026-11-18), so 360 cannot record one. The composite attaches
the file before it completes (`fleetpal/write/actions.ts` `open_work_order`), and lane F's next step records
`completed` on the 360 order only after FleetPal has the completion (F#5) — so `completed` implies the file.

## Not in this step

- Recording `completed` on the 360 order (F#5): needs a lane-W export for the run's `completed` act
  (`act_on_repair_work_order` `completed`, `0752:225`) and its adapter line in `fleetpalWritePorts.ts` (MAIN).
- Lane W's `resolved` / `plan` change and its reader filling `FleetpalProgress`.

## Tests

`packages/shared/src/fleetpalMissing.test.ts`, 7 cases: nothing in FleetPal; an office's work order stored at draft
is not done; a bill after the work order; invoice recorded but not completed; completed lacks nothing; own-shop
without a bill is done after work order + jobs; a run stopped after one job line names the other.
