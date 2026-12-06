# 2026-12-06 — lane K: the facts are checked again at the moment of the act (D-ORC118, RED)

The 12-05 wrong-fact check (`2026-12-05-ORC-I2-wrong-fact-check.md`) found four. Fixed in the harness and the runner.
No migration: hold reasons are text, and `vehicle_positions` and `hos_duty_segments` are read as they are.

## 1. Duty status: the live clock and the ELD log must agree (`duty_disagree`)

- Three of the four findings: Samsara's live HOS clock (`driver_hos_clocks`) said on duty while the ELD log
  (`hos_duty_segments`) said off duty. The suppression rail (`orchestration/opsRails.ts` `subjectSuppression`) only
  read the clock.
- Now, after the clock passes (fresh, not driving), the rail reads the driver's log through samsara's own
  `readDutySegments`, looking back one day (`ELD_LOOKBACK_MS`).
  - The log's word for now is **the segment in force at `now`**, else **the newest segment that began before it**.
    The log syncs every few hours and closes its last segment at each sync, so "in force" alone would often find
    nothing.
  - The log says driving → `driving`.
  - The log differs from the clock → **`duty_disagree`**, with both values and the segment's bounds in the hold's detail.
  - No segment in the last day → `duty_unknown`: the log cannot confirm the clock, and unknown holds.
- `duty_disagree` is a suppression hold, so it waits and spends no attempt, the same as `driving`. It is asked:
  - in the runner before the code rule's driver-facing actions;
  - in the harness on **every** worker action call, at that call's own clock. The harness has its own check
    `duty_disagree`, in the model's words "nothing may reach them until they agree".
- The desk's words: "Driver's duty clock and logbook disagree".

## 2. Position: read again from the live map's row just before acting (`position_stale`, `position_changed`)

- The fourth finding: the AI turn acted at 20:33:21 on a position sampled at 20:31:16. The fact was fresh at gather.
  Idling's declared fact bound is 30 minutes, so the harness's `stale_data` check passed it.
- Per the coordinator's ruling, the fix reuses the live map's collector and makes no new Samsara call:
  - Right before any action, the truck's row in `vehicle_positions` is read again. This is the 5-second
    `samsaraPositionsFeed` row the live map draws, read through samsara's new single-row `readVehiclePosition`.
  - It is compared with the position the decision used. A playbook declares that position through the runtime's new
    `usedPosition`; idling's is the gate's `episode.latest`.
  - The pure rule is `positionRecheck` (`packages/shared/src/ops/positionRecheck.ts`). It reads `POSITION_FRESH_MS`
    and `SAME_PLACE_METERS` from `idleTexts.ts` and restates neither:
    - the row is missing, or older than `POSITION_FRESH_MS` → **`position_stale`**;
    - the row is more than `SAME_PLACE_METERS` from the used sample → **`position_changed`**.
- Where it runs: `modules/ops/positionRail.ts` is the one check, called from two places.
  - **Runner, before the code rule's actions (and before waking the worker).** A hold writes the verify step held,
    waits `OPS_POSITION_RECHECK_MIN` (one freshness window, 2 min) and spends no attempt. The next look gathers fresh.
  - **Harness check 4b, on every worker action call, at that call's clock.** The tool step is held with the reason,
    and the model is told in words.
- **The row the act was checked on is recorded:**
  - `detail.positionNow` on the runner's verify step;
  - `detail.positionNow` on the worker's action tool step.

  ⚠ **For lane P (PURPLE):** `checkStepFacts` (idling/shadowFacts.ts) still judges "place" on the gathered sample's
  age at the act. After this release it should judge on `positionNow` when the step carries it. Otherwise a correct
  act — a fresh row, same place, an old gathered sample — is still counted as a wrong fact.

## Tests (anonymised 12-05 shapes)

- `orchestration/opsRails.test.ts`, "the duty rail holds when the live clock and the ELD log disagree (D-ORC118)":
  - 14:44:49, 16:28:49 and 17:09:22 all hold `duty_disagree`;
  - a log segment already closed by the sync still stands;
  - agreement passes;
  - no segment → `duty_unknown`;
  - a log that says driving → `driving`.
- `ops/positionRecheck.test.ts`: the 20:33:21 act on the 20:31:16 row is 125 s old → `position_stale`; plus both
  bounds' edges, a missing row, and the recheck window.
- `turn/runTurn.test.ts`, "D-ORC118 — the truck's position is read again …":
  - the 2 min 5 s turn is held `position_stale` with nothing sent;
  - a fresh row at the same place acts, with `positionNow` on the step;
  - a truck that moved 400 m during the turn is `position_changed`;
  - a row that disappears is `position_stale`;
  - the code rule's path holds before any turn;
  - plus "live clock and ELD log disagreeing DURING the turn is refused as duty_disagree".
- `samsara/vehiclePositionReads.test.ts`: the single-row read is org-scoped (`expectOrgScoped`), and a failed read throws.

## Not done here

- A confirm-mode action approved later and executed by `resumeAction` is not re-read; it is not on Shadow's or
  idling's `on` path. Named here so it is not assumed.
