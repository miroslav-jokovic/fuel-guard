# RW-R2 — the road worker's research tools · 2026-12-08

Lane R (Chat 5, BLUE). REPAIR-WORKER-PLAN D-RW12 ("research tools say what they do not know"). No migration. Nothing
runs them yet: RW-R3's `repairs` card lists them and its turn calls them.

## What was built

- **`packages/shared/src/ops/playbooks/repairsTools.ts`** is pure, in the idling worker's pattern
  (`idlingWorker.ts`). It defines `RepairsFacts` and `REPAIRS_READ_TOOLS`. Each tool turns one part of the facts
  into `OpsFact`s that the model cites by id (D-ORC69). The model names nothing: the case is the run's subject
  (D-ORC49).

  | Tool | What it answers | What it says it does not know |
  |---|---|---|
  | `fault_codes` | each stop-lamp code from the case's signals, newest first | a maker-specific code is "maker-specific, needs a scan; no description is known", with its module and FMI words only (M8). It also says when no signal carried a code, and how many codes were counted but not kept |
  | `position_now` | coordinates, place, speed, engine, age | over `POSITION_FRESH_MS`: "too old to act on where the truck is". For a trailer it is not known (below) |
  | `hos_left` | the assigned driver's duty status, and drive, shift and cycle minutes left | over `HOS_FRESH_MS`: unknown, and no hours are shown. Also no driver assigned, a driver with no Samsara id, or no clock |
  | `the_load` | ref; loaded (left its first stop); reefer; hazmat; next stop and its appointment | "the trailer itself is not weighed". Also no load in McLeod |
  | `shop_record` | FleetPal's open work orders, open defects, and each PM verdict | no FleetPal unit matched; a PM that cannot be judged; mileage intervals with no odometer |
  | `recent_repairs` | orders opened in the last 30 and 90 days, counted by VMRS system, with each order's job names and codes | no FleetPal unit; orders with no VMRS code; codes unreadable this turn |

  Rules that hold across every tool:
  - **An unknown source is never silent.** It comes back as one fact, `<tool>.known = false`, whose text names why.
  - **Every fact carries its own source's time.** The position uses its sample, HOS its fetch, and a code its
    signal. Our own stored records use the gather time.
  - **Outside words reach the model inside `opsDataBlock` (D-ORC52).** That covers the shop's order and defect
    words, the driver's DVIR comment, Samsara's place name, and McLeod's stop name.
  - **One VMRS rule.** The tools use the existing `vmrsSystem` from `roadsideRepairMatch.ts`. I wrote a second copy
    first, typecheck found the duplicate, and I removed mine.
- **`apps/api/src/orchestration/playbooks/repairs/gather.ts`, `gatherRepairsFacts`** reads one case's facts once per
  turn. It uses existing readers only and names no table:
  - roadrepair `readBreakdown`;
  - roster `readFleetIdentities`;
  - samsara `readVehiclePositions` and `readDriverHosClock`;
  - loads `readTruckLoadPlans` and `readLoadForRoute`;
  - fleetpal `readUnitShopRecord`, `readWorkOrdersOnUnits` and `readComponentCodes`.

  A reader that throws becomes that tool's "not known". It never fails the turn.

## Facts verified, with their source

| Fact | Source |
|---|---|
| A worker's read tool is `{ def: OpsReadToolDef, read(facts) → { facts: OpsFact[] } }`, input empty and subject-scoped | `packages/shared/src/ops/worker.ts`; `idlingWorker.ts` `IDLING_WORKER_READ_TOOLS` |
| Position and HOS freshness bounds: `POSITION_FRESH_MS` = 2 min, `HOS_FRESH_MS` = 10 min | `packages/shared/src/idleTexts.ts:72–73` |
| A lamp signal's codes live in the event's `payload.signal.facts.codes` (`RepairsCodeFact`), with `codesOmitted` | `repairsSignals.ts` `codeFacts`; 0740's payload |
| `readUnitShopRecord(admin, orgId, "tractor"\|"trailer", id, odometer, now)` → open orders, open defects, history, PM; `fleetpal.unitIds` empty = unmatched | `modules/fleetpal/unitShopRecord.ts`, `unitShopContract.ts` |
| ⚠ In `readWorkOrdersOnUnits`, `jobs` keeps only named jobs and `jobComponents` only jobs with a component, so the two lists are NOT aligned. The tool keeps them as two lists and never pairs a name with a code | `modules/fleetpal/unitWorkOrders.ts:108–118` |
| `readComponentCodes` reads FleetPal live with the org's key: null when there is no connection; it throws on an outage | `modules/fleetpal/componentCodes.ts` |
| A load's hazmat, its trailer's reefer flag, and when it left its first stop come from `readLoadForRoute`; ref and next stop with appointment come from `readTruckLoadPlans().byVehicleId.get(v).current` | `modules/loads/liveLoadReads.ts`, `truckLoadPlanReads.ts`, `dispatchBoardContract.ts` |
| The truck's driver and odometer come from `readFleetIdentities().byVehicleId` | `modules/roster/fleetIdentityReads.ts` |
| HOS minutes come from `DispatchBoardHos` `*RemainingMs` | `dispatchBoardContract.ts` |

**Cost, measured by reading the code, not timed.** `readFleetIdentities`, `readVehiclePositions` and
`readTruckLoadPlans` each read the whole fleet (about 200 trucks) once per turn, as the dispatch board does per
page. A turn runs per case, and cases are few (plan M7: 30 stop lamps on 10 trucks in 30 days). If RW-R3's replay
shows this matters, per-unit reads are a change inside the owning modules.

## BLOCKED-ON

**A trailer's position, hours and load — loads module (owner → MAIN).**
- These are its hauling truck's. The only exported reader from a trailer to a truck is keyed by Samsara id
  (`readSamsaraSubjects`), and its GPS pairing was stale on 11 of 88 trailers on 12-04.
- McLeod's pairing, the one TRAILER-LINK D-TL2 trusts, is `readTrailersOnLoads` in `modules/loads/liveLoadReads.ts`,
  and `loads/index.ts` does not export it.
- Until it does, the three tools answer "not known" for a trailer.
- Line for MAIN: *"Lane R asks for one export line in `apps/api/src/modules/loads/index.ts`: `readTrailersOnLoads`
  (McLeod's trailer → truck), so a trailer case's position, hours and load are its hauling truck's."* The same reader
  would also answer RW-R1t's open question about piloting a trailer by its truck.

## Tests

- `repairsTools.test.ts` (shared), 8 tests:
  - six subject-scoped tools, each describing what it does not cover;
  - a maker-specific code is never explained;
  - every tool's `known: false` fact;
  - stale HOS hidden, and a stale position flagged;
  - each fact's own time;
  - data blocks around outside words, including an "ignore previous instructions" shop note;
  - loaded only once the load has left its pickup;
  - VMRS counting over 30 and 90 days, and orders with no code.
- `gather.test.ts` (api), 6 tests:
  - a truck's facts come from each reader;
  - a trailer's truck-bound facts say "not known" and ask no truck reader;
  - each missing source names why;
  - a throwing reader becomes that tool's "not known" while the rest still arrive;
  - another org's case gathers nothing;
  - **the real readers against the recorder**: every query `expectOrgScoped`, and each reader answers its "none"
    rather than throwing.
- Mutation: with the trailer guard removed, the trailer test goes red (1 failed, 5 passed).
- `repairs` as a whole: 34 passed. Shared and api typecheck clean. `lint:comment-claims`, `lint:boundaries`,
  `lint:filesize` and `lint:funcsize` all pass.
