import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The driver's truck, for a breakdown the DRIVER reports — one rule for every way they can (D-RW83, lane R's export (1),
 * made in lane M's slice 2 with MAIN's leave): the app's "Report a breakdown" (`driver-app/routes/meBreakdowns.ts`)
 * and a `BREAKDOWN` text (`orchestration/driverBreakdownTexts.ts`).
 *
 * The truck is the one the roster assigns them (`vehicles.assigned_driver_id`; measured 12-04: no driver holds two —
 * `limit(1)` so a second assignment can never fail the read). The trailer is NOT here: it is the one on the load that
 * truck hauls (`readTruckLoadTrailer`, D-TL1), a `loads` read, and roadrepair imports no other module; the app route
 * adds it on top of this. A driver with no truck gets null, and the caller says so — never a guessed unit.
 */
export interface DriverTruck { id: string; unitNumber: string | null }

export async function readDriverTruck(admin: SupabaseClient, orgId: string, driverId: string): Promise<DriverTruck | null> {
  const { data, error } = await admin
    .from("vehicles")
    .select("id, unit_number")
    .eq("org_id", orgId)
    .eq("assigned_driver_id", driverId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`the driver's truck could not be read: ${error.message}`);
  return data ? { id: String(data.id), unitNumber: (data.unit_number as string | null) ?? null } : null;
}
