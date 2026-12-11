# DSW-S2a, part 5 — the truck and hours research, read for the whole fleet (RES-1, RES-3, RES-6, RES-7)

Dispatch workers, Build 1, 2026-12-11. No migration. Plan: `../DISPATCH-WORKERS-PLAN.md` §5.2, §5.7 (flow C: "the
board is one read"), D-DSW18, D-DSW67, D-DSW81, D-DSW86, D-DSW100, E48, O12. Nothing calls it yet, and nothing a
person sees changes.

## Built

1. **RES-3 `driver_hours`, the answer** (`packages/shared/src/dispatch/research/driverHours.ts`). It returns exactly
   the hours model's input, `HosDriverFacts[]` (HOURS' type; board ruling on HOURS Q1), one per seated driver.
   Each fact is unknown on its own:
   - **the clock**: no row, older than `HOS_CLOCK_FRESH_MS`, or one of the four clocks empty. A missing tomorrow
     figure is not unknown (O12).
   - **the duty periods**: only a failed read. An empty list is left to the model.
   - **the log time zone**: always, until U63.

   The periods are read over `DUTY_PERIOD_DAYS = 8` (395.3(b)(2)). Eight whole days reach back past the start of
   the oldest log day in any zone.
2. **`readFleetResearch`** (`apps/api/src/orchestration/playbooks/dispatch/research/truckResearch.ts`, by D-DSW86).
   It makes one pass for the whole fleet and returns RES-1, RES-3, RES-6 and RES-7 for every truck the board
   carries. The board read is the one required read. Any other read that fails makes only its own unit unknown,
   with the reason (D-DSW81).
3. **Two readers added to their owner modules, and one export line:**
   - `readHosClocksWithCycle` (samsara). It carries 0767's `cycle_tomorrow_ms` and `cycle_started_at`, which the
     collector writes and no reader returned. It is a reader of its own, so the board's wire type is unchanged.
     The driver-id lookup it shares with `readHosClocks` is now one helper.
   - `readMatchedUnitIds` (fleetpal). It is paged and throws on error, unlike `listUnits`, whose `[]` on error would
     read as "FleetPal knows no unit". Archived units are not matches.
   - `readBoardRows` is exported from livemap's index.
4. **`MIRROR_QUIET_WINDOW_MS = null`** until U46 is measured, so RES-7 answers unknown on every truck (board
   ruling on RSCH Q2). PLAT's R1 records the quiet stretches; the measured figure replaces the null.

## Left for the next PR

The read halves of RES-2 (`trailers`), RES-4 (the DQ file, `certifications`, `returnToDutyBlocked`) and RES-5 (home
city, `overture_localities`, home time). RES-5 needs a localities reader in the overture module.

## Checked

`vitest` on the new shared test, the new api tests (`truckResearch`, `hosClocksWithCycle`, `matchedUnits`), and the
samsara, fleetpal and livemap modules' suites. Also: shared typecheck and `build:rn`, the api typecheck,
`lint:boundaries`, `lint:filesize`, `lint:funcsize`, `check-table-access`, eslint, and `check-comment-claims`.
