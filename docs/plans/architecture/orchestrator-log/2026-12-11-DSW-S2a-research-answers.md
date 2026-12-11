# DSW-S2a, part 3 — the truck and driver research units, their answer halves (RES-1 – RES-7)

Dispatch workers, Build 1, 2026-12-11. No migration. Plan: `../DISPATCH-WORKERS-PLAN.md` §5.2 (RES-1 – RES-7),
§9 DSW-S2a, D-DSW16, D-DSW18, D-DSW67, D-DSW68, D-DSW70, D-DSW99, D-DSW100. Nothing reads these yet, and
nothing a person sees changes.

## What a research unit is made of here

Each of the seven is two halves:

1. **The answer** (this PR): a pure function in `packages/shared/src/dispatch/research/`, from the rows an
   existing reader returns, plus `now`, to the unit's value or `{ unknownWhy }` (the contract of PR 3311,
   `dispatch/unit.ts`). Each declares its `unitMeta` key and version, which the flow record stores (D-DSW19).
   Each "Unknown when" of §5.2 is a test on both sides of its edge.
2. **The read** (next PR): a thin api function per unit over the readers §5.2 names, which calls the answer.
   Where it lives waits for the coordinator's ruling (below), so this PR carries none.

## The seven, and what each takes from what exists

| Unit | Reads (through the api half) | Unknown when |
|---|---|---|
| RES-1 `truck_state` | the board row (`readBoardRows`): `availableAt`'s free place and time, `boardEtaAlong`'s miles | no position, or past the offline bound (the row's `noGps`); no free time; a loaded truck whose free time is already past; a free place without coordinates |
| RES-2 `trailer_state` | 360's `trailers` record | no trailer paired; type empty or `other` (DSW-P0b); length per field (M20) |
| RES-3 `driver_hours` | `driver_hos_clocks` with 0767's two cycle fields; `readDutySegments` | no driver; a seat with no clock; a clock past `BOARD_HOS_STALE_MS`; no duty period in 8 days |
| RES-4 `driver_file` | the DQ file's `cdl` and `medical_card` cells; `certifications` `endorsement` and `twic`; `returnToDutyBlocked` | per field: missing or undated CDL / medical card; no endorsement row (M9); no TWIC row; restrictions always (M21). Cleared is a boolean with no reason (D-DSW70) |
| RES-5 `driver_home` | the driver's home city and state; `overture_localities`; `readLiveHomeTimes` | no city or state; the city table has none, or more than one, of that name in the state (D-DSW99) |
| RES-6 `unit_shop` | the board row's truck and trailer warnings and in-shop status; whether `fleetpal_units` matches the unit | truck not matched in FleetPal; the trailer's half when the trailer is not |
| RES-7 `booked_state` | the board row's `next`; the mirror's newest posting | the mirror's quiet window not yet measured (U46), or exceeded; the mirror never posted |

Choices worth recording:

- **A team answers per seat, and is unknown as a whole when any seat is** (RES-3, RES-5): a team planned on one
  driver's clocks is planned wrong (D-DSW67). RES-4 answers per seat and field instead, because LOG-3 reads only
  the fields a load asks for.
- **RES-7 says what it read** (`read: ["mcleod"]`). Confirmed drafts are its B2 half and holds (D-DSW68) have no
  table yet, so "nothing next" names its source and is not taken to cover them.
- **RES-7 is unknown on every truck until U46 is measured.** D-DSW100 counts the mirror current only on a
  positive sign within a measured window; until that window exists the caller passes `null`.
- **`DUTY_HISTORY_DAYS = 8`** (49 CFR 395.3(b)(2), D-FP2) is exported for LOG-17 to read, so the hours lane
  does not restate it.

## Checked

`vitest` on `packages/shared/src/dispatch` (95 tests), `@silvicom/shared` typecheck and `build:rn`, eslint on
the folder, `check-comment-claims`, and the api typecheck once. No full `ci:local` (BOARD, shared machine).
