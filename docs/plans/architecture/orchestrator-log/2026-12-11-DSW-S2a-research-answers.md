# DSW-S2a, part 3 — six truck and driver research units, their answer halves (RES-1, RES-2, RES-4 – RES-7)

Dispatch workers, Build 1, 2026-12-11. No migration. Plan: `../DISPATCH-WORKERS-PLAN.md` §5.2, §9 DSW-S2a,
D-DSW16, D-DSW18, D-DSW68, D-DSW70, D-DSW86, D-DSW99, D-DSW100. Nothing reads these yet, and nothing a person
sees changes.

## What a research unit is made of here

Each unit is two halves:

1. **The answer** (this PR): a pure function in `packages/shared/src/dispatch/research/`. It takes the rows an
   existing reader returns, plus `now`, and gives the unit's value or `{ unknownWhy }` (the contract of PR 3311,
   `dispatch/unit.ts`). Each declares its `unitMeta` key and version, which the flow record stores (D-DSW19).
   Each "Unknown when" of §5.2 is tested on both sides of its edge.
2. **The read** (next PR): a thin api function per unit over the readers §5.2 names, which calls the answer. It
   lives in `apps/api/src/orchestration/playbooks/dispatch/research/`, as the coordinator ruled under D-DSW86 on
   2026-12-11. Under `modules/loads` it would close a `loads ↔ livemap` module cycle.

**RES-3 `driver_hours` is not in this PR.** The coordinator ruled on 2026-12-11 that RES-3 returns LOG-17's
input type `HosDriverFacts[]`, owned by the hours lane (PR 3320), and nothing else. That type answers unknown
field by field (clock, duty periods, log time zone). RES-3 is built on it once 3320 is on main, not stacked on
an unmerged branch.

## The six, and what each takes from what exists

| Unit | Reads (through the api half) | Unknown when |
|---|---|---|
| RES-1 `truck_state` | the board row (`readBoardRows`): `availableAt`'s free place and time, `boardEtaAlong`'s miles | no position, or one past the offline bound (the row's `noGps`); no free time; a loaded truck whose free time is already past; a free place without coordinates |
| RES-2 `trailer_state` | 360's `trailers` record | no trailer paired; type empty or `other` (DSW-P0b); length unknown on its own (M20) |
| RES-4 `driver_file` | the DQ file's `cdl` and `medical_card` cells; `certifications` rows of kind `endorsement` and `twic`; `returnToDutyBlocked` | field by field: a missing or undated CDL or medical card; no endorsement row (M9); no TWIC row; restrictions always (M21). Cleared is a yes or no with no reason (D-DSW70) |
| RES-5 `driver_home` | the driver's home city and state; `overture_localities`; `readLiveHomeTimes` | no city or state; the city table has none, or more than one, of that name in the state (D-DSW99) |
| RES-6 `unit_shop` | the board row's truck and trailer warnings and in-shop status; whether `fleetpal_units` matches the unit | the truck is not matched in FleetPal; for the trailer's half, the trailer is not |
| RES-7 `booked_state` | the board row's `next`; the mirror's newest posting | the mirror's quiet window is not measured yet (U46), or is exceeded; the mirror never posted |

Choices worth recording:

- **A team answers per seat.** RES-5 is unknown as a whole when any seat is, because a team planned around one
  driver's home is planned wrong. RES-4 answers per seat and per field, because LOG-3 reads only the fields a
  load asks for.
- **RES-7 says what it read** (`read: ["mcleod"]`). Confirmed drafts are its B2 half, and holds (D-DSW68) have
  no table yet. So a "nothing next" names its source, and is not taken to cover drafts or holds.
- **RES-7 is unknown on every truck until U46 is measured** (accepted by the coordinator, 2026-12-11). D-DSW100
  counts the mirror as current only on a positive sign within a measured window. Until that window exists, the
  caller passes `null`. U27 reports RES-7 on its own line.

## Checked

`vitest` on `packages/shared/src/dispatch`, `@silvicom/shared` typecheck and `build:rn`, eslint on the folder,
`check-comment-claims`, and the api typecheck once. No full `ci:local`, per the build board, because the
machine is shared.
