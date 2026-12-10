/**
 * What lane B's bill matcher reads of 360 repair work orders (D-RW53): a unit's OPEN orders at one FleetPal store —
 * the orders a shop's bill for that unit can be attached to (`attachRepairBill`). Lane B never reads 0737 directly
 * (D-ARC3, `lint:boundaries`); this is the one read it is given.
 *
 * Why every open status, drafts included (audit W#9, MAIN's rulings 2026-12-09): 0737's `bill_attached` takes a bill
 * on a draft and on an order awaiting approval as well as on an approved or in-FleetPal one. Offering only the last
 * two meant a shop's bill for a breakdown whose order was still waiting became a SECOND live order for one repair
 * unless the matcher happened to name the case. On a draft or waiting order the bill simply joins what the approver
 * decides — `approvedAt` and `approvedAmount` are null there (or the earlier figures, on an order a bill sent back),
 * so the matcher compares amounts only where something was approved. A completed, rejected or cancelled order takes
 * no bill (0737 refuses `bill_attached` there).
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
  status: (typeof BILL_ATTACHABLE_STATUSES)[number];
  version: number;
  /** Null on an order never approved (a draft, or one still waiting for its first approval). */
  approvedAt: string | null;
  /**
   * What was approved — 0737 `approved_amount`; a bill above it goes back to the approver (Q-RW13). Null on an order
   * never approved: there is nothing to compare the bill with, and the approver sees it beside the estimate.
   */
  approvedAmount: number | null;
  /** The bill already on the order, by SHA-256, or null. An order with a bill takes no second one. */
  billSha256: string | null;
  fleetpalWorkOrderId: string | null;
  fleetpalPurchaseOrderId: string | null;
  /** FleetPal's VMRS component per line, in order — never the licensed words (D-FP8). */
  jobLineComponents: Array<string | null>;
}

/** The statuses a bill can be attached at: every open one (0737 `bill_attached`). */
export const BILL_ATTACHABLE_STATUSES = ["draft", "awaiting_approval", "approved", "in_fleetpal"] as const satisfies readonly RepairWorkOrderStatus[];

/**
 * More than this many orders open for ONE unit at ONE store is not a matching question: the matcher hands
 * the bill to a person. Production opens ~18 FleetPal work orders a day across the fleet (2026-12-07).
 */
export const BILL_MATCH_ORDER_LIMIT = 50;

const COLUMNS =
  "id, status, version, approved_at, approved_amount, bill_sha256, fleetpal_work_order_id, fleetpal_purchase_order_id, job_lines, created_at";

interface Row {
  id: string;
  status: (typeof BILL_ATTACHABLE_STATUSES)[number];
  version: number;
  approved_at: string | null;
  approved_amount: number | string | null;
  created_at: string;
  bill_sha256: string | null;
  fleetpal_work_order_id: string | null;
  fleetpal_purchase_order_id: string | null;
  job_lines: Array<{ component_fleetpal_id?: string | null }> | null;
}

/** This unit's open orders at this FleetPal store, oldest first (by when the order was drafted). */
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
    // Drafted first is the order every one of them has; an approval time only the approved ones do.
    .order("created_at", { ascending: true })
    .limit(BILL_MATCH_ORDER_LIMIT);
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id,
    status: r.status,
    version: r.version,
    approvedAt: r.approved_at,
    approvedAmount: r.approved_amount == null ? null : Number(r.approved_amount),
    billSha256: r.bill_sha256,
    fleetpalWorkOrderId: r.fleetpal_work_order_id,
    fleetpalPurchaseOrderId: r.fleetpal_purchase_order_id,
    jobLineComponents: (r.job_lines ?? []).map((l) => l.component_fleetpal_id ?? null),
  }));
}
