# RW-R1d — the stop-lamp and DVIR detectors wired, and roadrepair's policy door · 2026-12-08

Lane R (Chat 5, BLUE). REPAIR-WORKER-PLAN D-RW15, D-RW38, D-RW39. Waits on migration **0746** (RW-R1c, PR 3159)
being on staging: 0746 is what makes a person's close stand. Without it, a wired detector would reopen a closed
case for the same defect on every pass (RW-R1b log, BLOCKED-ON 1).

## What was built

- **The door's TypeScript (D-RW39)** is `openBreakdownAsPolicy(admin, orgId, policy, input)` in
  `apps/api/src/modules/roadrepair/breakdowns.ts`, exported by `modules/roadrepair/index.ts`.
  - It calls `open_breakdown_as_policy` and returns `{ id, created, recorded }`.
  - A SQLSTATE refusal (BD001/BD004) comes back as the module's `BreakdownFailure`, the way `openBreakdown` does it.
  - Its input type `BreakdownPolicyInput` is 0740's `p_input`.
- **The breakdown contract is widened (D-RW39)** in `packages/shared/src/roadRepair/breakdownContract.ts`:
  - `BreakdownOrigin` covers the office's origins, `driver_app`, and `DETECTOR_BREAKDOWN_ORIGINS`. The last is read
    from `repairsSignals.ts`, not restated.
  - `BreakdownSummary.openedByPolicy` is added.
  - `BreakdownEvent.kind` gains `signal`, and `BreakdownEvent.policy` is added.
  - The open request still takes the office's three origins only.
  - `readBreakdown` and `listBreakdowns` now read 0740's `opened_by_policy` and `breakdown_events.policy`. 0740 is
    on production (`origin/production`'s schema is 0741 since release v2026.12.08), so these reads are of columns
    that exist everywhere.
- **The detector** (`orchestration/playbooks/repairs/detector.ts`):
  - It takes the real door through `repairsDetectorReaders`.
  - A refusal for one signal is counted (`refused`) and the pass goes on. A fault, meaning anything that is not a
    SQLSTATE refusal, throws.
- **The wiring.** `orchestration/warningDesk.ts` gets `detectRepairCases(admin, orgId)`, which runs right after
  `detectTireRuns`:
  - It runs after the desk's own work and never fails the pass (a caught error is logged, and its result is null).
  - Its result goes into the job's stats as `repairCases`.
  - It adds no new scheduler: the pass has just collected the `lamp` and `dvir` warnings it reads.

**Ships off, three ways.**
1. No `repairs` playbook is declared until RW-R3, so no settings row can put it in `act`. With no row the mode is
   `watch` (`OPS_DEFAULT_MODE`), and below `act` the detector writes nothing.
2. `roadrepair` is off.
3. While off, the detector costs one settings read per org per pass.

## Facts verified, with their source

| Fact | Source |
|---|---|
| The warning desk pass runs every 5 min and already reads `lamp` and `dvir` warnings in it | `orchestration/warningDesk.ts` `WARNING_DESK_INTERVAL_MS`, `runWarningDesk` |
| The tire detector is the precedent: after the desk's work, try/catch, null on failure | `warningDesk.ts` `detectTireRuns` |
| `open_breakdown_as_policy` returns `{id, created, recorded}`; refusals are BD001/BD004 | `supabase/migrations/0740_*.sql` §3, `0746_*.sql` |
| The same source on a closed case returns that case `{created:false, recorded:false}` | `supabase/tests/breakdown-policy-door-v2.test.mjs` (23/23; 15/8 without 0746) |
| A scripted `{ error }` on the recorder's rpc passes through as a failed call | `apps/api/src/testing/supabaseRecorder.ts` `rpc` `settle` |
| No web code reads `openedFrom` or the event kind, so widening the unions breaks no screen | grep of `apps/` and `packages/`: only `roadrepair/breakdowns.ts` |
| DVIR signals carry no facts today (`facts: {}`); a lamp carries its codes | `packages/shared/src/ops/playbooks/repairsSignals.ts` `signalOfWarning` |

## Tests

- `repairs/detector.test.ts`, 17 tests. Six are new recorder tests through the real readers and the real door:
  - a stop lamp;
  - a truck DVIR;
  - a trailer DVIR (no truck named);
  - the 0746 "already on a case" answer counted as `unchanged`;
  - a BD001 refusal for one signal while the next still reaches the door;
  - a fault that throws.

  Each one that writes checks `expectOrgScoped` and the RPC's `p_org`.
- Mutation: with the refusal branch removed, the refusal test goes red (1 failed, 16 passed).
- `modules/roadrepair` tests are unchanged and green (36 in the two directories).
- `@silvicom/shared` and `@silvicom/api` typecheck clean.

## Outside §R's file list — named

`orchestration/warningDesk.ts` is not in §R's files. The RW-R1b log offered this wiring to MAIN ("For MAIN: the
wiring"), and MAIN's R1d instruction is "wire the stop-lamp + DVIR detectors". The change is the one function and
the result field shown above. If MAIN wants that line in its own PR, the rest of this PR stands without it.
