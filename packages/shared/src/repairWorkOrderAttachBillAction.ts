import { z } from "zod";
import { defineAction } from "./capabilities/action.js";
import { recordId } from "./recordId.js";
import { repairWorkOrderBillSchema } from "./repairWorkOrderContract.js";

/**
 * `maintenance.attach_repair_bill` — a worker puts a shop's bill on an open 360 repair work order: a draft, one
 * awaiting approval, an approved one or one FleetPal holds (REPAIR-WORKER-PLAN D-RW53, answering lane B's QB4-2; the
 * first two since audit W#9, MAIN's rulings 2026-12-09). On an order not yet approved the bill joins what the
 * approver decides. 0737's `bill_attached` act existed in SQL; nothing exported it.
 * Lane B's `repair_bills` playbook plans it after its matcher picks an order from lane W's
 * `listRepairOrdersForBillMatch`.
 *
 * ── THE DECLARATION ────────────────────────────────────────────────────────────────────────────────
 * - `approval: none` (D-RW53): the act itself guards the money. A bill above what was approved sends the order back
 *   to `awaiting_approval` with both figures (Q-RW13, 0% tolerance), so a person decides every amount that was not
 *   already approved; a second approval here would ask about the same figure twice.
 * - `reversible` in the registry's sense (audit W#11, MAIN's rulings 2026-12-09: the risk stays, the words are
 *   corrected): it writes our own table only — nothing outside 360 moves, and FleetPal sees the bill only through
 *   lane F's write of an approved order. It is NOT undone by a second act: there is no detach, and a different bill on
 *   the same order is refused (RW003). A wrong bill is undone by a person rejecting or cancelling the whole order
 *   (refused once FleetPal holds it, 0754) — so the matcher's pick is the step that must be right.
 * - Idempotent on the bill's SHA-256: the same bill again on the same order is a success that writes nothing
 *   (`attached: false`), so a retry after a timeout never reads as a fault.
 */

export const attachRepairBillActionInputSchema = z
  .object({
    repairWorkOrderId: recordId(),
    bill: repairWorkOrderBillSchema,
    /** The playbook run that attaches it — 0737 records it on the `bill_attached` event and checks it is this org's. */
    runId: recordId(),
  })
  .strict();
export type AttachRepairBillActionInput = z.input<typeof attachRepairBillActionInputSchema>;

/** What the executor answers on success: the order after the act, and whether this call attached the bill. */
export interface AttachRepairBillActionResult {
  repairWorkOrderId: string;
  /** False when the order already carried this very bill: nothing was written. */
  attached: boolean;
  /** `awaiting_approval` when the bill was above what was approved (Q-RW13). */
  status: string;
  version: number;
  idempotencyKey: string;
}

export const attachRepairBillAction = defineAction({
  key: "maintenance.attach_repair_bill",
  module: "maintenance",
  target: "maintenance.repair_work_order",
  intent: "attach_bill",
  input: attachRepairBillActionInputSchema,
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 15_000,
  auditAction: "repair_work_order.bill_attached",
  sectionRequired: "maintenance",
});
