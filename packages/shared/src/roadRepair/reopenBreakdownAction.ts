import { z } from "zod";
import { defineAction } from "../capabilities/action.js";
import { recordId } from "../recordId.js";

/**
 * `roadrepair.reopen` — RW-R5 slice 2 (MAIN ruling D-RW85; migration 0774 `reopen_breakdown_as_policy`): the driver
 * answered the repair check-back NO, so the case closed `repaired_in_shop` is open again, saying why.
 *
 * ── THE DECLARATION ────────────────────────────────────────────────────────────────────────────────
 * - The code rule takes it on an exact NO, never a model (D-RW85: "No model").
 * - `reversible`: a person closes the case again, through the case page, as any case.
 * - `approval: none`: reopening is the safe direction — the case is back in front of the office, nothing is spent or
 *   sent. 0774 checks the run, the case's version, that it is closed AS REPAIRED, and that the unit has no other open
 *   case (0681's one-open-case rule), and refuses otherwise.
 */
export const reopenBreakdownInputSchema = z
  .object({
    breakdownId: recordId(),
    /** The case's version the run read: 0774 locks the case at it (BD002 otherwise, D-ORC8). */
    version: z.number().int().min(1),
    runId: recordId(),
    /** Recorded on the case's `reopened` event; 0774 requires one, at most 400 characters. */
    why: z.string().trim().min(1).max(400),
  })
  .strict();
export type ReopenBreakdownInput = z.input<typeof reopenBreakdownInputSchema>;

export const reopenBreakdownAction = defineAction({
  key: "roadrepair.reopen",
  module: "roadrepair",
  target: "roadrepair.breakdown",
  intent: "reopen",
  input: reopenBreakdownInputSchema,
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 15_000,
  auditAction: "breakdown.reopened",
  sectionRequired: "maintenance",
});
