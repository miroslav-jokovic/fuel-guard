import { z } from "zod";
import { defineAction } from "../capabilities/action.js";
import { recordId } from "../recordId.js";

/**
 * `roadrepair.send_driver` — after a person approved the 360 work order at the chosen shop, the road worker records
 * that the driver was sent (REPAIR-WORKER-PLAN RW-R4, D-RW78; migration 0772 `send_breakdown_driver_as_policy`). The
 * case moves `shop_chosen → driver_sent`.
 *
 * ── THE DECLARATION ────────────────────────────────────────────────────────────────────────────────
 * - It records; the message itself is `messaging.notify_driver` (consent, texting hours, never while driving, pilot
 *   vehicles, D-RW65), which the worker sends first. The prompt has it record only once the message went out.
 * - `reversible`: a person moves the case on or closes it; nothing outside 360 moves.
 * - `approval: none`: the approval it rests on is the person's, of the work order (D-RW24) — 0772 checks that an
 *   order drafted for THIS case at the chosen shop's FleetPal store is approved, and refuses otherwise (BD003).
 */
export const sendBreakdownDriverInputSchema = z
  .object({
    breakdownId: recordId(),
    /** The case's version the run decided on: 0772 locks the case at it (BD002 otherwise, D-ORC8). */
    version: z.number().int().min(1),
    /** The run recording it: 0772 checks it is this org's and puts it on the event. */
    runId: recordId(),
  })
  .strict();
export type SendBreakdownDriverInput = z.input<typeof sendBreakdownDriverInputSchema>;

export const sendBreakdownDriverAction = defineAction({
  key: "roadrepair.send_driver",
  module: "roadrepair",
  target: "roadrepair.breakdown",
  intent: "send_driver",
  input: sendBreakdownDriverInputSchema,
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 15_000,
  auditAction: "breakdown.driver_sent",
  sectionRequired: "maintenance",
});
