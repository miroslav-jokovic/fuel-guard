import type { SupabaseClient } from "@supabase/supabase-js";
import type { TieOutOrder } from "@silvicom/shared";

/**
 * The stop a driver-scan read belongs to, and what McLeod's order says about it (LOAD-WIZARD-PLAN W6b).
 *
 * Given the `load_stop_photos` ids a read was made of (`driverScanOfRead`), this names the ONE stop and slot they
 * were taken for, the dispatch load's equipment and driver (what a placard proposal is about), and the order side
 * of the McLeod tie-out (`bolTieOut`, W6b0): the BOL number, pieces and weight the mirror already holds on `loads`
 * (0659, 0366) and the pickup stop's name as the shipper. Nothing new is read from McLeod.
 *
 * Null when the photos are not one stop's one slot: an assembly spanning two stops is not a stop's document.
 */
export interface StopReadContext {
  stopId: string;
  slot: string;
  stopKind: "pickup" | "dropoff";
  loadId: string;
  vehicleId: string | null;
  trailerId: string | null;
  driverId: string | null;
  /** The stop's appointment, as the hazmat record's planned pickup (qualification is judged at it, §10.3). */
  appointmentAt: string | null;
  /** The most pages any of the document's photos says it has (W7a, 0706); null when none was asked. */
  declaredPages: number | null;
  order: TieOutOrder;
}

export async function stopReadContext(admin: SupabaseClient, orgId: string, photoIds: readonly string[]): Promise<StopReadContext | null> {
  if (photoIds.length === 0) return null;
  const { data: photos, error: phErr } = await admin
    .from("load_stop_photos").select("stop_id, slot, driver_id, declared_pages").eq("org_id", orgId).in("id", [...photoIds]);
  if (phErr) throw new Error(`load_stop_photos: ${phErr.message}`);
  const rows = (photos ?? []) as Array<{ stop_id: string; slot: string; driver_id: string | null; declared_pages: number | null }>;
  if (rows.length !== new Set(photoIds).size) return null;
  const stopIds = new Set(rows.map((r) => r.stop_id));
  const slots = new Set(rows.map((r) => r.slot));
  if (stopIds.size !== 1 || slots.size !== 1) return null;
  const stopId = rows[0]!.stop_id;

  const { data: stop, error: sErr } = await admin
    .from("load_stops").select("id, load_id, kind, name, appointment_start").eq("org_id", orgId).eq("id", stopId).maybeSingle();
  if (sErr) throw new Error(`load_stops: ${sErr.message}`);
  const s = stop as { load_id: string; kind: "pickup" | "dropoff"; name: string | null; appointment_start: string | null } | null;
  if (!s) return null;

  const { data: load, error: lErr } = await admin
    .from("loads").select("id, vehicle_id, trailer_id, driver_id, bol_number, pieces, weight_lbs").eq("org_id", orgId).eq("id", s.load_id).maybeSingle();
  if (lErr) throw new Error(`loads: ${lErr.message}`);
  const l = load as { vehicle_id: string | null; trailer_id: string | null; driver_id: string | null; bol_number: string | null; pieces: number | null; weight_lbs: number | string | null } | null;
  if (!l) return null;

  const weight = l.weight_lbs == null ? null : Number(l.weight_lbs);
  return {
    stopId,
    slot: rows[0]!.slot,
    stopKind: s.kind,
    loadId: s.load_id,
    vehicleId: l.vehicle_id,
    trailerId: l.trailer_id,
    // The driver who scanned it, else the load's: a co-driver's scan is still this truck's paper.
    driverId: rows.find((r) => r.driver_id)?.driver_id ?? l.driver_id,
    appointmentAt: s.appointment_start,
    // A late page carries the same count; the largest is the driver's last word on the paper.
    declaredPages: rows.reduce<number | null>((m, r) => (r.declared_pages != null && (m == null || r.declared_pages > m) ? r.declared_pages : m), null),
    order: {
      bolNumber: l.bol_number,
      pieces: l.pieces,
      weightLb: Number.isFinite(weight) ? weight : null,
      shipperName: s.kind === "pickup" ? s.name : null,
    },
  };
}
