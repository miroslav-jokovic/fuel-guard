/**
 * LOG-17 `hos_trip_plan` — the contract only: what the hours model reads and what it answers
 * (DISPATCH-WORKERS-PLAN §5.3, §5.10, D-DSW67). The model itself lands in the next HOURS PR; this file
 * lands first because RULES' LOG-3 (the "hours reach every stop" rule) and LOG-19 (`time_match`,
 * D-DSW111, D-DSW119) consume its output, and RSCH's RES-3 (`driver_hours`) produces most of its input.
 * Three lanes code against one shape, so the shape is written once, here (CLAUDE.md "deriving beats
 * restating").
 *
 * ── WHAT IT IS ─────────────────────────────────────────────────────────────────────────────────────
 * The trip's timeline by the written model of §5.10: when each driver reaches each stop, with the rests
 * the rules require; whether that is inside each stop's window; the hours left after the last stop; and
 * the facts it could not use. It is a pure unit (D-DSW16): no reads, no clock — the moment it plans from
 * is `asOf`, given — no randomness. Every number it plans with arrives in its input, so a replay re-runs
 * it on a stored input (D-DSW19) and the safety office signs a function of its input (Q-DSW26).
 *
 * ── TIMES AND DURATIONS ────────────────────────────────────────────────────────────────────────────
 * Instants are ISO-8601 strings with an offset, the way the flow record stores them (D-DSW19) and the
 * clocks arrive (`driver_hos_clocks.fetched_at`). Durations are whole milliseconds, the clocks' own unit
 * (`drive_remaining_ms` …), so a figure is never rounded on its way in.
 *
 * ── UNKNOWN ────────────────────────────────────────────────────────────────────────────────────────
 * The answer is `UnitAnswer<HosTripPlan>`. It is unknown — and LOG-3's hours rule then says no (D-DSW14)
 * — on §5.10's last row: a clock older than `HOS_CLOCK_FRESH_MS`, a driver with no duty periods in the
 * last eight days, a log day it cannot place (U63), or its cycle figure for tomorrow disagreeing with
 * Samsara's (E48). A fact that is missing but NOT required (Samsara's figure for tomorrow before the
 * collector stores it, O12) does not make the answer unknown: it is named in `factsNotUsed`.
 */
import type { HosStatus } from "../../hos.js";
import { unitMeta, type UnitAnswer } from "../unit.js";

/** LOG-17's key and version in the flow record (D-DSW16, D-DSW19). The version goes up when a rule changes. */
export const HOS_TRIP_PLAN_UNIT = unitMeta("hos_trip_plan", 1);

/** §5.10's last row: a clock older than this is not used, and the answer is unknown. */
export const HOS_CLOCK_FRESH_MS = 15 * 60_000;

/**
 * The paragraphs of 49 CFR 395 the model plans by (§5.10, read 2026-12-09). Every planned rest, break and
 * limit in the answer cites one, so the safety office reads the plan against the table it signs.
 * The exceptions §5.10 rules out — 395.1(g)(1)(ii)'s split, 395.1(b)(1)'s adverse conditions,
 * 395.1(e)(1)'s short haul — are absent on purpose: a plan can never cite them.
 */
export type HosRuleRef =
  | "395.3(a)(1)" // 10 consecutive hours off before driving
  | "395.3(a)(2)" // no driving after the 14th hour on duty
  | "395.3(a)(3)(i)" // 11 hours of driving in that window
  | "395.3(a)(3)(ii)" // 30 minutes not driving after 8 hours of driving
  | "395.3(b)(2)" // 70 hours on duty in 8 consecutive days (D-FP2)
  | "395.3(c)(2)" // a 34-hour restart, counted only when the log or booked time off holds it
  | "395.1(g)(1)(i)"; // a team: the other driver's rest counts only as 10 consecutive hours in the berth

// ── Input ────────────────────────────────────────────────────────────────────────────────────────────

/** One driver's Samsara clocks (RES-3, from `driver_hos_clocks`), exactly as stored. */
export interface HosClockFact {
  dutyStatus: HosStatus;
  driveLeftMs: number;
  shiftLeftMs: number;
  breakLeftMs: number;
  cycleLeftMs: number;
  /** Samsara's cycle time for tomorrow (0767, O12). Null until the collector writes it: then not checked, and named. */
  cycleTomorrowMs: number | null;
  /** When the current cycle began, i.e. the last 34-hour restart (0767). Null = not read yet, never "none". */
  cycleStartedAt: string | null;
  /** When the collector read the clock. Older than `HOS_CLOCK_FRESH_MS` at `asOf` → unknown. */
  fetchedAt: string;
}

/** One duty period from the driver's log (`hos_duty_segments` via `readDutySegments`, M28). */
export interface HosDutyPeriod {
  status: HosStatus;
  startedAt: string;
  /** Null for the period still open. */
  endedAt: string | null;
}

/** One driver on the truck, with every fact LOG-17 reads about them. Each fact may itself be unknown (RES-3). */
export interface HosDriverFacts {
  driverId: string;
  clock: UnitAnswer<HosClockFact>;
  /** The driver's duty periods over the eight log days before `asOf` (U64). An empty list is not unknown: it is "no periods", which §5.10 makes unknown. */
  dutyPeriods: UnitAnswer<HosDutyPeriod[]>;
  /** The IANA zone the driver's log days start in (their home terminal's). Unknown until U63 says where it is read. */
  logTimeZone: UnitAnswer<string>;
}

/** Where a stop's window comes from. A firm appointment is a window whose two ends are equal. */
export interface HosStopWindow {
  earliest: string;
  latest: string;
}

export type HosStopKind = "pickup" | "delivery";

/** One stop of the trip, in the order the truck reaches it. */
export interface HosTripStop {
  /** The caller's id for the stop (McLeod stop, posting stop), handed back on the plan's stop. */
  stopId: string;
  kind: HosStopKind;
  /**
   * `current`: a stop of the load the truck hauls now, before it is free (RES-1, RES-7). `candidate`: a stop of
   * the load being planned. The current load's stops are planned the same way — they spend the same clocks —
   * but only a candidate stop's fit decides LOG-3's rule.
   */
  load: "current" | "candidate";
  /** Null when the stop has no time at all (a "first come, first served" stop with no hours posted): it is never late. */
  window: HosStopWindow | null;
  /** The driving that reaches this stop from the previous one, or from the truck's position for the first (LOG-4). */
  legDriveMs: number;
}

/** Time spent at a stop, by kind (M31: p75 of the drivers' logged gaps, read again each month). */
export interface HosStopTimes {
  pickupMs: number;
  deliveryMs: number;
  /** Where the figures came from, kept on the plan so a replay at the median or at nine in ten says which it ran. */
  basis: string;
}

/** Everything LOG-17 is given. Nothing else is read (D-DSW16). */
export interface HosTripPlanInput {
  /** The moment the plan starts from — the time the clocks are carried forward from. Given, never read (D-DSW16). */
  asOf: string;
  /** One driver, or two for a team (§5.10's team row). */
  drivers: [HosDriverFacts] | [HosDriverFacts, HosDriverFacts];
  stops: HosTripStop[];
  stopTimes: HosStopTimes;
}

// ── Output ───────────────────────────────────────────────────────────────────────────────────────────

/** A stop the model placed in time. */
export interface HosStopPlan {
  stopId: string;
  kind: HosStopKind;
  load: "current" | "candidate";
  /** When the truck reaches the stop, after every rest and break the rules require on the way. */
  arriveAt: string;
  /** When the stop's work starts: `arriveAt`, or the window's opening when the truck is early (the 14-hour window runs through the wait, 395.3(a)(2)). */
  workStartsAt: string;
  /** When the truck leaves: `workStartsAt` + the stop time for its kind. */
  departAt: string;
  /**
   * `inside`: work starts inside the window. `late`: it starts after the window closes, by `lateByMs`.
   * `no_window`: the stop has none. Early is never a fit of its own — the truck waits, and that is `inside`.
   */
  fit: "inside" | "late" | "no_window";
  /** How far past `window.latest` work starts; 0 unless `late`. LOG-19 reads it to find the smallest move (D-DSW119). */
  lateByMs: number;
  /** Time spent waiting for the window to open; 0 when not early. */
  waitMs: number;
  /** Which driver drives the leg into this stop (a team swaps; a solo driver is always the one). */
  drivenBy: string;
}

/** A stop in driving the rules require, placed on the timeline. */
export interface HosPlannedPause {
  /** `rest`: 10 consecutive hours off (395.3(a)(1)), or in the berth for a team (395.1(g)(1)(i)). `break`: the 30 minutes of 395.3(a)(3)(ii). */
  kind: "rest" | "break";
  driverId: string;
  startsAt: string;
  endsAt: string;
  /** The rule that made it necessary — the limit the next leg would otherwise cross. */
  rule: HosRuleRef;
  /** Before which stop it falls (the leg it interrupts). */
  beforeStopId: string;
}

/** One driver's clocks when the truck leaves the last stop. */
export interface HosHoursLeft {
  driverId: string;
  driveLeftMs: number;
  shiftLeftMs: number;
  breakLeftMs: number;
  cycleLeftMs: number;
}

/** LOG-17's own cycle figure for tomorrow beside Samsara's (E48). The plan is unknown when they disagree; this records the agreement, for the weekly Shadow figure the safety office is given (§5.10). */
export interface HosCycleCheck {
  driverId: string;
  computedTomorrowMs: number;
  samsaraTomorrowMs: number;
}

/** A fact the model was given or wanted and did not use, with why. Never one that made the answer unknown (that is `unknownWhy`). */
export interface HosFactNotUsed {
  driverId: string | null;
  fact: "cycle_tomorrow" | "cycle_started_at" | "restart_in_log";
  why: string;
}

/** LOG-17's value. */
export interface HosTripPlan {
  stops: HosStopPlan[];
  pauses: HosPlannedPause[];
  /** True when every `candidate` stop is `inside` or `no_window` — LOG-3's hours rule reads exactly this. */
  reachesEveryStop: boolean;
  /** Per driver, after the last stop (§5.3 "the hours left after delivery"). */
  hoursLeftAfter: HosHoursLeft[];
  cycleChecks: HosCycleCheck[];
  factsNotUsed: HosFactNotUsed[];
  /** `HosStopTimes.basis`, carried so a stored plan says which stop times it ran on. */
  stopTimesBasis: string;
}

/** LOG-17's answer (D-DSW18). */
export type HosTripPlanAnswer = UnitAnswer<HosTripPlan>;
