// The idle stops a truck and a driver made in the last days (OPERATIONS-ORCHESTRATOR-PLAN §5, "repeat idlers"; ORC-I1
// part 4): the rows the idling worker's `idle_history` tool summarises (`idleHistoryFacts`, shared). `idle_episodes`
// is this module's table, so its reader lives here; the worker's gatherer calls it once per turn, never per tick.
//
// Two reads, each on an index: the truck's stops by `(org_id, vehicle_id, idle_since)` (0677's unique key) and the
// driver's by `(org_id, idle_since desc)` filtered to the driver. Org-scoped: the service role bypasses RLS.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PastIdleStop } from "@silvicom/shared";

/** Enough for 30 days of one truck or one driver (~10 stops a day measured at worst, 2026-11-30); more says so. */
const ROW_CAP = 1000;
const COLUMNS = "vehicle_id, driver_id, idle_since, idle_minutes, started_lat, started_lng";

interface Row {
  vehicle_id: string;
  driver_id: string | null;
  idle_since: string;
  idle_minutes: number;
  started_lat: number;
  started_lng: number;
}

const toStop = (r: Row): PastIdleStop => ({ vehicleId: r.vehicle_id, driverId: r.driver_id, idleSince: r.idle_since, idleMinutes: r.idle_minutes, lat: r.started_lat, lng: r.started_lng });

/** The truck's and the driver's idle stops since `sinceIso`, one list (a stop both made appears once). A read error throws. */
export async function readPastIdleStops(admin: SupabaseClient, orgId: string, who: { vehicleId: string; driverId: string | null }, sinceIso: string): Promise<{ stops: PastIdleStop[]; truncated: boolean }> {
  const reads = [
    admin.from("idle_episodes").select(COLUMNS).eq("org_id", orgId).eq("vehicle_id", who.vehicleId).gte("idle_since", sinceIso).order("idle_since", { ascending: false }).limit(ROW_CAP),
    ...(who.driverId
      ? [admin.from("idle_episodes").select(COLUMNS).eq("org_id", orgId).eq("driver_id", who.driverId).gte("idle_since", sinceIso).order("idle_since", { ascending: false }).limit(ROW_CAP)]
      : []),
  ];
  const results = await Promise.all(reads);
  const seen = new Map<string, PastIdleStop>();
  let truncated = false;
  for (const { data, error } of results) {
    if (error) throw new Error(`idle_episodes history: ${error.message}`);
    const rows = (data ?? []) as Row[];
    if (rows.length >= ROW_CAP) truncated = true;
    for (const r of rows) seen.set(`${r.vehicle_id}:${r.idle_since}`, toStop(r));
  }
  return { stops: [...seen.values()], truncated };
}
