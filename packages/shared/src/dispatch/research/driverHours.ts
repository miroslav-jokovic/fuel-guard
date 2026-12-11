/**
 * RES-3 `driver_hours` — for each driver on the truck, the facts the hours model reads: Samsara's four clocks
 * with its cycle figure for tomorrow, the driver's duty periods of the last eight days, and the zone their log
 * days start in (DISPATCH-WORKERS-PLAN §5.2, D-DSW67, E48, O12). The answer half: pure, with `now` passed in
 * (D-DSW16), over the samsara module's clocks and duty periods.
 *
 * ── ONE SHAPE, THE HOURS MODEL'S (board ruling, 2026-12-11) ─────────────────────────────────────
 * It answers exactly LOG-17's input, `HosDriverFacts[]` (`dispatch/hours/hosTripPlan.ts`, owned by HOURS), one per
 * driver on the truck, and nothing else. Each fact is unknown on its own, so the model can name which one it
 * lacked; the unit as a whole is unknown only when no driver is seated.
 *
 * ── EACH DRIVER SEPARATELY (D-DSW67) ─────────────────────────────────────────────────────────────
 * A team is two drivers with two sets of clocks, never one sum. The board reads the first seat's clocks only
 * (E48); this unit is given every seat.
 *
 * ── WHEN EACH FACT IS UNKNOWN ────────────────────────────────────────────────────────────────────
 * - The clock: no row for the driver; a clock older than `HOS_CLOCK_FRESH_MS` (the hours model's own bound, the
 *   same three polls the board uses); or Samsara sent one of the four clocks empty. A missing cycle figure for
 *   tomorrow is NOT unknown: LOG-17 names it as a fact not used (O12).
 * - The duty periods: only when the read failed. An empty list is "no periods", which the model makes unknown
 *   itself (§5.10); this unit does not decide it twice.
 * - The log time zone: always, until U63 says where it is read (board ruling on HOURS Q3).
 */
import { normalizeHosStatus } from "../../hos.js";
import { HOS_CLOCK_FRESH_MS, type HosClockFact, type HosDriverFacts, type HosDutyPeriod } from "../hours/hosTripPlan.js";
import { unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const DRIVER_HOURS_UNIT = unitMeta("driver_hours", 1);

/**
 * How far back the duty periods are read: the 8 days of the 70-hour rule this fleet runs (49 CFR 395.3(b)(2),
 * D-FP2). Eight whole days before `now` reach back past the start of the oldest log day in any zone, since that
 * day began at most 8 × 24 hours ago.
 */
export const DUTY_PERIOD_DAYS = 8;
const DAY_MS = 86_400_000;

export const dutyPeriodsFrom = (now: Date): string => new Date(now.getTime() - DUTY_PERIOD_DAYS * DAY_MS).toISOString();

/** A clocks row as the samsara module reads it, with 0767's two cycle fields. */
export interface DriverClockRow {
  status: string;
  driveRemainingMs: number | null;
  shiftRemainingMs: number | null;
  cycleRemainingMs: number | null;
  breakRemainingMs: number | null;
  cycleTomorrowMs: number | null;
  cycleStartedAt: string | null;
  fetchedAt: string;
}

export interface DriverHoursSeat {
  driverId: string;
  clock: DriverClockRow | null;
  /** The duty periods read for the driver over `DUTY_PERIOD_DAYS`, or the read's failure. */
  periods: { ok: true; rows: ReadonlyArray<{ status: string; startedAt: string; endedAt: string | null }> } | { ok: false; error: string };
}

function clockFact(driverId: string, c: DriverClockRow | null, now: Date): UnitAnswer<HosClockFact> {
  if (!c) return unknownAnswer(`driver ${driverId}: no HOS clock on file`);
  if (now.getTime() - Date.parse(c.fetchedAt) > HOS_CLOCK_FRESH_MS) {
    return unknownAnswer(`driver ${driverId}: the HOS clock is older than ${HOS_CLOCK_FRESH_MS / 60_000} minutes`);
  }
  const { driveRemainingMs: d, shiftRemainingMs: s, breakRemainingMs: b, cycleRemainingMs: y } = c;
  if (d == null || s == null || b == null || y == null) return unknownAnswer(`driver ${driverId}: Samsara sent an empty clock`);
  return {
    dutyStatus: normalizeHosStatus(c.status),
    driveLeftMs: d,
    shiftLeftMs: s,
    breakLeftMs: b,
    cycleLeftMs: y,
    cycleTomorrowMs: c.cycleTomorrowMs,
    cycleStartedAt: c.cycleStartedAt,
    fetchedAt: c.fetchedAt,
  };
}

function dutyPeriods(driverId: string, p: DriverHoursSeat["periods"]): UnitAnswer<HosDutyPeriod[]> {
  if (!p.ok) return unknownAnswer(`driver ${driverId}: the duty periods could not be read`);
  return [...p.rows]
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
    .map((r) => ({ status: normalizeHosStatus(r.status), startedAt: r.startedAt, endedAt: r.endedAt }));
}

export function driverHours(input: { unitNumber: string; seats: readonly DriverHoursSeat[] }, now: Date): UnitAnswer<HosDriverFacts[]> {
  if (input.seats.length === 0) return unknownAnswer(`truck ${input.unitNumber}: no driver seated`);
  return input.seats.map((s) => ({
    driverId: s.driverId,
    clock: clockFact(s.driverId, s.clock, now),
    dutyPeriods: dutyPeriods(s.driverId, s.periods),
    logTimeZone: unknownAnswer("the zone a driver's log days start in is not read yet (U63)"),
  }));
}
