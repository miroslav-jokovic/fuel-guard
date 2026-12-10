# RW-F · F#3 — one pre-write check, asked by Shadow and by the write (lane F)

**Ruling:** MAIN's audit rulings 2026-12-09, lane F item 2: "F#3 one pre-write check used by precheck AND live run".

## What was wrong (measured on origin/main ac49693a2)

Shadow's precheck for the order-written actions (`orchestration/fleetpalWriteExecutor.ts:49-59`) asked only:
- the request
- the order's status
- the approval proof
- the org's key

The live write also stopped, in 360's own data, on:
- a missing priority, repair class, start, work place or store (`steps.ts:101-106`)
- no unit, a unit FleetPal does not hold, two FleetPal units for one truck, or not exactly one shop (`targets.ts:28-44`)
- a job line without its component or words (`steps.ts:147-150`)
- a bill on an own-shop order (`steps.ts:209`)
- a bill whose file is gone (`steps.ts:245`)
- for the issue: no words, component, priority or single unit (`issue.ts:80-84`)

So Shadow counted `would_act` where `on` refuses, against D-ORC110: Shadow measures `on`'s policy.

## What changes

- `fleetpal/write/preflight.ts` (new): `preflightFleetpalWrite(deps, orgId, order, action, lineIndex)` returns the first refusal in 360's data, or null. It holds every per-action refusal that used to sit in `runFleetpalWrite`'s switch (`create_job needs lineIndex`, `own_shop_has_no_purchase_order`, `order_has_no_bill`). It asks only what the action still has to write: a recorded work order needs no unit, shop or field check, and a line with its job recorded needs no component. A failed read throws; it is not a refusal (F#4 handles those).
- `orderFieldsStop` and `jobLineStop` are shared by the check and the steps, so the words cannot drift.
- `actions.ts`: `gateFleetpalWrite` holds parse, order, status, approval proof and pre-write check. `runFleetpalWrite` asks it, then the key, then writes.
- `issue.ts`: `gateFleetpalIssue` now also refuses a case with no words, component or priority, or without exactly one FleetPal unit, and hands that unit to the write.
- `fleetpalWriteExecutor.ts`: both prechecks are the gate plus the key, nothing else.

## Cost

For a billed order whose composite is still open, Shadow's precheck reads the bill's bytes once per cycle (`readBillBytes`, sha-checked). That is the only way the check covers the file the write will send. It stops once the order is `completed`.

## Tests

`orchestration/fleetpalWriteExecutor.test.ts`:
- eight table cases: Shadow refuses each of the above exactly as `runFleetpalWrite` does;
- a recorded work order asks no unit, shop or fields again;
- the issue precheck refuses missing words, component and priority, and no single unit.

`actions.test.ts`'s org-scope test now compares the set of tables read, since the gate and the step both read the unit and the shop (same org filter).
