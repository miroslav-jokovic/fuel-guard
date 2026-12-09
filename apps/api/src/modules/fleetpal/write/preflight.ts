import type { SupabaseClient } from "@supabase/supabase-js";
import type { FleetpalOrderWriteAction } from "@silvicom/shared";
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
 * It asks only what the action still has to write: a recorded work order needs no unit or shop look-up, a line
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

export const BILL_ON_OWN_SHOP = "bill_on_own_shop_order: a vendor bill needs a vendor work order";

const WRITES_WORK_ORDER: ReadonlySet<FleetpalOrderWriteAction> = new Set(["fleetpal.create_work_order", "fleetpal.open_work_order"]);
const WRITES_INVOICE: ReadonlySet<FleetpalOrderWriteAction> = new Set(["fleetpal.create_invoice", "fleetpal.open_work_order"]);
const WRITES_FILE: ReadonlySet<FleetpalOrderWriteAction> = new Set(["fleetpal.attach_invoice_file", "fleetpal.open_work_order"]);

export interface PreflightDeps {
  admin: SupabaseClient;
  billFiles: BillFilePort;
}

/**
 * The refusal this action would meet in 360's data, or null. A failed READ (a table, the bill's storage) is not a
 * refusal: it throws, and the caller decides (the write's outcome, or Shadow's `unchecked`).
 */
export async function preflightFleetpalWrite(
  deps: PreflightDeps,
  orgId: string,
  order: RepairOrderForFleetpal,
  action: FleetpalOrderWriteAction,
  lineIndex: number | undefined,
): Promise<string | null> {
  if (action === "fleetpal.create_job" && lineIndex === undefined) return "bad_request: create_job needs lineIndex";
  if (action === "fleetpal.create_purchase_order" && order.workPlace !== "vendor") return "own_shop_has_no_purchase_order";
  if ((action === "fleetpal.create_invoice" || action === "fleetpal.attach_invoice_file") && !order.bill) return "order_has_no_bill";
  if (action === "fleetpal.complete_work_order" && !order.bill) return "order_has_no_bill: only a billed repair is known to be done";

  try {
    if (WRITES_WORK_ORDER.has(action) && !order.fleetpal.workOrderId) {
      const fields = orderFieldsStop(order);
      if (fields) return fields;
      await fleetpalUnitOf(deps.admin, orgId, order);
      await fleetpalShopOf(deps.admin, orgId);
    }
    const lines =
      action === "fleetpal.open_work_order" ? order.jobLines.map((_, i) => i) : action === "fleetpal.create_job" && lineIndex !== undefined ? [lineIndex] : [];
    for (const i of lines) {
      if (order.fleetpal.jobIds[String(i)]) continue;
      const stop = jobLineStop(order, i);
      if (stop) return stop;
    }
    if (order.bill && WRITES_INVOICE.has(action) && order.workPlace !== "vendor") return BILL_ON_OWN_SHOP;
    if (order.bill && WRITES_FILE.has(action) && !(await read360("bill file", () => deps.billFiles.read(orgId, order.bill!.documentSourceId)))) return "bill_file_missing";
  } catch (e) {
    if (e instanceof WriteStop) return e.reason;
    throw e;
  }
  return null;
}
