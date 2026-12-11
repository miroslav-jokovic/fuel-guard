# DSW LOG-17 contract — `packages/shared/src/dispatch/hours/hosTripPlan.ts`

Dispatch workers, Build 1, 2026-12-11, lane HOURS (board orders-v 1, step 1). Plan: `../DISPATCH-WORKERS-PLAN.md`
§5.3 (LOG-17's row), §5.10 (the hours model), D-DSW67 (one model, conservative, signed), D-DSW18 (the unknown
answer), D-DSW111 and D-DSW119 (LOG-19 reads LOG-17). No migration. Nothing a person sees changes.

## Why the contract lands before the model

RULES' LOG-3 (the rule "the hours reach every stop") and LOG-19 (`time_match`) consume LOG-17's answer, and RSCH's
RES-3 (`driver_hours`) produces most of its input. Three lanes code against one shape, so it is written once, here,
and the model follows in the next HOURS PR.

## Built

- `HosTripPlanInput`: `asOf` (given, never read — the unit is pure, D-DSW16); one driver or a team of two, each with
  Samsara's clocks (including 0767's `cycleTomorrowMs` and `cycleStartedAt`), the eight log days of duty periods
  (M28, U64) and the log's time zone (U63), every one of them a value or `{ unknownWhy }`; the stops in order, each
  with its window and the leg's drive time (LOG-4), marked `current` (the load hauled now, spending the same clocks)
  or `candidate`; and the stop times by kind with their basis (M31), so a replay at the median or at nine in ten
  says which it ran.
- `HosTripPlan`: each stop's arrival, the start of its work (the truck waits when early, and the 14-hour window
  runs through the wait), departure, `inside | late | no_window`, `lateByMs` (what LOG-19 reads for the smallest
  move) and `waitMs`; the rests and breaks placed, each citing the paragraph of 49 CFR 395 that required it;
  `reachesEveryStop` (exactly what LOG-3's rule reads: every candidate stop inside or without a window); each
  driver's hours after the last stop; the cycle figure for tomorrow beside Samsara's (E48); the facts not used.
- `HosRuleRef` lists only the paragraphs §5.10 plans by. The exceptions it rules out (split sleeper, adverse
  conditions, short haul) are absent, so no plan can cite them.
- `HOS_CLOCK_FRESH_MS` = 15 minutes (§5.10's last row) and `HOS_TRIP_PLAN_UNIT` (`hos_trip_plan`, version 1).

## Checked

`packages/shared` vitest on `src/dispatch/hours` (4 tests); `pnpm --filter @silvicom/shared typecheck`; the api
typecheck once before the push.
