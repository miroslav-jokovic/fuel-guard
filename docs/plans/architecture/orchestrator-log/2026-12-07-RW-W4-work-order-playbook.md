# RW-W4 — the `repair_work_orders` playbook (lane W, Chat 1), 2026-12-07

Plan: `docs/plans/architecture/REPAIR-WORKER-PLAN.md` D-RW24; MAIN ruling D-RW31 (brief §W 2b). Built on RW-W2 (#3144,
merged af5db141e).

## Built

- **Declaration** `packages/shared/src/ops/playbooks/repairWorkOrders.ts`: `repair_work_orders`, version 1, a code rule
  with no worker. The subject is the 360 order (`vehicleSubjects: false`). It reads our own table, so it declares no
  fact with a freshness bound.
  - Gate: `draft` → hold `not_submitted`; `awaiting_approval` → hold `awaiting_approval`. Both are re-check holds every
    15 minutes and spend no attempt. `approved` → act.
  - Resolved: `in_fleetpal`, `completed` or a FleetPal id → `fixed`; `rejected`, `cancelled` or gone → `not_a_problem`.
  - One action, `fleetpal.open_work_order` (`FLEETPAL_OPEN_WORK_ORDER_ACTION`). Its request is
    `{ repairWorkOrderId, version, runId }`; lane F's executor reads the order itself and refuses unless it is still
    `approved`.
  - `recheckAfterMin` 15, `maxAttempts` 3 (then `attempts_exhausted`, a person's turn).
  - Limits: `perOrgPerDay` 100. ESTIMATE: production opened ~18 FleetPal work orders a day over 180 days.
- **Runtime and detector** `apps/api/src/orchestration/playbooks/repairWorkOrders/`.
  - `repairWorkOrdersRuntime(readOrder)`.
  - `startRepairWorkOrderRuns(store, orgId, orders)`: one run per order waiting or approved, through
    `startSourceRuns`. An order sent back to approval by a bigger bill (Q-RW13) gets a new run.
- **Reads** `apps/api/src/modules/maintenance/workOrders/playbookReads.ts`, exported from `modules/maintenance`.
  - `listRepairWorkOrdersToCarry`: waiting or approved, oldest first, at most 500.
  - `readRepairWorkOrderState`.
  - Both are org-scoped, and the test proves it with `expectOrgScoped`.
- No route enqueues anything. Approve may later call `startRun` to make it immediate, but the five-minute sweep is the
  guarantee, and maintenance importing the ops module would cross a module line for a saving of at most five minutes.

## Not wired: two lines for MAIN, together, after RW-F1

The runner refuses an action missing from `ACTION_REGISTRY` before it reads the mode (`runner.ts` `actOne`,
`undeclared_action`). So until lane F registers `fleetpal.open_work_order`, an approved order's run fails even in
Watch. The test "without lane F's registry entry an approved order's run fails undeclared_action, even in Shadow — why
the wiring waits for RW-F1" pins this.

A detector without its runtime starts runs the runner fails with `no_playbook`. `startSourceRuns` restarts a failed
run, up to five per order, on every pass. So the two lines below go in together:

1. `apps/api/src/orchestration/opsRegistry.ts`, in `opsPlaybooks`:
   `repairWorkOrdersRuntime((orgId, id) => readRepairWorkOrderState(admin, orgId, id)) as AnyPlaybookRuntime,`
2. The sweep, beside the tires detector in `orchestration/warningDesk.ts`'s five-minute pass:
   `startRepairWorkOrderRuns(store, orgId, await listRepairWorkOrdersToCarry(admin, orgId))`.
   Not the FleetPal sweep: it is hourly and off unless `FLEETPAL_SYNC_ENABLED`.

**Lane F's risk class decides who approves twice.** `effectiveMode` caps a `money` or `irreversible` action at
`confirm`, which would ask a person on the ops desk to approve again what a holder of
`maintenance.approve_work_orders` already approved. W4's tests stand in a `reversible`, approval-`none` declaration.
RW-F1 should say which it is and why.

## Open, with MAIN (raised 2026-12-07)

1. **The approvers' case needs a migration.** `follow_ups` refuses a case about a 360 work order: 0695's `source_kind`
   and `subject_kind` checks do not list it.
   - My recommendation: source kind `repair_work_order` and subject kind `work_order`, keyed by the order id, so each
     order gets one case.
   - Then the gate opens the case while the order waits, through `followups.open_case`, as an approval-`none` action.
2. **Nothing closes a playbook's case when its run resolves.** `act_on_follow_up_as_policy` is called only to re-open
   (`followups/cases.ts`) and to escalate (`followups/escalation.ts`). Tires and idling have the same gap.
   - My recommendation: lane C adds close-on-resolve to the engine once.
3. **The ladder** (`escalation: []`) arrives with the case: it climbs a case, and none is opened yet.

## Gates

- Playbook and engine tests: 9/9. Reads test: 2/2. Shared ops suite: 328/328.
- API and shared typecheck pass.
- `lint:boundaries`, `lint:comment-claims`, `lint:filesize`, `lint:funcsize`, `lint:agent-fixtures`,
  `lint:table-access`, `lint:table-modules`, `lint:ops-registry` and `lint:capabilities` pass.
