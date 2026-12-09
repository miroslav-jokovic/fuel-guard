# RW-W5 — the `maintenance.draft_repair_work_order` action (lane W, Chat 1 BLACK) · 2026-12-09

Plan: `REPAIR-WORKER-PLAN.md`; MAIN ruling D-RW50 (brief, 2026-12-09 01:00Z). Lane B's `repair_bills` playbook and
lane R's RW-R4 (`shop_now`) both plan this action. The step id RW-W5 is this lane's name for D-RW50's work.

## Built

- **Contract** `packages/shared/src/repairWorkOrderDraftAction.ts`, `followUpCaseAction.ts`'s shape:
  - `maintenance.draft_repair_work_order`: `reversible`, approval `none`, `idempotency: required`, a 15 s timeout,
    audit action `repair_work_order.drafted`, section `maintenance`.
  - Its input is `repairWorkOrderDraftSchema`'s shape, including D-RW33's three FleetPal proposals, plus the `runId`
    that drafts it. `source` is narrowed to `bill | case`, because a person's draft is never a run's (0737, RW003).
  - Registered with one additive line in `ACTION_REGISTRY` (`capabilities/index.ts`). `buildActionRegistry` refuses a
    duplicate key.
- **Executor** `apps/api/src/orchestration/repairWorkOrderDraftExecutor.ts` → `draftRepairWorkOrderExecutor(admin)`,
  beside `notifyDriverExecutor.ts`: `maintenance -> ops` is not a module edge, so the executor composes the two in
  orchestration/.
  - An invalid request → `failed` before any query.
  - A refusal from `draftRepairWorkOrder` (0737's RW001–RW007, or the store check) → `failed` naming it. Nothing was
    written, and a retry fails the same way.
  - A thrown fault → `unknown` (D-ORC15).
  - Success → `{ repairWorkOrderId, created, status, version, idempotencyKey }`.
- **One live order per breakdown case** (D-RW50) is enforced in `draftRepairWorkOrder` itself, the one door. Every
  drafter is held to it, not only this action.
  - Live means every status but `rejected` and `cancelled`, derived from `REPAIR_WORK_ORDER_STATUSES`, the same
    release rule as 0737's bill index.
  - A second draft answers the live order with `created: false` and writes nothing.
  - A bill's draft that names a case with an order lands on that order too. The bills worker then attaches the bill
    instead of opening a second order.
  - The second bill is 0737's own dedupe, which gives the same answer.

## Why a duplicate is `succeeded` / `created: false`, not `failed`

D-RW50 says the action "refuses a second draft". No second row is ever written. The run's outcome is the open choice:

- `failed` would turn the run red, spend attempts retrying an input that can only answer the same, and show a person
  a fault that is the dedupe working.
- `succeeded` with `created: false` names the order the playbook wanted. It is also what 0737 already answers for a
  bill (D-RW3).

The engine's hold reasons (`OPS_EXECUTION_HOLDS = ["opted_out"]`) are lane M's and the engine's, so adding a
`duplicate` hold is not this lane's to do. **Open for MAIN** (item 3).

## Tests

- `repairWorkOrderDraftExecutor.test.ts`, 10 tests:
  - the registry entry;
  - a person's source refused by the contract;
  - a draft as the run with the proposal passed through;
  - a second draft for the same case writes nothing (mutation-checked: removing the check fails it);
  - rejected and cancelled orders release the case;
  - another carrier's order does not count;
  - the same bill answers `created: false`;
  - contract refusal, database refusal and a fault each map to the right outcome;
  - `expectOrgScoped` holds on every query.
- `routes.test.ts`'s 25 tests still pass. The shared capability tests pass: 38.

## The line for MAIN (`apps/api/src/orchestration/opsRegistry.ts`, `opsExecutors`)

```ts
"maintenance.draft_repair_work_order": draftRepairWorkOrderExecutor(getSupabaseAdmin(env)), // RW-W5 (D-RW50): lanes B and R draft 360 work orders
```

with `import { draftRepairWorkOrderExecutor } from "./repairWorkOrderDraftExecutor.js";`.

## Open, with MAIN

1. **A breakdown has no unique index.** The executor reads before it inserts, so two playbooks drafting one case at
   the same instant could both pass. The runner keeps one run per subject, which leaves two different playbooks on
   one case, such as R's `shop_now` and B's bill for the same case, in the same few milliseconds.
   - Candidates: (a) leave it; (b) a partial unique index `(org_id, breakdown_id) where status not in
     ('rejected','cancelled')` with 0737's `unique_violation` → land-on-live handler.
   - Recommendation (b). It needs a migration number from MAIN.
2. **Lane B has no door to attach a bill to an existing order.** 0737's `bill_attached` takes a run, but
   `modules/maintenance` exports no function for it. Recommendation: lane W adds `attachRepairBill(admin, orgId,
   runId, id, bill)`, and a `maintenance.attach_repair_bill` action if B must plan it. This needs MAIN's word on
   whether B plans it as an action.
3. **A duplicate's run outcome** — see above. Recommendation: keep `succeeded` / `created: false`.
