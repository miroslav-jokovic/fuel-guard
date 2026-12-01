import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The truck a trailer is paired with now — `trailers.assigned_vehicle_id`, written by Samsara's GPS
 * co-location pairing (`samsara/trailerPairingSync.ts`) or a dispatcher. The breakdown search places a
 * broken-down trailer at its truck's position (REPAIR-SEARCH-PLAN RS5b), because no current trailer
 * position is stored (only its GPS history, read on demand). Null when it is not this org's trailer or it
 * is unpaired — the dispatcher then sets the location by hand.
 */
export async function readTrailerPairedVehicle(admin: SupabaseClient, orgId: string, trailerId: string): Promise<string | null> {
  const { data, error } = await admin.from("trailers").select("assigned_vehicle_id").eq("org_id", orgId).eq("id", trailerId).maybeSingle();
  if (error) throw new Error(`trailers: ${error.message}`);
  return (data as { assigned_vehicle_id: string | null } | null)?.assigned_vehicle_id ?? null;
}
