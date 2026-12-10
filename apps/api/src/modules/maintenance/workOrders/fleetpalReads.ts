/**
 * What lane F's FleetPal writes read of a 360 repair work order (RW-W6, MAIN ruling D-RW51): the order as 0737 and
 * 0742 hold it, and the approval facts `fleetpal/write/approval.ts` checks before it writes (D-RW32, D-RW41).
 *
 * Why not the Open work orders page's read (`listRepairWorkOrders`' DTO): it is for a person — it names the unit, the
 * store and the people, and carries
 * the approver only as a name. A write needs the raw approver id (the user the `approved` act recorded), the
 * purchase-order and invoice ids and the per-line FleetPal job ids, none of which a person's DTO has, and none of
 * the naming reads it spends. So these two read 0737's columns and nothing else.
 *
 * These are maintenance's own types, in 0737's words: `fleetpal` may not import maintenance (`lint:boundaries`), so
 * lane F's `RepairOrderPort` adapter in `orchestration/` maps them onto its `RepairOrderForFleetpal`.
 *
 * Every query filters on the org itself: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RepairWorkOrderDto, RepairWorkOrderStatus } from "@silvicom/shared";

export interface RepairWorkOrderForFleetpal {
  id: string;
  status: RepairWorkOrderStatus;
  version: number;
  unitKind: "truck" | "trailer";
  vehicleId: string | null;
  trailerId: string | null;
  workPlace: "vendor" | "own_shop" | null;
  fleetpalVendorLocationId: string | null;
  /** 0737's `job_lines`, in order: a line's index is its key in `fleetpal.jobIds`. */
  jobLines: Array<{ componentFleetpalId: string | null; description: string; amount: number | null }>;
  /** All five or none (0737 `repair_work_orders_bill_whole`). */
  bill: { invoiceNumber: string; invoiceDate: string; amount: number; sha256: string; documentSourceId: string } | null;
  priority: RepairWorkOrderDto["priority"];
  repairPriorityClass: RepairWorkOrderDto["repairPriorityClass"];
  /** 0742's `started`, an instant. */
  started: string | null;
  approvedAt: string | null;
  /** The raw user id the `approved` act recorded (`repair_work_orders.approved_by`), never a name. */
  approvedBy: string | null;
  fleetpal: {
    workOrderId: string | null;
    purchaseOrderId: string | null;
    invoiceId: string | null;
    /** 0737's `fleetpal_job_ids`, keyed by the job line's index: `{"0": "<id>"}`. */
    jobIds: Record<string, string>;
    /**
     * The FleetPal work order the order was DRAFTED with (0752, D-RW52): one the office or the shop opened in FleetPal
     * before the bill came, read from the order's `drafted` event — or null when the draft named none, so any
     * `workOrderId` above was written by lane F's own open (D-RW64). Lane F reuses an office work order and its jobs
     * and never creates one (RW-F1o); an id it wrote itself it may finish. The event is append-only (0737 RW005), so
     * this origin cannot be rewritten after the fact, and no column was added to tell it (MAIN, D-RW64).
     */
    workOrderFromDraft: string | null;
  };
}

export interface RepairWorkOrderApproval {
  /** The raw user id that approved the order, or null while it is not approved. */
  approvedBy: string | null;
  version: number;
  /** How many `fleetpal_recorded` events THIS run wrote on this order — never another run's. */
  recordedByRun: number;
}

const COLUMNS =
  "id, status, version, unit_kind, vehicle_id, trailer_id, work_place, fleetpal_vendor_location_id, job_lines, " +
  "bill_invoice_number, bill_invoice_date, bill_amount, bill_sha256, document_source_id, priority, repair_priority_class, " +
  "started, approved_at, approved_by, fleetpal_work_order_id, fleetpal_purchase_order_id, fleetpal_invoice_id, fleetpal_job_ids";

interface Row {
  id: string;
  status: RepairWorkOrderStatus;
  version: number;
  unit_kind: "truck" | "trailer";
  vehicle_id: string | null;
  trailer_id: string | null;
  work_place: "vendor" | "own_shop" | null;
  fleetpal_vendor_location_id: string | null;
  job_lines: Array<{ component_fleetpal_id?: string | null; description?: string; amount?: number | string | null }> | null;
  bill_invoice_number: string | null;
  bill_invoice_date: string | null;
  bill_amount: number | string | null;
  bill_sha256: string | null;
  document_source_id: string | null;
  priority: RepairWorkOrderDto["priority"];
  repair_priority_class: RepairWorkOrderDto["repairPriorityClass"];
  started: string | null;
  approved_at: string | null;
  approved_by: string | null;
  fleetpal_work_order_id: string | null;
  fleetpal_purchase_order_id: string | null;
  fleetpal_invoice_id: string | null;
  fleetpal_job_ids: Record<string, unknown> | null;
}

// PostgREST returns `numeric` as a string when it would lose precision as a JSON number.
const num = (v: number | string | null | undefined): number | null => (v == null || v === "" ? null : Number(v));

function toOrder(r: Row, workOrderFromDraft: string | null): RepairWorkOrderForFleetpal {
  const jobIds: Record<string, string> = {};
  for (const [line, id] of Object.entries(r.fleetpal_job_ids ?? {})) if (typeof id === "string") jobIds[line] = id;
  return {
    id: r.id,
    status: r.status,
    version: r.version,
    unitKind: r.unit_kind,
    vehicleId: r.vehicle_id,
    trailerId: r.trailer_id,
    workPlace: r.work_place,
    fleetpalVendorLocationId: r.fleetpal_vendor_location_id,
    jobLines: (r.job_lines ?? []).map((l) => ({
      componentFleetpalId: l.component_fleetpal_id ?? null,
      description: l.description ?? "",
      amount: num(l.amount),
    })),
    bill:
      r.bill_invoice_number && r.bill_invoice_date && r.bill_amount != null && r.bill_sha256 && r.document_source_id
        ? {
            invoiceNumber: r.bill_invoice_number,
            invoiceDate: r.bill_invoice_date,
            amount: Number(r.bill_amount),
            sha256: r.bill_sha256,
            documentSourceId: r.document_source_id,
          }
        : null,
    priority: r.priority,
    repairPriorityClass: r.repair_priority_class,
    started: r.started,
    approvedAt: r.approved_at,
    approvedBy: r.approved_by,
    fleetpal: {
      workOrderId: r.fleetpal_work_order_id,
      purchaseOrderId: r.fleetpal_purchase_order_id,
      invoiceId: r.fleetpal_invoice_id,
      jobIds,
      workOrderFromDraft,
    },
  };
}

/** This org's order as a FleetPal write reads it, or null when this org has no such order. */
export async function readRepairOrderForFleetpal(admin: SupabaseClient, orgId: string, id: string): Promise<RepairWorkOrderForFleetpal | null> {
  const { data, error } = await admin.from("repair_work_orders").select(COLUMNS).eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  if (!data) return null;
  const row = data as unknown as Row;
  // With no FleetPal work order on the order there is no origin to tell, so the event is not read.
  return toOrder(row, row.fleetpal_work_order_id ? await workOrderFromDraft(admin, orgId, id) : null);
}

/**
 * The FleetPal work order id the order's `drafted` event carried (0752 writes it into that payload), or null. Every
 * order has exactly one `drafted` event, written in the same statement as the row (0737's draft door); a missing one
 * is a fault, thrown — never read as "lane F wrote it", which would let lane F treat an office work order as its own.
 */
async function workOrderFromDraft(admin: SupabaseClient, orgId: string, id: string): Promise<string | null> {
  const { data, error } = await admin
    .from("repair_work_order_events")
    .select("payload")
    .eq("org_id", orgId)
    .eq("work_order_id", id)
    .eq("kind", "drafted")
    .limit(1);
  if (error) throw new Error(`read repair_work_order_events: ${error.message}`);
  const drafted = (data as Array<{ payload: Record<string, unknown> | null }> | null)?.[0];
  if (!drafted) throw new Error(`read repair_work_order_events: work order ${id} has no drafted event`);
  const wo = drafted.payload?.fleetpal_work_order_id;
  return typeof wo === "string" && wo.length > 0 ? wo : null;
}

/**
 * The order's approver, its version now, and how many `fleetpal_recorded` events the run `runId` wrote on it —
 * or null when this org has no such order (and then nothing is counted). The count is a head-only `count`, so no
 * event payload is read.
 */
export async function readRepairOrderApproval(
  admin: SupabaseClient,
  orgId: string,
  id: string,
  runId: string,
): Promise<RepairWorkOrderApproval | null> {
  const order = await admin.from("repair_work_orders").select("approved_by, version").eq("org_id", orgId).eq("id", id).maybeSingle();
  if (order.error) throw new Error(`read repair_work_orders: ${order.error.message}`);
  if (!order.data) return null;
  const events = await admin
    .from("repair_work_order_events")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .eq("work_order_id", id)
    .eq("kind", "fleetpal_recorded")
    .eq("run_id", runId);
  if (events.error) throw new Error(`read repair_work_order_events: ${events.error.message}`);
  // A missing count is not zero: zero tells the write this run recorded nothing yet, and it may write again.
  if (typeof events.count !== "number") throw new Error("read repair_work_order_events: no count returned");
  const row = order.data as { approved_by: string | null; version: number };
  return { approvedBy: row.approved_by, version: row.version, recordedByRun: events.count };
}
