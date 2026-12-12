/**
 * LOG-4 `trip_math` — empty miles, loaded miles and drive time for each leg of one truck's trip to one load
 * (DISPATCH-WORKERS-PLAN §5.3). Run twice in a flow (§5.7): first on 360's own estimate for every load, then on
 * routed figures (RES-14) for the loads still standing, so routing is paid for only on the few that survive.
 *
 * ── 360'S OWN ESTIMATE IS THE BOARD'S, NOT A SECOND ONE ───────────────────────────────────────────
 * The estimate is the dispatch board's v1 basis (`boardMiles`: straight line × `BOARD_ROAD_FACTOR`; drive time
 * at `BOARD_PLANNING_MPH`, D-DB4). A second estimate here could tell a dispatcher a different distance for the
 * same leg than the board beside it; when Q-DB4 re-measures that basis, both move together.
 *
 * ── WHAT IT DOES NOT DO ───────────────────────────────────────────────────────────────────────────
 * When the truck arrives and what hours are left are LOG-17's: an arrival on a trip longer than a shift cannot
 * be computed without the rests. LOG-4's legs are LOG-17's `legDriveMs`, stop by stop.
 *
 * ── ONE BASIS PER ANSWER ──────────────────────────────────────────────────────────────────────────
 * A routed answer is routed on every leg. If routing failed for one leg, the routed answer is unknown with that
 * leg named; a sum of routed and estimated legs would read as a routed figure and be neither (D-DSW18).
 *
 * Pure (D-DSW16).
 */
import { boardMiles, BOARD_PLANNING_MPH } from "../../dispatchBoard.js";
import { isUnknown, unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const TRIP_MATH_UNIT = unitMeta("trip_math", 1);

const HOUR_MS = 3_600_000;

export interface TripPoint {
  lat: number | null;
  lng: number | null;
}

export interface TripStop extends TripPoint {
  stopId: string;
  kind: "pickup" | "delivery";
}

/** One leg as RES-14 routes it. */
export interface RoutedLeg {
  miles: number;
  driveMs: number;
}

export interface TripLeg {
  /** The stop the leg ends at. */
  toStopId: string;
  /** `empty`: the truck's free place to the first pickup. `loaded`: every leg after it. */
  kind: "empty" | "loaded";
  miles: number;
  driveMs: number;
}

export interface TripMath {
  basis: "estimate" | "routed";
  legs: TripLeg[];
  emptyMiles: number;
  loadedMiles: number;
  driveMs: number;
}

export interface TripMathInput {
  truckUnitNumber: string;
  loadId: string;
  /** Where the truck is free (RES-1). Unknown or without coordinates → the trip cannot be measured. */
  freePlace: UnitAnswer<TripPoint>;
  /** The load's stops in the order the truck reaches them; the first is a pickup. */
  stops: readonly TripStop[];
  /**
   * Absent: measure on 360's own estimate. Present: one RES-14 answer per leg, in the same order as `stops`
   * (leg i ends at stop i).
   */
  routed?: ReadonlyArray<UnitAnswer<RoutedLeg>>;
}

const driveMsAt = (miles: number): number => Math.round((miles / BOARD_PLANNING_MPH) * HOUR_MS);

/** LOG-4. Pure; the same input gives the same answer. */
export function tripMath(input: TripMathInput): UnitAnswer<TripMath> {
  const who = `truck ${input.truckUnitNumber} to load ${input.loadId}`;
  if (input.stops.length === 0) return unknownAnswer(`${who}: the load has no stops`);
  if (input.stops[0]?.kind !== "pickup") return unknownAnswer(`${who}: the load's first stop is not a pickup`);
  if (input.stops[input.stops.length - 1]?.kind !== "delivery") return unknownAnswer(`${who}: the load's last stop is not a delivery`);

  let legs: Array<{ miles: number; driveMs: number }>;
  let basis: TripMath["basis"];
  if (input.routed) {
    basis = "routed";
    if (input.routed.length !== input.stops.length) {
      return unknownAnswer(`${who}: ${input.routed.length} routed legs for ${input.stops.length} stops`);
    }
    legs = [];
    for (const [i, leg] of input.routed.entries()) {
      if (isUnknown(leg)) return unknownAnswer(`${who}: routing failed for the leg to stop ${input.stops[i]?.stopId} (${leg.unknownWhy})`);
      if (!(leg.miles >= 0) || !(leg.driveMs >= 0)) return unknownAnswer(`${who}: the routed leg to stop ${input.stops[i]?.stopId} is not a distance`);
      legs.push(leg);
    }
  } else {
    basis = "estimate";
    const from = input.freePlace;
    if (isUnknown(from)) return unknownAnswer(`${who}: the truck's free place is unknown (${from.unknownWhy})`);
    if (from.lat == null || from.lng == null) return unknownAnswer(`${who}: the truck's free place has no coordinates`);
    legs = [];
    let at = { lat: from.lat, lng: from.lng };
    for (const stop of input.stops) {
      const miles = boardMiles(at, [stop]);
      if (miles == null) return unknownAnswer(`${who}: stop ${stop.stopId} has no coordinates`);
      legs.push({ miles, driveMs: driveMsAt(miles) });
      at = { lat: stop.lat as number, lng: stop.lng as number };
    }
  }

  const tripLegs: TripLeg[] = legs.map((l, i) => ({
    toStopId: (input.stops[i] as TripStop).stopId,
    kind: i === 0 ? "empty" : "loaded",
    miles: l.miles,
    driveMs: l.driveMs,
  }));
  const sum = (k: "miles" | "driveMs", kind?: TripLeg["kind"]) =>
    tripLegs.filter((l) => !kind || l.kind === kind).reduce((n, l) => n + l[k], 0);
  return { basis, legs: tripLegs, emptyMiles: sum("miles", "empty"), loadedMiles: sum("miles", "loaded"), driveMs: sum("driveMs") };
}
