# RW-R1t — the tire workers' hand-offs open the unit's breakdown case · 2026-12-08

Lane R (Chat 5, BLUE). REPAIR-WORKER-PLAN D-RW42, D-RW43, D-RW44. This step depends on:
- 0746 being on staging (MAIN, run 48194748574);
- `tireHandoff.ts` being merged (tire chat: PR 3152, and PR 3170 for the fifth kind);
- RW-R1d's door, `openBreakdownAsPolicy` (PR 3179).

## What was built

- `apps/api/src/orchestration/playbooks/repairs/tireDetector.ts`, `detectTireHandoffs(deps, orgId, now)`:
  - **Reads**, through the owners' exported readers only. It never names a tire table:
    - samsara `readTireSignals` for the open `flat`, `air_loss` and `dead_sensor` episodes;
    - samsara `readTrailerAirStandings` for every trailer's 14-day standing;
    - the tire playbook's `readTruckTireJobs` for each truck's FleetPal tire jobs. These are read only when an open
      dead sensor exists, from `TIRE_DEAD_AFTER_JOB_MS` before the earliest one.
  - **Decides nothing about tires.** It calls the tire chat's `truckTireHandoffs`, `truckDeadSensorHandoffs` and
    `trailerTireHandoffs`, so the five kinds and their keys are `tireHandoff.ts`'s:
    - `truck_flat`;
    - `truck_air_loss` at 20 % or more;
    - `truck_dead_sensor_after_tire_job` (D-RW44);
    - `trailer_leak`;
    - `trailer_refill_never_finishes`.

    Not handed over: plain `dead_sensor`, `slow_leak` and `hot_wheel`.
  - **Writes** through roadrepair's `openBreakdownAsPolicy` as `policy:repairs`, `opened_from = tire_worker`:
    - `source_kind` is `tire_signal_episode` or `trailer_air_streak`, and `source_id` is the hand-off's key;
    - `at` is its `since`;
    - `facts` is `{ kind, ...facts }`. The facts come in under 1 KB by `TIRE_HANDOFF_MAX_BYTES`, inside 0681's 4 KB.
- `repairs/detector.ts`: the per-unit mode rule moved into `modeOfUnit(switches)`, so both detectors judge by one
  rule. `BreakdownSignalInput.signal.facts` is a union of the lamp facts and the tire hand-off facts.
- `repairs/readers.ts`: `repairsTireReaders(admin, store)`.
- `orchestration/warningDesk.ts`: `detectRepairCases` runs both detectors, each with its own catch, so one failing
  never stops the other or the pass. `repairCases` is now `{ signals, tires }`.

**Ships off.** It follows the same three conditions as RW-R1d: no `repairs` playbook before RW-R3, `roadrepair` off, and
nothing written below `act`. Trailer cases are switched on only after a week of production `trailer_air_days`
(D-RW42, order step 4). That is a switch-on decision, not code.

## Decisions taken here

- **A trailer is judged on its own id, so only `pilotAll` reaches it.** The pilot list holds trucks. To judge a
  trailer by its paired truck would need a reader from a trailer's id to `assigned_vehicle_id`. The roster exports
  only `readSamsaraSubjects`, which is keyed by Samsara id. That pairing also went stale on 11 of 88 trailers on
  12-04 (`tires/world.ts`). This is the same rule `detector.ts` uses for an unpaired trailer. If the owner wants
  trailer pilots by truck, the cost is one roster reader. **Question for MAIN.**
- **`readTireSignals` is called with `sinceIso = now`.** It returns open episodes plus those ended since then, so in
  practice only the open ones. `tireHandoff` skips ended episodes anyway.

## Facts verified, with their source

| Fact | Source |
|---|---|
| The five kinds, the two source kinds and the keys `<episode id>` and `<trailerId>:<kind>:<first bad day>` | `packages/shared/src/ops/playbooks/tireHandoff.ts` (origin/main, PR 3170) |
| `readTireSignals(admin, orgId, kinds, sinceIso)`: episodes open, or ended since `sinceIso`, paged and org-scoped | `modules/samsara/tireSignalReads.ts` |
| `readTrailerAirStandings(admin, orgId, now)` → `{ asOfDay, standings }`; reads `organizations` by id | `modules/samsara/trailerAirReads.ts` |
| `readTruckTireJobs(admin, orgId, vehicleIds, fromIso, toIso)` → when each truck's tire jobs opened | `orchestration/playbooks/tires/world.ts`, exported by `tires/index.ts` |
| Dead sensor "after a job" means within `TIRE_DEAD_AFTER_JOB_MS` = 7 days | `tireHandoff.ts` |
| 0746 returns the case already carrying a key (open or closed) and writes nothing | `supabase/tests/breakdown-policy-door-v2.test.mjs` |
| Episode kinds are `flat, air_loss, slow_leak, dead_sensor, hot_wheel` | `packages/shared/src/samsara/tireStateSchema.ts` `TIRE_SIGNAL_KINDS` |

## Tests

`repairs/tireDetector.test.ts` has 11 tests:
- each kind reaches the door with its unit, key and kind;
- the not-handed-over kinds and an ended episode write nothing;
- D-RW44: after a job yes, plain no, jobs read from a week before;
- no dead sensor reads no tire job;
- a trailer's two kinds land on the one case;
- **one episode = one signal over four passes**;
- **a trailer streak re-signals only after the verdict went false**;
- Shadow, off and `roadrepair` off;
- a trailer judged on its own id;
- a refusal counted while the next hand-off still goes through;
- the real readers against the recorder: the door's exact arguments and `expectOrgScoped`.

Mutation: with `truckDeadSensorHandoffs` dropped from the detector, the D-RW44 test goes red (1 failed, 10 passed).

`repairs` and `roadrepair` together: 55 passed.
