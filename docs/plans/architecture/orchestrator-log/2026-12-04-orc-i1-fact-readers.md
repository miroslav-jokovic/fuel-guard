# 2026-12-04 — ORC-I1: the idling worker's five missing facts (lane P)

These close the five gaps named in `2026-12-04-orc-i1-read-tools.md` §"Named gaps", as the coordinator's Q-ORC48
ruling message ordered: each from its owner's reader, in its own module.

| Fact | Read from (owner) | Shown in tool | Dated by |
|---|---|---|---|
| fuel level | roster `readFleetIdentities` (`vehicles.samsara_fuel_*`, what the dispatch board already shows) | `vehicle_now.fuel_percent` | Samsara's fuel sample time |
| optimized idle | idle `readIdleTrucks` (`vehicles.has_optimized_idle`, 0048) | `equipment.has_optimized_idle` | the turn's gather |
| trailer type | loads `readTruckLoadPlans` → roster `getEquipmentIdentity` | `equipment.trailer_type`, `trailer_is_reefer` | the turn's gather |
| consent per channel | messaging `readDriverContactConsents` (CYAN's CN0 table, 0713) | `driver_on_truck.consent_texts`, `consent_calls` | the turn's gather |
| 30-day history | idle `readPastIdleStops` (new, `modules/idle/idleHistoryReads.ts`) → shared `idleHistoryFacts` | new tool `idle_history` | the turn's gather |

How it fits together:
- **Deriving, not restating:**
  - Fuel was nearly a new Samsara call. It is already stored and read for the dispatch board, so that reader is used.
  - Trailer type reuses the roster's identity read.
  - No table is named in the orchestration code.
- **One read per turn, not per tick:** `gatherIdlingWorkerFacts` (`playbooks/idling/workerFacts.ts`) runs when a
  turn wakes the worker (D-ORC68), never on the minute tick. The facts land on `IdlingFacts.worker`. The gate never
  reads them, so no code-rule decision changes.
- **A failed read leaves only its own fact unknown.** The worker is told "unknown" and the prompt says unknown is
  never a reason (D-ORC69).
- **What the consent fact is for:** it is what the worker is told. Whether a message may go remains
  `notify_driver`'s own check.
- **"The same place" = within 300 m** (`IDLE_SAME_PLACE_METERS`): two bays of one lot stay together, and two lots
  stay apart.
- **The history read is org-scoped** on `(org_id, vehicle_id, …)` and `(org_id, idle_since desc)`, which matches
  0677's unique key and index. It is capped at 1,000 rows per side, reports when it truncated, and throws on an error
  rather than reporting an empty history.

Tests:
- `idleHistoryReads.test.ts`: org-scoped, de-duplicates a stop both made, reads the truck only without a driver,
  throws on error.
- `idlingWorkerFacts.test.ts`: the sums, the stop under way left out, and the 300 m boundary.
- `workerFacts.test.ts`:
  - every reader is called with the run's org
  - a failed read leaves only its own fact null
  - there is no consent read without a driver, and no trailer read without a current load
- `idlingWorker.test.ts`: fuel is dated by its sample and the rest by the gather. With no worker reads, each fact
  says unknown.

Next: connect `worker:` into the idling runtime, gathering these facts when the turn wakes. The fixture gate then
requires recordings and a baseline: record real turns and score them on `labelScore.ts`.
