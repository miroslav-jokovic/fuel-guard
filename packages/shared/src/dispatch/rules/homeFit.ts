/**
 * LOG-6 `home_fit` — where and when the load leaves each driver, against home and booked time off
 * (DISPATCH-WORKERS-PLAN §5.3; RES-5, LOG-4, LOG-17). It computes the facts; it does not rank or remove. JDG-2's
 * code rule reads them to choose "the candidate with the fewest empty miles that leaves booked time off intact"
 * (§5.4), and LOG-1 pulls a search toward home when time off is near (D-DSW21).
 *
 * ── ONE ESTIMATE, THE BOARD'S ─────────────────────────────────────────────────────────────────────
 * The drive home is measured on the dispatch board's basis (`boardMiles`, `BOARD_PLANNING_MPH`, D-DB4), and a rest
 * is added the way the board adds one (`BOARD_RESET_MS`, 49 CFR 395.3(a)(1)) when that drive is longer than the
 * driver's drive or shift time left after delivery (LOG-17's `hoursLeftAfter`). It is a planning figure, like the
 * board's ETA, and says so in `basis`; a home is a city's centre, never an address (RES-5, D-DSW99).
 *
 * ── INTACT ────────────────────────────────────────────────────────────────────────────────────────
 * Time off is intact when the driver can be home by the time it starts: the load's last departure plus the drive
 * home (and a rest where one is needed) is at or before `startsAt`. A load that ends after time off has begun
 * breaks it whatever the distance. No time off booked is an answer: `timeOff` null, nothing to keep intact.
 *
 * Pure (D-DSW16). Unknown when the homes, the plan, or the last stop's place are not known.
 */
import { boardMiles, BOARD_PLANNING_MPH, BOARD_RESET_MS } from "../../dispatchBoard.js";
import type { HosTripPlanAnswer } from "../hours/hosTripPlan.js";
import type { DriverHome } from "../research/driverHome.js";
import { isUnknown, unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const HOME_FIT_UNIT = unitMeta("home_fit", 1);

const HOUR_MS = 3_600_000;

export interface HomeFitInput {
  loadId: string;
  homes: UnitAnswer<{ drivers: DriverHome[] }>;
  /** LOG-17's plan for the trip; its last stop's departure is when the load leaves the drivers. */
  plan: HosTripPlanAnswer;
  /** Where the load's last stop is. */
  lastStop: { lat: number | null; lng: number | null };
}

export interface DriverHomeFit {
  driverId: string;
  /** Board-estimate miles from the last stop to the driver's home city. */
  milesHome: number;
  /** Drive time home at the board's planning speed, plus a 10-hour rest when the hours left cannot cover it. */
  timeHomeMs: number;
  restAdded: boolean;
  /** When the driver could be home. */
  homeBy: string;
  /** Null when no time off is booked. */
  timeOff: { startsAt: string; intact: boolean; spareMs: number } | null;
}

export interface HomeFit {
  loadId: string;
  /** When the load leaves the drivers: the last stop's departure (LOG-17). */
  freeAt: string;
  drivers: DriverHomeFit[];
  basis: "board_estimate";
}

/** LOG-6. Pure; the same input gives the same answer. */
export function homeFit(input: HomeFitInput): UnitAnswer<HomeFit> {
  const who = `load ${input.loadId}`;
  if (isUnknown(input.homes)) return unknownAnswer(`${who}: home unknown (${input.homes.unknownWhy})`);
  if (isUnknown(input.plan)) return unknownAnswer(`${who}: hours plan unknown (${input.plan.unknownWhy})`);
  const plan = input.plan;
  const last = plan.stops[plan.stops.length - 1];
  if (!last) return unknownAnswer(`${who}: the hours plan has no stops`);
  const { lat, lng } = input.lastStop;
  if (lat == null || lng == null) return unknownAnswer(`${who}: the last stop has no coordinates`);
  const freeAtMs = Date.parse(last.departAt);

  const drivers = input.homes.drivers.map((d): DriverHomeFit | string => {
    const left = plan.hoursLeftAfter.find((h) => h.driverId === d.driverId);
    if (!left) return `driver ${d.driverId}: no hours left after delivery in the plan`;
    const milesHome = boardMiles({ lat, lng }, [d.home]) as number;
    const driveMs = Math.round((milesHome / BOARD_PLANNING_MPH) * HOUR_MS);
    const restAdded = driveMs > Math.min(left.driveLeftMs, left.shiftLeftMs);
    const timeHomeMs = driveMs + (restAdded ? BOARD_RESET_MS : 0);
    const homeByMs = freeAtMs + timeHomeMs;
    const timeOff = d.timeOff
      ? { startsAt: d.timeOff.startsAt, intact: homeByMs <= Date.parse(d.timeOff.startsAt), spareMs: Date.parse(d.timeOff.startsAt) - homeByMs }
      : null;
    return { driverId: d.driverId, milesHome, timeHomeMs, restAdded, homeBy: new Date(homeByMs).toISOString(), timeOff };
  });
  const missing = drivers.find((d): d is string => typeof d === "string");
  if (missing) return unknownAnswer(`${who}: ${missing}`);
  return { loadId: input.loadId, freeAt: last.departAt, drivers: drivers as DriverHomeFit[], basis: "board_estimate" };
}
