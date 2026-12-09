/**
 * What lane B's bill matcher reads of 360 repair work orders (D-RW53): a unit's APPROVED and IN-FLEETPAL orders at
 * one FleetPal store — the orders a shop's bill for that unit can be attached to (`attachRepairBill`). Lane B never
 * reads 0737 directly (D-ARC3, `lint:boundaries`); this is the one read it is given.
 *
 * Why only those two statuses: a draft or an order awaiting approval has no approved amount to compare a bill
 * with, and a person is still deciding it — a bill for it is a new draft's or a person's question, not an attach.
 * A completed, rejected or cancelled order takes no bill (0737 refuses `bill_attached` there).
 *
 * Why only at the store: the bill names the shop that did the work, and an approved order is sent to one store
 * (`fleetpal_vendor_location_id`). Our own shop (`own_shop`) issues no bill, so it is never asked for.
 *
 * Every query filters on the org itself: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RepairUnit, RepairWorkOrderStatus } from "@silvicom/shared";

/** One order a bill could be attached to, in the words the matcher compares. */
export interface RepairOrderForBillMatch {
  id: string;
  status: Extract<RepairWorkOrderStatus, "approved" | "in_fleetpal">;
  version: number;
  approvedAt: string;
  /** What was approved — 0737 `approved_amount`; a bill above it goes back to the approver (Q-RW13). */
  approvedAmount: number;
  /** The bill already on the order, by SHA-256, or null. An order with a bill takes no second one. */
  billSha256: string | null;
  fleetpalWorkOrderId: string | null;
  fleetpalPurchaseOrderId: string | null;
  /** FleetPal's VMRS component per line, in order — never the licensed words (D-FP8). */
  jobLineComponents: Array<string | null>;
}

/** The statuses a bill can be attached at. */
export const BILL_ATTACHABLE_STATUSES = ["approved", "in_fleetpal"] as const satisfies readonly RepairWorkOrderStatus[];

/**
 * More than this many approved orders open for ONE unit at ONE store is not a matching question: the matcher hands
 * the bill to a person. Production opens ~18 FleetPal work orders a day across the fleet (2026-12-07).
 */
export const BILL_MATCH_ORDER_LIMIT = 50;

const COLUMNS =
  "id, status, version, approved_at, approved_amount, bill_sha256, fleetpal_work_order_id, fleetpal_purchase_order_id, job_lines";

interface Row {
  id: string;
  status: "approved" | "in_fleetpal";
  version: number;
  approved_at: string;
  approved_amount: number | string;
  bill_sha256: string | null;
  fleetpal_work_order_id: string | null;
  fleetpal_purchase_order_id: string | null;
  job_lines: Array<{ component_fleetpal_id?: string | null }> | null;
}

/** This unit's approved and in-FleetPal orders at this FleetPal store, oldest approval first. */
export async function listRepairOrdersForBillMatch(
  admin: SupabaseClient,
  orgId: string,
  unit: RepairUnit,
  fleetpalVendorLocationId: string,
): Promise<RepairOrderForBillMatch[]> {
  const { data, error } = await admin
    .from("repair_work_orders")
    .select(COLUMNS)
    .eq("org_id", orgId)
    .eq("unit_kind", unit.kind)
    .eq(unit.kind === "truck" ? "vehicle_id" : "trailer_id", unit.id)
    .eq("work_place", "vendor")
    .eq("fleetpal_vendor_location_id", fleetpalVendorLocationId)
    .in("status", [...BILL_ATTACHABLE_STATUSES])
    .order("approved_at", { ascending: true })
    .limit(BILL_MATCH_ORDER_LIMIT);
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id,
    status: r.status,
    version: r.version,
    approvedAt: r.approved_at,
    approvedAmount: Number(r.approved_amount),
    billSha256: r.bill_sha256,
    fleetpalWorkOrderId: r.fleetpal_work_order_id,
    fleetpalPurchaseOrderId: r.fleetpal_purchase_order_id,
    jobLineComponents: (r.job_lines ?? []).map((l) => l.component_fleetpal_id ?? null),
  }));
}
