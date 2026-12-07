import type { SupabaseClient } from "@supabase/supabase-js";
import type { RepairOrderForFleetpal } from "./ports.js";
import { WriteStop } from "./outcome.js";

/**
 * The two FleetPal ids every work order needs that the 360 order does not hold: the unit and the shop
 * (REPAIR-WORKER-PLAN RW-F1). Both read from this module's own staging tables, org-scoped — the service role
 * bypasses RLS — and both REFUSE rather than choose when the answer is not exactly one.
 *
 * ── THE UNIT: EXACTLY ONE ACTIVE MATCH ────────────────────────────────────────────────────────────
 * `fleetpal_units` maps a FleetPal unit to our vehicle or trailer (0334, D-FP7). Production, read-only
 * 2026-12-07: 445 active matched units, and ONE vehicle matched by two active FleetPal units (four counting
 * archived ones; the F4 audit's "eight VINs appear twice"). Picking either would write the repair onto a record a
 * person never chose, so two is `unit_ambiguous` and none is `unit_not_in_fleetpal` — both hand-offs.
 *
 * ── THE SHOP: EXACTLY ONE ─────────────────────────────────────────────────────────────────────────
 * The spec makes `shop` required for an OPEN work order, and production has ONE FleetPal shop. Every outside work
 * order of the last 90 days (428 of 428, read-only 2026-12-07) carries that shop, with its WORK_ORDER purchase
 * order at the same shop — so an outside repair hangs on our shop with the store on `vendor_location`, exactly as
 * people enter it today. A second shop would make that a choice, so anything but one is `shop_ambiguous`.
 */

export async function fleetpalUnitOf(admin: SupabaseClient, orgId: string, order: RepairOrderForFleetpal): Promise<string> {
  const column = order.unitKind === "truck" ? "vehicle_id" : "trailer_id";
  const ours = order.unitKind === "truck" ? order.vehicleId : order.trailerId;
  if (!ours) throw new WriteStop("order_missing_unit");
  const { data, error } = await admin
    .from("fleetpal_units")
    .select("fleetpal_id")
    .eq("org_id", orgId)
    .eq(column, ours)
    .is("archived_at", null);
  if (error) throw new Error(`fleetpal_units read failed: ${error.message}`);
  const rows = (data ?? []) as Array<{ fleetpal_id: string }>;
  if (rows.length === 0) throw new WriteStop("unit_not_in_fleetpal");
  if (rows.length > 1) throw new WriteStop(`unit_ambiguous: ${rows.length} active FleetPal units match this ${order.unitKind}`);
  return rows[0]!.fleetpal_id;
}

export async function fleetpalShopOf(admin: SupabaseClient, orgId: string): Promise<string> {
  const { data, error } = await admin.from("fleetpal_shops").select("fleetpal_id").eq("org_id", orgId);
  if (error) throw new Error(`fleetpal_shops read failed: ${error.message}`);
  const rows = (data ?? []) as Array<{ fleetpal_id: string }>;
  if (rows.length !== 1) throw new WriteStop(`shop_ambiguous: ${rows.length} FleetPal shops`);
  return rows[0]!.fleetpal_id;
}
