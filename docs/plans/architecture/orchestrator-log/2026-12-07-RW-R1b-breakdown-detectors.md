# RW-R1 + RW-R1b — breakdown signal sources and the first detectors · 2026-12-07

Lane R (Chat 5, BLUE). REPAIR-WORKER-PLAN D-RW15. RW-R1 is migration **0740** (PR #3138, merged b02afb1b5,
renumbered from 0736 by MAIN). RW-R1b is this PR's code.

## What was built

**RW-R1 (0740, merged).**
- `breakdowns.opened_from` gains five values: `stop_lamp`, `dvir`, `tire_worker`, `driver_reply`, `chat`.
- New column `breakdowns.opened_by_policy` and new column `breakdown_events.policy`, plus event kind `signal`.
- New function `open_breakdown_as_policy`, the detectors' door:
  - it opens the unit's case, or adds ONE `signal` event to the unit's open case;
  - the same signal on the open case writes nothing;
  - the event moves neither the case's status nor its version.
- Matrices:
  - `breakdown-signal-sources.test.mjs`: 40 checks, including the RW-R1b check below;
  - `breakdowns.test.mjs`: 41 checks.

**RW-R1b (this PR).**
- `packages/shared/src/ops/playbooks/repairsSignals.ts` (pure):
  - `DETECTOR_BREAKDOWN_ORIGINS` (held equal to 0740's CHECK by the matrix);
  - `REPAIRS_POLICY` = `policy:repairs`;
  - the signal kinds `lamp_stop` → `stop_lamp` and `dvir_open` → `dvir`;
  - `signalOfWarning`, which turns a still-active warning into the case's signal. A stop lamp's fault codes are
    kept as data, Samsara's `makerSpecific` flag included. Codes past a 3 KB budget are counted, not stored, so an
    event stays inside 0681's 4 KB.
- `apps/api/src/orchestration/playbooks/repairs/detector.ts`: `detectRepairSignals`. It writes only when all of
  these say yes:
  1. the `repairs` mode is `act` for the truck (`effectiveMode`: the kill switch, the org cap, and the pilot and
     holdout lists, at `reversible` risk);
  2. the `roadrepair` module is on for the org.

  Below `act` it counts `wouldOpen` and writes nothing. When the mode is off it reads nothing past the switches.
- `repairs/readers.ts`: the real readers, from the modules that own their tables:
  - `listActiveWarnings` (samsara);
  - `readSamsaraSubjects` (roster);
  - `orgModuleSet` (the entitlement gate);
  - `OpsStore.readSwitches` (ops).
- Tests:
  - `repairsSignals.test.ts`: 8;
  - `detector.test.ts`: 12. One of them runs the real readers against the recorder, and every query is
    `expectOrgScoped`.
  - Mutation: with the `act` gate removed, 3 tests go red.

**Ships off.** No `repairs` playbook is declared until RW-R3, so no settings row can put it in `act`. With no row
the mode is Shadow (`OPS_DEFAULT_MODE = "watch"`, `packages/shared/src/ops/modes.ts:24`). `roadrepair` is off. No
caller runs the detector yet; the wiring is MAIN's (below).

## Facts verified, with their source

| Fact | Source |
|---|---|
| A stop lamp is a `samsara_warnings` row, `source = 'lamp'`, `kind = 'lamp_stop'`, `still_active` while lit, codes in `detail.codes` as `TruckFaultCode[]` | `apps/api/src/modules/samsara/warnings/syncWarnings.ts` `episodeRow` (lines ~152–180), observation `lamp: "lamp_stop"` at :258 |
| A DVIR defect is one row per defect, `kind = 'dvir_open'`, open while Samsara's `isResolved` is false; a trailer defect is the trailer's, else the truck's | `warnings/warningRows.ts` `defectRow` (:164–192) |
| `samsara_warnings.source` CHECK: alert, safety, dvir, atis, lamp, hos; `subject_kind`: truck, trailer, driver | `supabase/schema.generated.sql` table `samsara_warnings` |
| The collector's own reader of active warnings by kind, org-scoped | `warningReads.ts` `listActiveWarnings` (:75), exported by `modules/samsara/index.ts` |
| Samsara ids → roster rows: `vehicles.samsara_vehicle_id`, `trailers.samsara_asset_id`, a trailer's truck = `assigned_vehicle_id` | `modules/roster/samsaraSubjectReads.ts` `readSamsaraSubjects` |
| `makerSpecific` is Samsara's own text "Manufacturer Assignable SPN", with no description | `warnings/faultCodes.ts` `parseFaultCode`; `packages/shared/src/truckFaultCodes.ts` header (53% of 290 live codes, 2026-11-27) |
| Mode rules: no settings row = `watch`; the cap only lowers; pilot and holdout lists are vehicle ids; a null vehicle skips the pilot list | `packages/shared/src/ops/modes.ts` `effectiveMode` (:61), `orgPlaybookMode` (:75) |
| `readSwitches` fails closed: no global row, or an error, means disabled | `apps/api/src/modules/ops/store.ts` (:325–347) |
| Module switch read: `org_module_enabled` RPC, 15 s cache | `apps/api/src/middleware/requireModule.ts` `orgModuleSet` |
| Only `roadrepair/breakdowns.ts` calls the breakdown RPCs today | grep `rpc("open_breakdown` / `rpc("act_on_breakdown` |
| The tire detector runs in the warning desk's five-minute pass, after the desk's own work, and never fails it | `apps/api/src/orchestration/warningDesk.ts` `detectTireRuns` (:48–62, the function at :54) |
| 30 days of signals: 30 stop lamps on 10 trucks; 30 open DVIRs on 19 units; 62% of lamp codes maker-specific | REPAIR-WORKER-PLAN M7, M8 (measured 2026-12-06). **Not re-measured today:** `supabase db query --linked` answers `401 Invalid access token` (CLI login expired) |

## BLOCKED-ON

1. **A person's close is undone by a still-active signal — needs a migration number from MAIN.**
   - 0740's door looks for a replay only on the unit's OPEN case.
   - When a person closes a case (say "not needed") while its DVIR is still unresolved in Samsara, the next
     five-minute pass opens a NEW case for the same defect, and does so again after every close.
   - Fix (recommended): `open_breakdown_as_policy` v2 in a new migration. Before opening, it looks for the same
     `source_kind` + `source_id` on ANY of the unit's cases. If found, it returns `{ id: <that case>, created:
     false, recorded: false }`. A person's decision then stands (the D-ORC8 rule `act_on_follow_up_as_policy`
     already follows).
   - Its matrix: closed by a person + same signal → no new case; a NEW signal on that unit → a new case.
   - The detector is safe until then because nothing calls it and its mode cannot reach `act`. **It must not be
     wired before this lands.**
   - Line for MAIN: *"Lane R needs a migration number for RW-R1c: `open_breakdown_as_policy` v2, so a signal
     already on a person-closed case never reopens it."*
2. **The door's TypeScript wrapper is lane S's** (`roadrepair/breakdowns.ts`, beside `openBreakdown`).
   - The detector takes it as a typed port, `openFromSignal(orgId, policy, input)`. The input shape is in
     `detector.ts` `BreakdownSignalInput` and is 0740's `p_input` exactly.
   - Lane S should also widen `BreakdownSummary.openedFrom` and `BreakdownEvent` (`kind` gains `signal`, plus
     `policy`) in `packages/shared/src/roadRepair/breakdownContract.ts`, using shared's `DETECTOR_BREAKDOWN_ORIGINS`.
   - Line for MAIN: *"Lane R asks lane S for `openBreakdownAsPolicy(admin, orgId, policy, input)` in roadrepair
     (0740's door) and for the breakdown contract to read `DETECTOR_BREAKDOWN_ORIGINS`, kind `signal` and `policy`."*
3. **The tire-worker hand-off has no reader** (`modules/ops` is the harness: MAIN's).
   - A tire run hands off by holding at `attempts_exhausted` on its `escalate` step (`modules/ops/runner.ts:147`).
     Its subject is `<vehicleId>:<position>` (truck) or the trailer's Samsara id, with `vehicle_id` set.
   - `ops_*` tables are named only inside `modules/ops` (its index header), and no exported reader lists runs
     held for a reason (`readRunsForCases` takes run ids).
   - Line for MAIN: *"Lane R needs an ops reader: runs of playbooks [tires, trailer_tires] held with reason
     `attempts_exhausted` since T, with subject, vehicle_id and source (lane K)."*
4. **The driver reply and 360 Chat need the AI read the plan names (D-RW15: "AI read into facts"), and no reader
   yet decides which unit a message is about.**
   - Recommendation: the read belongs in the `repairs` worker's turn (RW-R3, where the harness bounds an AI
     call), and calls the same door with `driver_reply` / `chat`.
   - Volume today (plan M10): 7 chat messages in 30 days, 0 communication rows. Waiting costs nothing measurable.
   - Line for MAIN: *"Lane R proposes the driver-reply and chat signals are read in RW-R3's turn, not a standalone
     detector; OK?"*

## For MAIN: the wiring (after BLOCKED-ON 1 and 2)

In `apps/api/src/orchestration/warningDesk.ts`, beside `detectTireRuns`, a `detectRepairCases(admin, orgId)`
that runs after the desk's own work and never fails the pass:

```ts
detectRepairSignals({ ...repairsDetectorReaders(admin, supabaseOpsStore(admin)), openFromSignal: openBreakdownAsPolicy.bind(null, admin) }, orgId)
```

Its result is logged, as the tire result is (`WarningDeskResult`).
