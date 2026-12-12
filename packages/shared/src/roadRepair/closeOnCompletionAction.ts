import { z } from "zod";
import { defineAction } from "../capabilities/action.js";
import { recordId } from "../recordId.js";

/**
 * `roadrepair.close_on_completion` — RW-R5 slice 1 (REPAIR-WORKER-PLAN; orders-v 15/18, migration 0774
 * `close_breakdown_on_completed_order_as_policy`): a 360 work order drafted for the case reached `completed` (lane
 * W/F record it), so the case closes `repaired_in_shop`.
 *
 * ── THE DECLARATION ────────────────────────────────────────────────────────────────────────────────
 * - The code rule takes it, never the model: a completed order is a fact, not a judgement (the worker's `skipTurn`).
 * - `reversible`: the driver's check-back (slice 2) or a person reopens the case (0774's `reopen_breakdown_as_policy`).
 * - `approval: none`: the approval it rests on is the person's, of the order (D-RW24); 0774 checks the order is THIS
 *   case's and `completed`, and refuses otherwise.
 */
export const closeBreakdownOnCompletionInputSchema = z
  .object({
    breakdownId: recordId(),
    /** The case's version the run read: 0774 locks the case at it (BD002 otherwise, D-ORC8). */
    version: z.number().int().min(1),
    runId: recordId(),
    /** The completed 360 order: 0774 checks it is this org's, drafted for this case, and `completed`. */
    repairWorkOrderId: recordId(),
  })
  .strict();
export type CloseBreakdownOnCompletionInput = z.input<typeof closeBreakdownOnCompletionInputSchema>;

export const closeBreakdownOnCompletionAction = defineAction({
  key: "roadrepair.close_on_completion",
  module: "roadrepair",
  target: "roadrepair.breakdown",
  intent: "close_on_completion",
  input: closeBreakdownOnCompletionInputSchema,
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 15_000,
  auditAction: "breakdown.closed_repaired",
  sectionRequired: "maintenance",
});
