/**
 * RES-3 `driver_hours` — each driver's drive, shift, cycle and break time left, their duty periods of the last
 * eight days, and Samsara's own cycle figure for tomorrow (DISPATCH-WORKERS-PLAN §5.2, D-DSW67, E48, O12).
 * The answer half: pure, over the samsara module's clocks (`driver_hos_clocks`) and duty periods
 * (`readDutySegments`), with `now` passed in (D-DSW16). LOG-17 (`hos_trip_plan`) is the reader of all of it.
 *
 * ── EACH DRIVER SEPARATELY (D-DSW67) ─────────────────────────────────────────────────────────────
 * A team is two drivers with two sets of clocks, never one sum: the board reads the first seat's clocks only
 * (`livemap/dispatchBoard.ts`, E48) and adds a team together (§2.3, DSW-P0a). So this unit is given every
 * seat, answers per seat, and is unknown as a whole when any seat is: a team planned on one driver's clocks
 * is planned wrong.
 *
 * ── UNKNOWN, AND WHEN (§5.2) ─────────────────────────────────────────────────────────────────────
 * - The truck has no driver seated: there are no clocks to carry forward.
 * - A seat has no clock row at all (no Samsara id, or Samsara never reported the driver).
 * - A clock older than the board's bound (`BOARD_HOS_STALE_MS`, three polls): the same rule the board shows
 *   by (`freshHos`), so the unit and the board agree on what "now" is.
 * - No duty periods in the last eight days: the cycle's hours come back day by day out of those periods
 *   (D-DSW67, M28), and a driver with none cannot be carried through a midnight.
 */
import type { DispatchBoardHos } from "../../dispatchBoardContract.js";
import { freshHos } from "../../dispatchBoard.js";
import { isUnknown, unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const DRIVER_HOURS_UNIT = unitMeta("driver_hours", 1);

/**
 * The days of duty periods carried: the 70-hour, 8-day rule this fleet runs (49 CFR 395.3(b)(2); D-FP2,
 * `smartFueling/solver.ts`). Exported so LOG-17's cycle reads this window rather than restating it.
 */
export const DUTY_HISTORY_DAYS = 8;
const DAY_MS = 86_400_000;

/** The clocks row as stored, with the two cycle fields 0767 added (O12). */
export type DriverClock = DispatchBoardHos & {
  /** Samsara's cycle time left at the start of tomorrow (`cycleTomorrowDurationMs`); null until it reports it. */
  cycleTomorrowMs: number | null;
  /** When Samsara counts the driver's current cycle as begun (`cycleStartedAtTime`). */
  cycleStartedAt: string | null;
};

/** One duty period, as `readDutySegments` returns it. */
export interface DutyPeriod {
  status: string;
  startedAt: string;
  endedAt: string | null;
}

export interface DriverHoursSeat {
  driverId: string;
  clock: DriverClock | null;
  /** Periods overlapping the last `DUTY_HISTORY_DAYS`, oldest first. */
  periods: readonly DutyPeriod[];
}

export interface DriverHours {
  driverId: string;
  status: string;
  driveLeftMs: number | null;
  shiftLeftMs: number | null;
  cycleLeftMs: number | null;
  breakLeftMs: number | null;
  /** Samsara's own figure for tomorrow — LOG-17 checks its own against it (D-DSW67); null when not sent. */
  cycleTomorrowMs: number | null;
  cycleStartedAt: string | null;
  clockAt: string;
  periods: DutyPeriod[];
}

/** The first moment of the duty history window. Exported for the api reader, so it asks for exactly this span. */
export const dutyHistoryFrom = (now: Date): string => new Date(now.getTime() - DUTY_HISTORY_DAYS * DAY_MS).toISOString();

function seatHours(seat: DriverHoursSeat, now: Date): UnitAnswer<DriverHours> {
  const c = seat.clock;
  if (!c) return unknownAnswer(`driver ${seat.driverId}: no HOS clock on file`);
  if (!freshHos(c, now)) return unknownAnswer(`driver ${seat.driverId}: the HOS clock is older than 15 minutes`);
  const from = Date.parse(dutyHistoryFrom(now));
  const periods = seat.periods.filter((p) => p.endedAt == null || Date.parse(p.endedAt) > from);
  if (periods.length === 0) return unknownAnswer(`driver ${seat.driverId}: no duty periods in the last ${DUTY_HISTORY_DAYS} days`);
  return {
    driverId: seat.driverId,
    status: c.status,
    driveLeftMs: c.driveRemainingMs,
    shiftLeftMs: c.shiftRemainingMs,
    cycleLeftMs: c.cycleRemainingMs,
    breakLeftMs: c.breakRemainingMs,
    cycleTomorrowMs: c.cycleTomorrowMs,
    cycleStartedAt: c.cycleStartedAt,
    clockAt: c.fetchedAt,
    periods: [...periods],
  };
}

/** Every seated driver's hours; unknown as a whole when the truck has no driver or any seat is unknown. */
export function driverHours(input: { unitNumber: string; seats: readonly DriverHoursSeat[] }, now: Date): UnitAnswer<{ drivers: DriverHours[] }> {
  if (input.seats.length === 0) return unknownAnswer(`truck ${input.unitNumber}: no driver seated`);
  const drivers: DriverHours[] = [];
  for (const seat of input.seats) {
    const h = seatHours(seat, now);
    if (isUnknown(h)) return h;
    drivers.push(h);
  }
  return { drivers };
}
