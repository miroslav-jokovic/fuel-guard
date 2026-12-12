import { z } from "zod";
import { defineAction, type ActionContract } from "../capabilities/action.js";
import { FLEETPAL_ISSUE_PRIORITIES } from "../fleetpal/primitives.js";
import { recordId } from "../recordId.js";
import { chooseBreakdownShopAction } from "./chooseShopAction.js";
import { sendBreakdownDriverAction } from "./sendDriverAction.js";
import { closeBreakdownOnCompletionAction } from "./closeOnCompletionAction.js";
import { reopenBreakdownAction } from "./reopenBreakdownAction.js";

/**
 * `roadrepair.propose_issue` — the road worker, on a `can_wait` case, proposes the FleetPal issue a person then
 * approves (REPAIR-WORKER-PLAN RW-R3b, D-RW55, D-RW60; MAIN's board orders-v 7, 2026-12-10). Lane R's executor
 * (`orchestration/playbooks/repairs/proposeIssueExecutor.ts`) writes it through 0753's `propose_breakdown_issue`.
 *
 * ── WHY A CAPABILITY ─────────────────────────────────────────────────────────────────────────────────────────
 * The runner mode-gates capabilities and nothing else (ORC-K3): in Shadow this records `would_act` and writes no
 * proposal, exactly as `maintenance.draft_repair_work_order` does (repairWorkOrderDraftAction.ts).
 *
 * ── THE DECLARATION ─────────────────────────────────────────────────────────────────────────────────────────
 * - `reversible`: a proposal is an event on our own case; nothing leaves 360 until a person approves it on the
 *   office's screen (0753 `approve_breakdown_issue`, a person only) and lane F's `fleetpal.create_issue` writes it.
 * - `approval: none`: the proposal IS what waits for a person. Asking a person to approve proposing a thing they
 *   then approve would be two approvals for one thing (D-RW50's reasoning).
 * - The words are exactly what FleetPal gets (R#5): 0753 checks the name is 1–150 characters and the description at
 *   most 1000, and lane F sends them uncut.
 * - `component` is FleetPal's VMRS component id, and only an id FleetPal itself returned for this case this turn: the
 *   worker's action tool refuses any other and hands the case to a person instead — never a guessed component.
 */
export const proposeBreakdownIssueInputSchema = z
  .object({
    breakdownId: recordId(),
    /** The case's version the run decided on: 0753 locks the case at it (BD002 otherwise, D-ORC8). */
    version: z.number().int().min(1),
    /** The run proposing it: 0753 checks it is this org's and records it on the event. */
    runId: recordId(),
    name: z.string().trim().min(1).max(150),
    description: z.string().max(1000),
    priority: z.enum(FLEETPAL_ISSUE_PRIORITIES),
    component: z.string().trim().min(1).max(64),
  })
  .strict();
export type ProposeBreakdownIssueInput = z.input<typeof proposeBreakdownIssueInputSchema>;

export const proposeBreakdownIssueAction = defineAction({
  key: "roadrepair.propose_issue",
  module: "roadrepair",
  target: "roadrepair.breakdown",
  intent: "propose_issue",
  input: proposeBreakdownIssueInputSchema,
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 15_000,
  auditAction: "breakdown.issue_proposed",
  sectionRequired: "maintenance",
});

/** Spread into `ACTION_REGISTRY` (capabilities/index.ts) with one line. */
export function roadRepairActions(): ActionContract[] {
  // RW-R4: the worker's `shop_now` choice of shop (D-RW77) and, after a person's approval, the driver sent (D-RW78).
  // RW-R5 slice 2: the check-back's reopen on a driver's NO (D-RW85).
  return [proposeBreakdownIssueAction, chooseBreakdownShopAction, sendBreakdownDriverAction, closeBreakdownOnCompletionAction, reopenBreakdownAction];
}
