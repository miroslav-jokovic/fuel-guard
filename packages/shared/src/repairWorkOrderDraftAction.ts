import { z } from "zod";
import { defineAction, type ActionContract } from "./capabilities/action.js";
import { recordId } from "./recordId.js";
import { attachRepairBillAction } from "./repairWorkOrderAttachBillAction.js";
import { repairWorkOrderDraftSchema } from "./repairWorkOrderContract.js";

/**
 * `maintenance.draft_repair_work_order` — a worker drafts a 360 repair work order through the capability registry,
 * under the runner's mode (REPAIR-WORKER-PLAN D-RW50). Lane B's `repair_bills` playbook plans it from a bill; lane R's
 * RW-R4 plans it from a breakdown case at `shop_now`. Lane W owns it because the table and its one door are lane W's
 * (0737 `draft_repair_work_order`).
 *
 * ── WHY A CAPABILITY AND NOT A CALL ────────────────────────────────────────────────────────────────
 * The runner mode-gates capabilities and nothing else (ORC-K3). If a playbook called `draftRepairWorkOrder` itself,
 * Watch would draft real orders. As a capability, Watch records `would_act` and only `act` drafts — the same reason
 * `followups.open_case` is one (followUpCaseAction.ts).
 *
 * ── THE DECLARATION ────────────────────────────────────────────────────────────────────────────────
 * - `reversible`: a draft is a row in our own table that a person rejects or cancels; nothing outside 360 moves.
 * - `approval: none` (D-RW50): the draft IS what waits for a person — it reaches FleetPal only after a holder of
 *   `maintenance.approve_work_orders` approves it on Shop › Open work orders (D-RW24, D-RW25), and that approval is
 *   `fleetpal.open_work_order`'s `record_approval` (D-RW41). Asking a person to approve drafting a draft would be
 *   two approvals of one thing.
 * - One draft per bill and per breakdown case (D-RW50). A bill is deduplicated by 0737 itself (one live order per
 *   `bill_sha256`); a breakdown by the executor's door (`draftRepairWorkOrder`). Either way the answer names the live
 *   order with `created: false`, and no second row is written.
 * - Only a worker's sources: `bill` or `case`. A person's draft (`source: person`) is a person's act, never a run's
 *   (0737 refuses it, RW003), so the contract does not offer it.
 */

/** The draft a playbook plans: 0737's input, the run that drafts it, and a worker's source only. */
export const draftRepairWorkOrderActionInputSchema = z
  .object({
    ...repairWorkOrderDraftSchema.shape,
    source: z.enum(["bill", "case"]),
    /** The playbook run that drafts it — 0737 records it as the drafter (`drafted_by_run`) and checks it is this org's. */
    runId: recordId(),
  })
  .strict();
export type DraftRepairWorkOrderActionInput = z.input<typeof draftRepairWorkOrderActionInputSchema>;

/** What the executor answers on success: the live order for this bill or case, and whether this call created it. */
export interface DraftRepairWorkOrderActionResult {
  repairWorkOrderId: string;
  created: boolean;
  /** Null when the order already existed (0737 answers only its id then). */
  status: string | null;
  version: number | null;
  idempotencyKey: string;
}

export const draftRepairWorkOrderAction = defineAction({
  key: "maintenance.draft_repair_work_order",
  module: "maintenance",
  target: "maintenance.repair_work_order",
  intent: "draft_work_order",
  input: draftRepairWorkOrderActionInputSchema,
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 15_000,
  auditAction: "repair_work_order.drafted",
  sectionRequired: "maintenance",
});

/** Spread into `ACTION_REGISTRY` (capabilities/index.ts) with one line: lane W's draft (D-RW50) and attach (D-RW53). */
export function repairWorkOrderActions(): ActionContract[] {
  return [draftRepairWorkOrderAction, attachRepairBillAction];
}
