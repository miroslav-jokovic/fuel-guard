import type { SupabaseClient } from "@supabase/supabase-js";
import { BREAKDOWN_POSITION_STALE_SECONDS, type BreakdownOriginSource } from "@silvicom/shared";
import { readVehiclePositions } from "../samsara/index.js";
import { readTrailerPairedVehicle } from "../roster/index.js";

/**
 * Where a broken-down unit is, from what Samsara has already told us (REPAIR-SEARCH-PLAN.md §6.4, RS5b).
 *
 * A truck: its row in `vehicle_positions`, which Samsara's feed refreshes every 5 seconds. A trailer: the
 * position of the truck it is paired with (no current trailer position is stored).
 *
 * ── WHY NO LIVE CALL WHEN THE POSITION IS OLD ─────────────────────────────────────────────────────
 * The plan's first draft read Samsara live when the stored point was older than 15 minutes. Building it
 * showed that call cannot help: the stored row IS Samsara's live feed, refreshed every 5 s, so a point
 * older than 15 minutes means the device stopped reporting — and a live read of a silent device returns
 * that same last point. So the stored point is used, its sample time is kept as `at`, and the case shows
 * its age with "Change location" (plan §8.1: "Location from Samsara is 42 min old"). Nothing is hidden and
 * no second call is spent.
 */
export interface Located {
  lat: number;
  lng: number;
  source: BreakdownOriginSource;
  /** Samsara's own sample time. */
  at: string;
  stale: boolean;
}

export async function locateUnit(
  admin: SupabaseClient,
  orgId: string,
  unit: { kind: "truck" | "trailer"; id: string },
  now: Date = new Date(),
): Promise<Located | null> {
  const vehicleId = unit.kind === "truck" ? unit.id : await readTrailerPairedVehicle(admin, orgId, unit.id);
  if (!vehicleId) return null;
  const { rows } = await readVehiclePositions(admin, orgId);
  const p = rows.find((r) => r.vehicle_id === vehicleId);
  if (!p) return null;
  const ageSeconds = (now.getTime() - Date.parse(p.sampled_at)) / 1000;
  return { lat: p.lat, lng: p.lng, source: "samsara_stored", at: p.sampled_at, stale: ageSeconds > BREAKDOWN_POSITION_STALE_SECONDS };
}
