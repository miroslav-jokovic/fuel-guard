import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The truck or trailer a bill's FleetPal unit is, as the Follow-ups desk keys it (MAIN ruling D-RW49: a bill hand-off
 * whose unit the matcher found is raised on that truck or trailer, not on the bill). The desk's key for a unit is
 * Samsara's id (0695): `vehicles.samsara_vehicle_id`, `trailers.samsara_asset_id`.
 *
 * FleetPal's unit reaches our roster through `fleetpal_units.vehicle_id` / `trailer_id` (D-FP7, `units.ts`). Null —
 * and the case falls back to the bill itself — when the unit is not linked, or its truck or trailer has no Samsara
 * id: a case on a key the desk cannot show would be a case nobody finds.
 */
export interface BillUnitSubject {
  kind: "truck" | "trailer";
  key: string;
  name: string | null;
}

export async function billUnitSubject(admin: SupabaseClient, orgId: string, unitFleetpalId: string): Promise<BillUnitSubject | null> {
  const { data: unit, error } = await admin
    .from("fleetpal_units").select("vehicle_id, trailer_id").eq("org_id", orgId).eq("fleetpal_id", unitFleetpalId).maybeSingle();
  if (error) throw new Error(`fleetpal_units: ${error.message}`);
  const u = unit as { vehicle_id: string | null; trailer_id: string | null } | null;
  if (u?.vehicle_id) {
    const { data, error: vErr } = await admin.from("vehicles").select("samsara_vehicle_id, unit_number").eq("org_id", orgId).eq("id", u.vehicle_id).maybeSingle();
    if (vErr) throw new Error(`vehicles: ${vErr.message}`);
    const v = data as { samsara_vehicle_id: string | null; unit_number: string | null } | null;
    return v?.samsara_vehicle_id ? { kind: "truck", key: v.samsara_vehicle_id, name: v.unit_number } : null;
  }
  if (u?.trailer_id) {
    const { data, error: tErr } = await admin.from("trailers").select("samsara_asset_id, unit_number").eq("org_id", orgId).eq("id", u.trailer_id).maybeSingle();
    if (tErr) throw new Error(`trailers: ${tErr.message}`);
    const t = data as { samsara_asset_id: string | null; unit_number: string | null } | null;
    return t?.samsara_asset_id ? { kind: "trailer", key: t.samsara_asset_id, name: t.unit_number } : null;
  }
  return null;
}
