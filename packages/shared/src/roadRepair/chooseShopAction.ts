import { z } from "zod";
import { defineAction } from "../capabilities/action.js";
import { recordId } from "../recordId.js";

/**
 * `roadrepair.choose_shop` — on `shop_now`, the road worker chooses the shop for an open breakdown case (REPAIR-WORKER
 * PLAN RW-R4, D-RW75–D-RW77; migration 0772 `choose_breakdown_shop_as_policy`). The case moves `open → shop_chosen`.
 *
 * ── THE DECLARATION ────────────────────────────────────────────────────────────────────────────────
 * - A capability and not a call, for the reason `followups.open_case` is one: the runner mode-gates capabilities and
 *   nothing else (ORC-K3), so Watch records `would_act` and chooses nothing.
 * - `reversible`: a person re-chooses or closes the case on the desk (0681 `chosen` is allowed until closed); nothing
 *   outside 360 moves, and the driver is sent only after a person approves the work order (D-RW24, D-RW78).
 * - `approval: none`: what a person approves is the 360 work order drafted beside it (`maintenance.draft_repair_work_
 *   order`, `submit: false`, D-RW75), not the choice of the shop it is drafted at.
 * - Which shops: 0772 refuses any but the org's own unblocked, unarchived shop with a FleetPal store (D-RW77), and the
 *   worker's tool offers only those from repair search's list (`pickableShops`, D-RW16).
 */
export const chooseBreakdownShopInputSchema = z
  .object({
    breakdownId: recordId(),
    /** The case's version the run decided on: 0772 locks the case at it (BD002 otherwise, D-ORC8). */
    version: z.number().int().min(1),
    /** The run choosing it: 0772 checks it is this org's and that no signal reached the case after it started. */
    runId: recordId(),
    /** `repair_shops.id`, from repair search's ranked list. */
    shopId: recordId(),
    /** The worker's one-sentence reason, kept on the `chosen` event for the desk. */
    why: z.string().trim().max(400).nullable(),
  })
  .strict();
export type ChooseBreakdownShopInput = z.input<typeof chooseBreakdownShopInputSchema>;

export const chooseBreakdownShopAction = defineAction({
  key: "roadrepair.choose_shop",
  module: "roadrepair",
  target: "roadrepair.breakdown",
  intent: "choose_shop",
  input: chooseBreakdownShopInputSchema,
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 15_000,
  auditAction: "breakdown.shop_chosen",
  sectionRequired: "maintenance",
});
