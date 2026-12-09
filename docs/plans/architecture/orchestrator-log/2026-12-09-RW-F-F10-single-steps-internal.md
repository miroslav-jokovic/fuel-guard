# RW-F · F#10 — the six single FleetPal writes are steps, not actions (lane F)

**Ruling:** MAIN's audit rulings 2026-12-09, lane F item 5: "F#10 make the six single-step names internal (drop them from FLEETPAL_WRITE_ACTIONS)".

## Why

`FLEETPAL_WRITE_ACTIONS` named eight actions, and the executors answered seven, but only `fleetpal.open_work_order` and `fleetpal.create_issue` were declared in `ACTION_REGISTRY`. A grep on origin/main ac49693a2 found nothing that plans any of the other six:
- `create_work_order`
- `create_job`
- `create_purchase_order`
- `create_invoice`
- `attach_invoice_file`
- `complete_work_order`

Each one was a second, partial way into FleetPal that a future planner could pick up without the composite's order of steps.

## What changes

- `packages/shared/src/fleetpalWriteContract.ts`:
  - `FLEETPAL_WRITE_ACTIONS = ["fleetpal.open_work_order", "fleetpal.create_issue"]`; `FLEETPAL_ORDER_WRITE_ACTIONS` is the composite alone.
  - `lineIndex` (which only `create_job` read) leaves the request schema, so a request naming one job line is refused `bad_request`.
- `fleetpal/write/actions.ts`: the switch answers only the composite. `gateFleetpalWrite` takes no action.
- `fleetpal/write/preflight.ts`: the per-action refusals are gone; it checks what the composite still has to write.
- The steps (`steps.ts`) are unchanged: they remain the composite's internals.

## Noted for lane R and MAIN

REPAIR-WORKER-PLAN's RW-R4 row (line 897) still says `shop_now` → `fleetpal.create_work_order` at a store. Under D-RW24 that is a 360 order drafted and approved, then `fleetpal.open_work_order`. The plan row is MAIN's to edit.

## Tests

- `actions.test.ts`: the tests that drove a single step now stop the composite with a refused POST at the step they need (`refuseAt`), then resume.
- New: "the six single writes are not actions".
- `fleetpalWriteExecutor.test.ts`: the composite is the only order action.
- Results: 1116 api tests (fleetpal plus orchestration), 7279 shared tests, and the api and shared typechecks pass.
