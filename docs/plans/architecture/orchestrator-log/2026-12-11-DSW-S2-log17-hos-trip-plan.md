# DSW LOG-17 — the hours model, `packages/shared/src/dispatch/hours/planHosTrip.ts`

Dispatch workers, Build 1, 2026-12-11, lane HOURS (board orders-v 1, step 2). Plan: `../DISPATCH-WORKERS-PLAN.md`
§5.10 (the table the safety office signs), §5.3 (LOG-17's row), D-DSW67. Contract: PR 3320. No migration. Nothing
a person sees changes; nothing runs it yet (the flow is F1b's and S0's).

## Built

- `planHosTrip(input)`: pure (D-DSW16). Carries each driver's Samsara clocks forward from `asOf` leg by leg and stop
  by stop, driving as far as every limit allows and then stopping for what the limit needs — 30 minutes for the
  break (395.3(a)(3)(ii)), 10 consecutive hours for the 11-hour drive (395.3(a)(3)(i)) or the 14-hour window
  (395.3(a)(2)), the next log midnight that returns hours for the cycle (395.3(b)(2)). Each pause cites its rule.
  Driving first gives the earliest arrival these rules allow, so a stop it reaches late no plan reaches in time.
- `hosCycle.ts`: the log's midnights in the driver's zone (DST through `calendarDay.ts`), the on-duty time of the
  day leaving the eight read from the duty periods (M28), nothing returned for time before the last restart
  (Samsara's `cycle_started_at`, or a 34-hour run in the log), and LOG-17's own figure for tomorrow, checked
  against Samsara's (E48).
- Stricter than the rule on purpose (D-DSW67, written in the file's header): rest is 10 consecutive hours only; the
  minutes since the clock was read are spent as driving unless the log shows the driver off; a wait under 10 hours
  is on duty; a team's off driver stays in the berth; hours a midnight returns are added at the end of the leg that
  crosses it; a period of unknown status returns nothing. A trip past seven days is unknown: a later midnight would
  return a day that is only in the plan.
- Unknown on §5.10's last row: no clock, a clock over 15 minutes old, no duty periods in eight days, a log zone not
  known (U63, until the samsara module stores it) or not a zone, the cycle for tomorrow off Samsara's by more than
  `HOS_CYCLE_AGREE_MS`.
- `HOS_CYCLE_AGREE_MS` is 15 minutes, provisional: the freshness bound reused, not a measurement. The replay (step 3,
  U63) measures the spread and sets it.

## Checked

`packages/shared` vitest `src/dispatch/hours` (both sides of every rule: break 8 h / 8 h + 1 min; 30 / 29 minutes
at a dock; drive 11 h / 11 h + 1 min; window 5 h / 5 h + 1 min; wait 9 h 59 / 10 h; window close exact / + 1 min;
cycle 2 h / 3 h with the midnight's return; restart; cycle check agree / + 1 min; team 16 h / 16 h + 1 min; a driver
mid-rest; clock 15 / 16 minutes old; the unknown inputs). `pnpm --filter @silvicom/shared typecheck`, the api
typecheck once before the push.
