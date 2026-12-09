# RW-B4 — the `repair_bills` worker (lane B, Chat 3)

Date: 2026-12-09 · Rulings: D-RW49 (case subject), D-RW50 (lane W's draft action), D-RW52 (QB4-1), D-RW53 (QB4-2)
· Migration: none

## What was built

- **The card** `packages/shared/src/ops/playbooks/repairBills.ts`: key `repair_bills`. The subject is a bills-ledger
  row (`repair_bill_mails`, 0743), with `vehicleSubjects: false`. There is one recheck hold, `bill_being_read`, and
  one action, `followups.open_case`. Limits: 100 a day per org, about 14× the plan's measured ~7 bills a working day.
- **The runtime** `apps/api/src/orchestration/playbooks/repairBills/`:
  - `gather`: the ledger row → the newest `repair_bill` read of its bytes (`readOfBytes`) → the matcher
    (`matchBill` over live `billMatchSources`) → `decideRepairBill` → the case subject.
  - `plan`: one `hand_off` step through `followups.open_case`.
  - **The ledger settles from the run's own record.** When this run's `followups.open_case` action is `succeeded`
    in `ops_actions`, through the new ops reader `readRunSucceededSteps`, `gather` settles the row `handed_off`
    with its reason, and the run resolves GREEN.
  - The case's table cannot answer that question: a second bill on the same truck attaches to the case and
    re-stamps its run. A Shadow run completes no action, so it settles nothing. The test proves it, and
    mutating the guard fails five tests.
- **The decision** `decide.ts` is pure, and every outcome is a hand-off (D-RW52/53). It checks, in order:
  1. `not_a_bill` (estimate or quote);
  2. `credit` (Q-RW9);
  3. `invoice_already_in_fleetpal` / `file_already_settled`;
  4. the matcher's own reason;
  5. `does_not_add_up` / `cannot_tell_if_it_adds_up`;
  6. last, an exact match, which becomes `fleetpal_wo_without_360_order`.

  A read that failed is `read_failed`; one not finished within 24 h is `read_never_finished`.
- **The case subject (D-RW49):** when the matcher found a unit and the unit links to a truck or trailer with a
  Samsara id, the case goes on that truck or trailer (`billUnitSubject`). Otherwise it goes on `repair_bill`,
  keyed by the ledger id and named "vendor #invoice" or the file name. `source` is null, because 0695's source
  kinds name live signals and a bill is not one.
- **The detector** `sweepRepairBills(admin, store, orgIds)` starts one run per open ledger row, with at most 3 runs
  per bill. One org's failure is logged and the pass goes on.
- **fleetpal:** `billLedger.ts` (reads, plus the one settle, from `received`/`failed` only, with a second settle
  answering `already_settled`) and `billUnitSubject.ts`.
- **ops:** `readRunSucceededSteps`, exported.

## Wiring for MAIN (nothing here is called until these land together)

```ts
// orchestration/opsRegistry.ts — opsPlaybooks(env), beside the tires:
repairBillsRuntime(repairBillsDeps(admin)) as AnyPlaybookRuntime,   // RW-B4: Shadow by default (no settings row)

// the five-minute pass (warningDesk.ts's, or the bills intake's) — D-RW48's org list:
await sweepRepairBills(admin, supabaseOpsStore(admin), await orgsWithRepairBillsMailbox(admin));

// D-RW35, for lane F's file-attach executor in opsExecutors(env):
readBillBytes: (orgId, documentSourceId) => readBillBytes(getSupabaseAdmin(env), orgId, documentSourceId),
```

`orgsWithRepairBillsMailbox` does not exist yet. broker-mail exports no reader of `mail_gateway_list`'s
`repair_bills` purpose (0738), and B3's intake scheduler takes the same list as its `orgsOn` dependency. Lane M
owns that export (see the open item).

## Replay

- **0 drafts in this version, so 0 wrong fields on drafts. The gate is met only because nothing is drafted.** It
  has teeth in the draft follow-up.
- `matchReplay.ts` now also runs each match through `decideRepairBill` and prints a `decisions` tally.
- **Not re-run here.** The private saved reads (`.local/repair-bills/scores.private.json`) are no longer on this
  machine, and rebuilding them means 304 model reads.
- On RW-B2's numbers (301 bills), the tally must come out as follows. The 148 exact matches become
  `fleetpal_wo_without_360_order`, unless a credit, estimate or arithmetic check catches one first. The 153 matcher
  hand-offs keep their reasons. Hand-offs today: 301 of 301. Under D-RW52, the 148 are drafts once lane W and
  lane F land.

## Tests

- `repairBills.test.ts`, 16 tests:
  - the decision's every branch;
  - Shadow writes nothing (no case, no settled bill, no action row);
  - Act raises one case on the truck, settles the ledger with its reason and resolves GREEN;
  - the bill-subject fallbacks;
  - the read wait and its 24 h limit;
  - off starts nothing;
  - the shipped `ACTION_REGISTRY`;
  - the detector pass.
- `billLedger.test.ts`, 8 tests: org scoping on every read and the write, the settle's guard, the unit → subject
  read, and the ops reader.

## Open items

1. **Lane M:** export a reader of the orgs with a `repair_bills` mailbox (0738's purposes) for D-RW48. Until it
   exists, MAIN can pass the bills intake's `orgsOn` list.
2. **Follow-up step (after lane W's PR for D-RW52/53 is on main):**
   - plan `maintenance.draft_repair_work_order`, carrying `fleetpalWorkOrderId` / `fleetpalPurchaseOrderId`;
   - plan `maintenance.attach_repair_bill` through W's reader of approved orders;
   - settle `drafted` / `attached` from the run's own record, the same way.
   - Its replay scores the drafts' fields against the corpus answers.
3. **The desk shows no reason.** `followups.open_case` carries no free text, so the person sees "Automatic check ·
   repair bills" on the truck. The reason is on the ledger row and in the run's stored facts. Rendering the
   `repair_bill` subject (a label and a link to the bill) is lane B's leave (D-RW49), not done here.
