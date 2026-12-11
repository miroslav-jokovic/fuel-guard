/**
 * RES-1 `truck_state` — where the truck is, where and when it comes free, what it is hauling and how many
 * miles it has left (DISPATCH-WORKERS-PLAN §5.2). The answer half of the unit: pure, over the dispatch
 * board's own row (`readBoardRows`, plan §2.1), with `now` passed in (D-DSW16).
 *
 * ── THE BOARD'S ROW, NOT A SECOND COMPOSITION OF IT ──────────────────────────────────────────────
 * The free place and time are `availableAt`'s and the miles left are `boardEtaAlong`'s, as the board shows
 * them to a dispatcher. Re-deriving them here would be a second answer to "when is this truck free" that
 * could disagree with the board on the same truck. The board's two known errors — rest already taken not
 * credited, a team's clocks added together — are the board plan's to correct (DSW-P0a, O4), and nothing
 * resting on this unit is shown before they are (§9 DSW-S2).
 *
 * ── UNKNOWN, AND WHEN (D-DSW18) ──────────────────────────────────────────────────────────────────
 * - No position, or one older than the live map's offline bound (`OFFLINE_BOUND_SECONDS`, the row's own
 *   `noGps` flag): every free time but an appointment's is measured from that position, and a search drawn
 *   from where a truck was an hour ago is drawn from the wrong place.
 * - No free time: the last stop has neither an appointment nor an estimate the board could make.
 * - A free time already in the past while the load is not delivered: the appointment has gone by and the
 *   board had no estimate to put after it (a stop without coordinates) — a stale estimate, not a time.
 * - A free place with no coordinates: the search window (LOG-1) is drawn around a point.
 */
import type { DispatchBoardAvailable, DispatchBoardRow } from "../../dispatchBoardContract.js";
import { unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const TRUCK_STATE_UNIT = unitMeta("truck_state", 1);

/** The parts of a board row RES-1 reads, so a test or a replay can build one without the rest. */
export type TruckStateRow = Pick<
  DispatchBoardRow,
  "vehicleId" | "unitNumber" | "position" | "current" | "available" | "milesLeft" | "flags"
>;

export interface TruckState {
  vehicleId: string;
  unitNumber: string;
  position: { lat: number; lng: number; place: string | null; sampledAt: string };
  /** Where and when it comes free; `basis` says what set the time (`availableAt`). */
  free: DispatchBoardAvailable & { lat: number; lng: number; at: string };
  /** The load on the truck now, or null when it is empty. */
  currentLoad: { loadId: string; ref: string | null } | null;
  /** Road miles to the last delivery by the board's estimate; 0 for an empty truck. */
  milesLeft: UnitAnswer<number>;
}

export function truckState(row: TruckStateRow, now: Date): UnitAnswer<TruckState> {
  const p = row.position;
  if (!p || row.flags.noGps) {
    return unknownAnswer(p ? `truck ${row.unitNumber}: its newest position is older than the offline bound` : `truck ${row.unitNumber}: no position`);
  }
  const free = row.available;
  if (!free || free.at == null) return unknownAnswer(`truck ${row.unitNumber}: the last stop has no appointment and no estimate`);
  // A free time in the past is "now" only for an empty truck (`availableAt` stamps those with `now`); for a
  // loaded one it is an appointment that has gone by with no estimate after it.
  if (row.current && Date.parse(free.at) < now.getTime()) {
    return unknownAnswer(`truck ${row.unitNumber}: the free time is a past appointment and the load is not delivered`);
  }
  if (free.lat == null || free.lng == null) return unknownAnswer(`truck ${row.unitNumber}: the free place has no coordinates`);

  const milesLeft: UnitAnswer<number> = !row.current
    ? 0
    : row.milesLeft ?? unknownAnswer(`truck ${row.unitNumber}: a stop still ahead has no coordinates`);
  return {
    vehicleId: row.vehicleId,
    unitNumber: row.unitNumber,
    position: { lat: p.lat, lng: p.lng, place: p.place, sampledAt: p.sampledAt },
    free: { ...free, lat: free.lat, lng: free.lng, at: free.at },
    currentLoad: row.current ? { loadId: row.current.loadId, ref: row.current.ref } : null,
    milesLeft,
  };
}
