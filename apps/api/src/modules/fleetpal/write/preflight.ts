import type { SupabaseClient } from "@supabase/supabase-js";
import { read360, WriteStop } from "./outcome.js";
import type { BillFilePort, RepairOrderForFleetpal } from "./ports.js";
import { fleetpalShopOf, fleetpalUnitOf } from "./targets.js";

/**
 * ── ONE PRE-WRITE CHECK, ASKED BY SHADOW AND BY THE WRITE (audit 2026-12-09 F#3, MAIN's ruling) ──────────────
 * Every refusal a `fleetpal.*` write can meet in 360's own data — before FleetPal is asked anything — is here, and
 * both `runFleetpalWrite` and Shadow's `precheck` (`orchestration/fleetpalWriteExecutor.ts`) ask it through
 * `gateFleetpalWrite`. Before this, Shadow asked only status, approval and key, while `on` also stopped on a missing
 * priority, an unmatched unit, a second shop, a line without its component or a missing bill file, so Shadow
 * counted `would_act` where `on` refuses (D-ORC110: Shadow measures `on`'s policy, never a shorter one).
 *
 * It asks only what the composite still has to write: a recorded work order needs no unit or shop look-up, a line
 * with its FleetPal job recorded needs no component. Read-only — 360's tables and the bill's bytes; FleetPal is
 * never called. The steps keep the same stops (they share `orderFieldsStop` / `jobLineStop`), so a step can never
 * be reached by a path that skipped this. A failed read is not a refusal: it throws `ReadFailed` (F#4), which the
 * write answers `retry_later` and Shadow records `unchecked`.
 */

/** The order's own fields a FleetPal work order needs (`WorkOrderRequest`, D-RW33): the first one missing, or null. */
export function orderFieldsStop(order: RepairOrderForFleetpal): string | null {
  if (!order.priority) return "order_missing_priority";
  if (!order.repairPriorityClass) return "order_missing_repair_priority_class";
  if (!order.startedAt) return "order_missing_started_at";
  if (!order.approvedAt) return "order_missing_approved_at";
  if (order.workPlace === null) return "order_missing_work_place";
  if (order.workPlace === "vendor" && !order.vendorLocationId) return "order_missing_vendor_location";
  return null;
}

/** One job line as `JobRequest` needs it (D-RW10: FleetPal's VMRS id, never free text): the stop, or null. */
export function jobLineStop(order: RepairOrderForFleetpal, lineIndex: number): string | null {
  const line = order.jobLines[lineIndex];
  if (!line) return `job_line_missing: line ${lineIndex + 1}`;
  if (!line.componentFleetpalId) return `job_line_component_missing: line ${lineIndex + 1}`;
  if (!line.description.trim()) return `job_line_description_missing: line ${lineIndex + 1}`;
  return null;
}

/**
 * D-RW52: an order drafted with the office's FleetPal work order must still record that one, or none yet — a different
 * recorded id means the order and its draft disagree about whose work order this is.
 */
export function officeWorkOrderStop(order: RepairOrderForFleetpal): string | null {
  const draft = order.fleetpal.workOrderFromDraft;
  const recorded = order.fleetpal.workOrderId;
  if (draft && recorded && recorded !== draft) return `office_work_order_mismatch: the order records ${recorded}, the draft named ${draft}`;
  return null;
}

export const BILL_IS_A_CREDIT = "bill_is_a_credit: FleetPal takes a credit as its own CREDIT purchase order, which 360 does not write — a person enters it";
export const BILL_ON_OWN_SHOP = "bill_on_own_shop_order: a vendor bill needs a vendor work order";

export interface PreflightDeps {
  admin: SupabaseClient;
  billFiles: BillFilePort;
}

/**
 * The refusal `fleetpal.open_work_order` would meet in 360's data, or null — for each step it still has to write
 * (its single writes are its steps, never actions of their own, F#10). A failed READ (a table, the bill's storage)
 * is not a refusal: it throws, and the caller decides (the write's outcome, or Shadow's `unchecked`).
 */
export async function preflightFleetpalWrite(deps: PreflightDeps, orgId: string, order: RepairOrderForFleetpal): Promise<string | null> {
  try {
    if (order.fleetpal.workOrderFromDraft) {
      // The office's work order (D-RW52): nothing is created, so no order fields and no shop — but the write reads
      // the order's unit to check the work order is still on it, so that read must succeed here too.
      const office = officeWorkOrderStop(order);
      if (office) return office;
      await fleetpalUnitOf(deps.admin, orgId, order);
    } else if (!order.fleetpal.workOrderId) {
      const fields = orderFieldsStop(order);
      if (fields) return fields;
      await fleetpalUnitOf(deps.admin, orgId, order);
      await fleetpalShopOf(deps.admin, orgId);
    }
    for (let i = 0; i < order.jobLines.length; i++) {
      if (order.fleetpal.jobIds[String(i)]) continue;
      const stop = jobLineStop(order, i);
      if (stop) return stop;
    }
    const bill = order.bill;
    if (bill && order.workPlace !== "vendor") return BILL_ON_OWN_SHOP;
    // A credit (a negative bill) is not an invoice on a work order's purchase order: the spec raises it as its own
    // CREDIT purchase order holding one CREDIT invoice with a POSITIVE amount (`PurchaseOrderRequest.type`,
    // `POInvoice.type`). Lane F writes no credit order, so it is refused by name before FleetPal (audit F#13), never
    // left to the invoice schema's `nonnegative` to fail as a generic error mid-run.
    if (bill && bill.amount < 0) return BILL_IS_A_CREDIT;
    if (bill && !(await read360("bill file", () => deps.billFiles.read(orgId, bill.documentSourceId)))) return "bill_file_missing";
  } catch (e) {
    if (e instanceof WriteStop) return e.reason;
    throw e;
  }
  return null;
}
