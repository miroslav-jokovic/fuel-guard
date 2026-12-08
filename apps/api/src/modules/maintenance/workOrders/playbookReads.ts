/**
 * What the `repair_work_orders` playbook reads of a 360 repair work order (RW-W4, MAIN ruling D-RW31): its status and
 * whether FleetPal has it — nothing a person reads, so none of `listRepairWorkOrders`' naming (units, stores, people).
 * The playbook lives in `orchestration/` and reaches the table only through these two (P1.8: no table is named there).
 *
 * Every query filters on the org itself: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RepairWorkOrderStatus } from "@silvicom/shared";

export interface RepairWorkOrderState {
  id: string;
  status: RepairWorkOrderStatus;
  version: number;
  fleetpalWorkOrderId: string | null;
  createdAt: string;
}

/** The statuses the playbook has work in: a person's decision to wait for, or an approval to carry to FleetPal. */
export const REPAIR_WORK_ORDER_SWEPT_STATUSES = ["awaiting_approval", "approved"] as const satisfies readonly RepairWorkOrderStatus[];

/**
 * The detector's sweep: never more than this many orders at once. Production opened ~18 FleetPal work orders a day
 * (2026-12-07); five hundred waiting at once is a stuck queue, and the oldest are swept first so none starves.
 */
export const REPAIR_WORK_ORDER_SWEEP_LIMIT = 500;

const COLUMNS = "id, status, version, fleetpal_work_order_id, created_at";

interface Row {
  id: string;
  status: RepairWorkOrderStatus;
  version: number;
  fleetpal_work_order_id: string | null;
  created_at: string;
}

const toState = (r: Row): RepairWorkOrderState => ({
  id: r.id,
  status: r.status,
  version: r.version,
  fleetpalWorkOrderId: r.fleetpal_work_order_id,
  createdAt: r.created_at,
});

/** Every order waiting for approval or approved, oldest first — the detector's sweep. */
export async function listRepairWorkOrdersToCarry(admin: SupabaseClient, orgId: string): Promise<RepairWorkOrderState[]> {
  const { data, error } = await admin
    .from("repair_work_orders")
    .select(COLUMNS)
    .eq("org_id", orgId)
    .in("status", [...REPAIR_WORK_ORDER_SWEPT_STATUSES])
    .order("created_at", { ascending: true })
    .limit(REPAIR_WORK_ORDER_SWEEP_LIMIT);
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  return ((data ?? []) as Row[]).map(toState);
}

/** One order's state, whatever its status, or null when this org has no such order — a run's facts. */
export async function readRepairWorkOrderState(admin: SupabaseClient, orgId: string, id: string): Promise<RepairWorkOrderState | null> {
  const { data, error } = await admin.from("repair_work_orders").select(COLUMNS).eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  return data ? toState(data as Row) : null;
}
