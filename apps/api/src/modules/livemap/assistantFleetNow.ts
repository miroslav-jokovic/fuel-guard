import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { assistantCapability } from "../../lib/assistantCapability.js";
import type { LiveMapVehicle, VehicleMapState } from "@silvicom/shared";
import { readLiveMapBoardCached } from "./liveMapBoardCache.js";

/**
 * The assistant's `fleet_now` tool (F21 R6b, 2026-11-10): the live map's board, asked in words. "How
 * many drivers are moving right now" was asked in production and could not be answered: no tool read
 * positions.
 *
 * ── WHY IT CALLS `readLiveMapBoardCached` AND NOTHING ELSE ───────────────────────────────────────
 * That is `GET /api/livemap/positions`, the Dashboard's Dispatch tab, and the same 5-second cache. Each
 * truck's state (moving, stopped, parked, offline) is `deriveVehicleState`, computed ONCE on the board
 * "so the map and any other reader cannot disagree" (`livemapContract.ts`). This file only counts the
 * board's rows by that state and lists the ones asked for. It never re-derives a state from a speed,
 * because a second rule would put a truck the map shows parked in the assistant's "moving" count.
 *
 * Gated as its page is: `dispatch` bought, then `dispatch: view` (`assistantContract.ts`).
 *
 * ORG-SCOPED: the board reader filters `org_id` on every read.
 */

export const FLEET_NOW_STATES = ["moving", "stopped", "parked", "offline"] as const satisfies readonly VehicleMapState[];
/** Trucks listed per answer. A fleet is ~200; the count is always whole, the list is a sample. */
export const MAX_FLEET_NOW_TRUCKS = 25;

export interface AssistantFleetNowInput {
  state?: unknown;
  limit?: unknown;
  units?: unknown;
}

const truck = (v: LiveMapVehicle) => ({
  unit: v.unitNumber,
  driver: v.driver?.name ?? null,
  state: v.state,
  speed_mph: v.position.speedMph,
  location: v.position.formattedLocation,
  // How old the position is, in seconds, against the board's own clock (`generatedAt`).
  position_age_seconds: v.ageSeconds,
  in_shop: v.inShop,
  load: v.load?.ref ?? null,
  next_stop: v.load?.nextStop ? [v.load.nextStop.city, v.load.nextStop.state].filter(Boolean).join(", ") || null : null,
  // The board's own fuel pair (the roster's `toFuel`), aged against the board's clock — what the map's card shows.
  // D-AIN14 (2026-12-07): "is 639 moving and how much fuel" was answered with neither.
  fuel_percent: v.fuel?.percent ?? null,
  fuel_read_at: v.fuel?.at ?? null,
});

export async function assistantFleetNow(admin: SupabaseClient, orgId: string, input: AssistantFleetNowInput): Promise<unknown> {
  const board = await readLiveMapBoardCached(admin, orgId);
  const state = (FLEET_NOW_STATES as readonly string[]).includes(String(input.state)) ? (input.state as VehicleMapState) : null;
  const limit = Math.min(Math.max(Math.trunc(Number(input.limit)) || MAX_FLEET_NOW_TRUCKS, 1), MAX_FLEET_NOW_TRUCKS);

  const counts = Object.fromEntries(FLEET_NOW_STATES.map((s) => [s, 0])) as Record<VehicleMapState, number>;
  const withDriver = Object.fromEntries(FLEET_NOW_STATES.map((s) => [s, 0])) as Record<VehicleMapState, number>;
  for (const v of board.vehicles) {
    counts[v.state] += 1;
    if (v.driver) withDriver[v.state] += 1;
  }

  const result: Record<string, unknown> = {
    source: "Live map (Dashboard, Dispatch tab), the same board and the same truck states that map shows",
    as_of: board.generatedAt,
    scope: board.scopeReason,
    trucks_on_map: board.vehicles.length,
    by_state: counts,
    // "How many DRIVERS are moving" is the trucks moving with a driver assigned.
    with_a_driver_by_state: withDriver,
    in_shop: board.vehicles.filter((v) => v.inShop).length,
    // Not retired, but never positioned (no gateway yet): counted, never silently absent (LS3).
    trucks_never_positioned: board.untracked.length,
    state_rules: {
      stopped_below_mph: board.bounds.stoppedSpeedMph,
      offline_after_seconds_silent: board.bounds.offlineBoundSeconds,
    },
  };
  // Named trucks ("is 748 moving", 2026-11-13, unanswered): those rows, whatever their state. A unit the board
  // does not hold is said by name — never positioned, retired, or not ours — rather than silently missing.
  const units = Array.isArray(input.units) ? input.units.map((u) => String(u).trim()).filter(Boolean) : [];
  if (units.length) {
    const wanted = new Set(units);
    result.trucks = board.vehicles.filter((v) => wanted.has(v.unitNumber)).slice(0, MAX_FLEET_NOW_TRUCKS).map(truck);
    const found = new Set((result.trucks as { unit: string }[]).map((t) => t.unit));
    const missing = units.filter((u) => !found.has(u));
    if (missing.length) result.trucks_not_on_map = missing;
    return result;
  }
  if (state) {
    const rows = board.vehicles.filter((v) => v.state === state);
    result.trucks = rows.slice(0, limit).map(truck);
    if (rows.length > limit) result.trucks_note = `${limit} of ${rows.length} ${state} trucks listed.`;
  }
  return result;
}

// ── AIN-1 (D-AIN3, F21 D-AI2): the assistant's capability for this read, declared beside it ──────────
// The words the model is shown and the Zod its arguments are parsed with; the wire schema is derived
// (`lib/assistantCapability.ts`). Moved verbatim from `insights/askTools.ts`, where it was hand-written.
export const fleetNowCapability = assistantCapability({
  name: "fleet_now",
  description:
    "Right now, from the live map: how many trucks are moving, stopped (engine on, not moving), parked or offline, " +
      "how many of each have a driver assigned ('how many drivers are moving'), how many are in the shop, and how many " +
      "trucks have never sent a position. Set state to list those trucks (unit, driver, speed, location, load, next " +
      "stop, position age, fuel level). Set units to ask about named trucks ('is 748 moving', 'where is 639'). Always say the as_of time. The states are the live map's own; never re-judge them from speed.",
  input: z.object({
    state: z.enum(FLEET_NOW_STATES).describe("List the trucks in this state.").optional(),
    limit: z.number().int().describe(`How many trucks to list (at most ${MAX_FLEET_NOW_TRUCKS}).`).optional(),
    units: z.array(z.string()).describe("Truck unit numbers to report on, e.g. [\"748\"]; state and limit are then ignored.").optional(),
  }),
  run: (admin, orgId, input) => assistantFleetNow(admin, orgId, input),
});
