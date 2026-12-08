# ORC-T1 — dead sensor after a tire job joins the shop hand-off (D-RW44), 2026-12-08

**Ruling.** HQ4 (`2026-12-08-ORC-T1-shop-handoff.md` §4): the owner said YES (D-RW44, REPAIR-WORKER-PLAN §4e). A
dead sensor that opened after the shop worked on the truck's tires goes to the shop; a plain dead sensor does not.
`slow_leak` (HQ3) and `hot_wheel` (HQ5) stay held.

**What changed.**

- `packages/shared/src/ops/playbooks/tireHandoff.ts`: fifth kind `truck_dead_sensor_after_tire_job`, built by
  `truckDeadSensorHandoffs(episodes, tireJobs)`. An open `dead_sensor` episode is handed over when a FleetPal tire job
  on the same truck was opened at most `TIRE_DEAD_AFTER_JOB_MS` (7 days) before it; the newest such job is named
  (`facts.tireJobAt`). Key = the episode id, `tire_signal_episode`, as for the other truck kinds.
- The 7 days is the window the HQ4 score counted. `shopKindTable`'s `afterJob` now reads `TIRE_DEAD_AFTER_JOB_MS`
  instead of the corpus's own `LEAD_BEFORE_JOB_MS` (same value), so the rule and its evidence cannot drift apart. The
  pinned score table is unchanged (dead_sensor afterJob 5).
- "Tire job" is `isTireJobText`, through one reader: `readTruckTireJobs(admin, orgId, vehicleIds, fromIso, toIso)`,
  lifted out of the `tires` world (where its `tire_job` hold already used it) and exported from
  `orchestration/playbooks/tires/index.ts`. It now reads job names and descriptions one by one: `readWorkOrdersOnUnits`
  drops a job with no name from `jobs` but keeps its description, so zipping the two by index could pair a name with
  the wrong description and miss a nameless "replaced TPMS" job.

**How lane R calls it (RW-R1t).**

1. `readTireSignals(admin, orgId, ["dead_sensor"], since)` (`modules/samsara`) for the open episodes.
2. `readTruckTireJobs(admin, orgId, <their vehicle ids>, <earliest startedAt − TIRE_DEAD_AFTER_JOB_MS>, <now>)`.
3. `truckDeadSensorHandoffs(episodes, jobs)` → the door, like the other kinds. A failed read throws; it must fail the
   detector's tick, never pass an empty map (which would read as "no tire job").

**Tests.** `tireHandoff.test.ts` "dead sensor after a tire job (D-RW44)" (window, edge, newest job, ended, other truck,
other kinds, budget); `world.test.ts` `readTruckTireJobs` (name or description, nameless job, no trucks, failed read).
