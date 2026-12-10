/**
 * What the `repair_work_orders` playbook reads of a 360 repair work order (RW-W4, MAIN ruling D-RW31): its status and
 * what FleetPal already holds of it — `fleetpalMissing`'s input (D-RW63, lane F's `FleetpalProgress`) — nothing a
 * person reads, so none of `listRepairWorkOrders`' naming (units, stores, people).
 * The playbook lives in `orchestration/` and reaches the table only through these two (P1.8: no table is named there).
 *
 * Every query filters on the org itself: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fleetpalMissing, type FleetpalProgress, type RepairWorkOrderStatus } from "@silvicom/shared";

/** One order as the playbook reads it: `FleetpalProgress` (lane F's), plus its id, version and age. */
export interface RepairWorkOrderState extends FleetpalProgress {
  id: string;
  version: number;
  createdAt: string;
}

/** The statuses that wait on 360: a person's decision, or an approval to carry to FleetPal. Swept whole. */
export const REPAIR_WORK_ORDER_SWEPT_STATUSES = ["awaiting_approval", "approved"] as const satisfies readonly RepairWorkOrderStatus[];

/**
 * The detector's sweep: never more than this many orders per read. Production opened ~18 FleetPal work orders a day
 * (2026-12-07); five hundred waiting at once is a stuck queue, and the oldest are swept first so none starves.
 */
export const REPAIR_WORK_ORDER_SWEEP_LIMIT = 500;

const COLUMNS =
  "id, status, version, work_place, job_lines, bill_sha256, fleetpal_work_order_id, fleetpal_purchase_order_id, " +
  "fleetpal_invoice_id, fleetpal_job_ids, created_at";

interface Row {
  id: string;
  status: RepairWorkOrderStatus;
  version: number;
  work_place: "vendor" | "own_shop" | null;
  job_lines: unknown[] | null;
  bill_sha256: string | null;
  fleetpal_work_order_id: string | null;
  fleetpal_purchase_order_id: string | null;
  fleetpal_invoice_id: string | null;
  fleetpal_job_ids: Record<string, unknown> | null;
  created_at: string;
}

function toState(r: Row): RepairWorkOrderState {
  const jobIds: Record<string, string> = {};
  for (const [line, id] of Object.entries(r.fleetpal_job_ids ?? {})) if (typeof id === "string") jobIds[line] = id;
  return {
    id: r.id,
    status: r.status,
    version: r.version,
    workPlace: r.work_place,
    jobLineCount: (r.job_lines ?? []).length,
    // 0737's `repair_work_orders_bill_whole`: the SHA-256 is present exactly when the whole bill is.
    hasBill: r.bill_sha256 !== null,
    fleetpal: {
      workOrderId: r.fleetpal_work_order_id,
      purchaseOrderId: r.fleetpal_purchase_order_id,
      invoiceId: r.fleetpal_invoice_id,
      jobIds,
    },
    createdAt: r.created_at,
  };
}

/**
 * The detector's sweep (D-RW63): every order waiting for approval or approved, oldest first; and the `in_fleetpal`
 * orders FleetPal still lacks something for (`fleetpalMissing`), read apart so neither group crowds out the other.
 *
 * ⚠ The `in_fleetpal` read is the most recently UPDATED 500, filtered here: what is missing (a job id per line, a
 * store's purchase order, a bill's invoice and completion) is not one column PostgREST can filter on. An order gets
 * work when it changes — a bill attached (`bill_attached`), or ids recorded by a run that then stopped — and both move
 * `updated_at`, so the orders with work are the recent ones. One left untouched behind 500 newer in-FleetPal updates
 * (about four weeks at ~18 a day) is not swept again until it changes; the "Stuck — not in FleetPal" group (D-RW66)
 * is where a person sees it. An order FleetPal holds in full stays `in_fleetpal` until the bill comes, and is not
 * swept: a run for it would resolve at once, every pass.
 */
export async function listRepairWorkOrdersToCarry(admin: SupabaseClient, orgId: string): Promise<RepairWorkOrderState[]> {
  const [waiting, inFleetpal] = await Promise.all([
    admin
      .from("repair_work_orders")
      .select(COLUMNS)
      .eq("org_id", orgId)
      .in("status", [...REPAIR_WORK_ORDER_SWEPT_STATUSES])
      .order("created_at", { ascending: true })
      .limit(REPAIR_WORK_ORDER_SWEEP_LIMIT),
    admin
      .from("repair_work_orders")
      .select(COLUMNS)
      .eq("org_id", orgId)
      .eq("status", "in_fleetpal")
      .order("updated_at", { ascending: false })
      .limit(REPAIR_WORK_ORDER_SWEEP_LIMIT),
  ]);
  if (waiting.error) throw new Error(`read repair_work_orders: ${waiting.error.message}`);
  if (inFleetpal.error) throw new Error(`read repair_work_orders: ${inFleetpal.error.message}`);
  const unfinished = ((inFleetpal.data ?? []) as unknown as Row[]).map(toState).filter((o) => fleetpalMissing(o).length > 0);
  return [...((waiting.data ?? []) as unknown as Row[]).map(toState), ...unfinished];
}

/** One order's state, whatever its status, or null when this org has no such order — a run's facts. */
export async function readRepairWorkOrderState(admin: SupabaseClient, orgId: string, id: string): Promise<RepairWorkOrderState | null> {
  const { data, error } = await admin.from("repair_work_orders").select(COLUMNS).eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  return data ? toState(data as unknown as Row) : null;
}
