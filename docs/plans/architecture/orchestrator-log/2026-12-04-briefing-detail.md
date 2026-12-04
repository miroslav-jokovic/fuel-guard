# 2026-12-04 — ORC-R1 detail: the briefing names the trucks, trailers and drivers (no migration)

- **Asked by the owner, 2026-12-04:** "the daily briefings are not precise — we need the trucks and the drivers in
  them that were idling, the trucks, trailers and drivers that had low tire pressure, and more precise daily data.
  The form is OK; they need more detail."
- **Branch:** `claude/briefing-detail`, from `origin/main` at `bc32ea662`.
- **Migration:** none. Every row comes from tables already on staging and production.

## What changes in the email (and on the Briefings page, which shows the same record)

The prose and "The figures" stay as they were. Under them, two lists:

1. **Trucks that idled** — every truck with an hour or more of idle in the period, most idle first, with the
   driver(s) its idle was attributed to, idle hours, avoidable hours, avoidable dollars (only to a reader who can
   view `accounting`, Q-LM-F1) and idle as a percent of engine-on. Capped at 40 rows; the note says how many more
   the Idling page has and how many idled less than an hour.
2. **Tire pressure** — one row per truck with Samsara's tire-pressure alert and per trailer with the ATIS tire
   lamp, still-on first, then hours on: unit, type, truck, driver, times it came on, hours on inside the period,
   on or off now.

Three new fact lines feed the summary writer: trucks idled and how many over an hour; the three most idle trucks
with their drivers; the truck and trailer tire counts with how many are still on.

## Where each row comes from (D-AIN4: a page's figure, never recomputed)

- **Idle:** `readIdleTruckBoard` (idle module) — `computeIdleBreakdown` over the Idling page's own reads, plus
  the drivers from the SAME rollup rows' `attributed_driver_id` (the Drivers tab's attribution). The headline idle
  figure now comes from the same read, so the headline and the list cannot disagree.
- **Truck tires:** `samsara_warnings` source `alert` whose `detail.triggerIds` holds Samsara trigger 1043
  (`TIRE_PRESSURE_TRIGGER`). Measured: the only configuration with it is "Tire Pressure Low or Leak – J1939/R141",
  73 incidents in 60 days. Found by trigger id, never by the configuration's name.
- **Trailer tires:** `samsara_warnings` source `atis`, lamp episodes shorter than the desk's ATIS minimum
  (10 minutes, read from `FIXED_RULES`) left out, so the email and the desk agree on what a leak is.
- **Names:** roster's `readSamsaraSubjects`, the Follow-ups desk's own read: a trailer's truck is
  `trailers.assigned_vehicle_id` (the daily GPS pairing tier) and its driver is that truck's; a truck alert's
  driver is Samsara's driver on the incident, else the truck's assigned driver; a shared yard login is never named
  (Q-WD17). New boundary edge `insights -> roster`, reason in `check-feature-boundaries.mjs`.

## Who sees which list

The idle list goes to a reader who can open the Idling page; the tire list to a reader who can open the
Follow-ups desk, where tire warnings are worked. Neither is shown as a zero to a reader who cannot.

## A false zero caught in the production dry run

A read-only dry run of the 12/03 briefing against production (nothing sent) showed most trucks at "0.0 h
avoidable". The Idling page's fleet headline counts avoidable idle only for `confident` trucks — "whether we can
BLAME the truck" (`computeIdleBreakdown`) — 45 of 169 that day. A truck outside that set has an avoidable number
in the math that the headline refuses to claim, so the list says **Not judged** for it, never 0.0 h / $0 and
never a number the headline left out. The list and the headline now apply one rule.

12/03 in production: 157 trucks idled, 72 for an hour or more (top: 12.3 h); 11 trucks with a tire alert and
19 trailers with the lamp on, 5 still on at the time of the run.

## Open

- **Q-BD1 — the GPS pairing names a trailer's truck.** It is the daily tier (`SAMSARA_TRAILER_PAIRING_SYNC_HOURS`),
  and McLeod's load trailer disagreed with it on 72 of 114 trucks when measured 2026-10-19 (TRAILER-LINK-PLAN).
  The list says so ("the truck it is paired with now"). Candidates: (a) keep GPS — it is where the trailer
  physically is; (b) McLeod's load trailer at the lamp's time; (c) show both. Recommendation: (a) until the
  pairing's freshness is re-measured, because a tire is a physical fact.
  **Ruled 2026-12-04 on measurement — neither (a) nor (b): GPS at the lamp's moment, recorded on the episode.**
  See `2026-12-04-q-bd1-trailer-truck.md`.
- **Truck tires are Samsara's alert, not the readings.** The per-position pressure feed (ORC-P3, patch not
  merged) would give the low tire's position and PSI; when it lands, the list can name the tire.
