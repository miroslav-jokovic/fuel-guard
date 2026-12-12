/**
 * RES-5 `driver_home` — where each driver on the truck lives, placed at their city's centre, and the home time
 * booked for them with when it begins (DISPATCH-WORKERS-PLAN §5.2; LOG-6 `home_fit` reads it). The answer
 * half: pure, over the driver's home city and state on file, the matching rows of the open city table
 * (`overture_localities`, 0739), and the driver's live home-time periods (`readLiveHomeTimes`, HT1–HT7).
 *
 * ── A CITY'S CENTRE, NEVER AN ADDRESS (D-DSW99, D-DSW58) ─────────────────────────────────────────
 * Build 1 buys and calls no geocoder, and no driver's address leaves 360. A home is the label point of the
 * city on file, from the open data 360 already holds. The street is never read here.
 *
 * ── UNKNOWN, AND WHEN ────────────────────────────────────────────────────────────────────────────
 * - No home city or state on file.
 * - The city table has no place of that name in that state — a typo, or a place too small to be listed.
 * - It has more than one: two places of one name in one state are two different homes, and picking one is a
 *   guess (D-DSW18).
 * "No home time booked" is an answer, not an unknown (§5.2).
 */
import { isUnknown, unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const DRIVER_HOME_UNIT = unitMeta("driver_home", 1);

export interface DriverHomeSeat {
  driverId: string;
  homeCity: string | null;
  homeState: string | null;
  /** The city table's places named `homeCity` in `homeState`, as the api reader found them. */
  centres: ReadonlyArray<{ lat: number; lng: number }>;
  /** The driver's live home-time periods (`driver_time_off`, provider 360), newest first. */
  timeOff: ReadonlyArray<{ startAt: string; expectedReturnAt: string }>;
}

export interface DriverHome {
  driverId: string;
  home: { city: string; state: string; lat: number; lng: number };
  /** The next or current booked home time; null when none is booked. */
  timeOff: { startsAt: string; returnsAt: string } | null;
}

function seatHome(seat: DriverHomeSeat): UnitAnswer<DriverHome> {
  const city = seat.homeCity?.trim();
  const state = seat.homeState?.trim().toUpperCase();
  if (!city || !state) return unknownAnswer(`driver ${seat.driverId}: no home city on file`);
  if (seat.centres.length === 0) return unknownAnswer(`driver ${seat.driverId}: the home city is not in the city table`);
  if (seat.centres.length > 1) return unknownAnswer(`driver ${seat.driverId}: the home city names ${seat.centres.length} places in that state`);
  const c = seat.centres[0]!;
  // One live period per driver is 0597's rule (D-HT3); the earliest start is taken should two ever be read.
  const first = [...seat.timeOff].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))[0];
  return {
    driverId: seat.driverId,
    home: { city, state, lat: c.lat, lng: c.lng },
    timeOff: first ? { startsAt: first.startAt, returnsAt: first.expectedReturnAt } : null,
  };
}

/** Every seated driver's home; unknown as a whole when the truck has no driver or any seat is unknown. */
export function driverHome(input: { unitNumber: string; seats: readonly DriverHomeSeat[] }): UnitAnswer<{ drivers: DriverHome[] }> {
  if (input.seats.length === 0) return unknownAnswer(`truck ${input.unitNumber}: no driver seated`);
  const drivers: DriverHome[] = [];
  for (const seat of input.seats) {
    const h = seatHome(seat);
    if (isUnknown(h)) return h;
    drivers.push(h);
  }
  return { drivers };
}
