import type { RepairWorkOrderStatus } from "../../repairWorkOrderContract.js";
import { definePlaybook, type OpsGateResult } from "../playbookContract.js";

/**
 * The `repair_work_orders` playbook (REPAIR-WORKER-PLAN D-RW24, MAIN ruling D-RW31, step RW-W4): an approved 360
 * repair work order reaches FleetPal. A code rule, no worker and no AI.
 *
 * ── WHY A PLAYBOOK AND NOT "APPROVE ENQUEUES AN ACTION" ─────────────────────────────────────────────────
 * The engine has no door for a route to enqueue an action: an action runs only as a planned step of a loaded
 * playbook (`runner.ts` fails a run with no playbook `no_playbook`, and an action its playbook does not declare
 * `undeclared_action`). So Approve only moves the 360 order (RW-W2), and this playbook — whose subject IS the order —
 * plans `fleetpal.open_work_order` once the order is `approved`. Its detector sweeps every order waiting for approval
 * or approved, so an approval is never lost to a missed call: a route that crashed after the approval, a deploy in
 * between, a runner that was down — the next sweep starts the run.
 *
 * ── WHAT IT WAITS FOR, AND WHEN IT IS DONE ─────────────────────────────────────────────────────────────────
 * - `awaiting_approval`: a person's decision. "Not yet", asked again every `holdRecheckMin`; spends no attempt.
 * - `approved`: act — `fleetpal.open_work_order` (lane F's executor, RW-F1) writes the FleetPal work order and records
 *   its ids back through `recordFleetpalIds`, which moves the order to `in_fleetpal`.
 * - `in_fleetpal` / `completed`: FleetPal has it — resolved GREEN (`fixed`).
 * - `rejected` / `cancelled` / gone: nothing to open — resolved GRAY (`not_a_problem`).
 * A bill above the approved amount sends an `in_fleetpal` order back to `awaiting_approval` (0737, Q-RW13): the
 * detector sees it waiting again and starts a new run for it, which waits for the person as the first did.
 *
 * ── THE APPROVERS' CASE IS NOT HERE YET ─────────────────────────────────────────────────────────────────
 * D-RW31 also asks this playbook to open the approvers' Follow-ups case while the order waits. `follow_ups` refuses a
 * case about a 360 work order (0695's `source_kind` and `subject_kind` checks), and no engine path closes a playbook's
 * case when its run resolves; both are with MAIN (orchestrator-log 2026-12-07-RW-W4). Until then the order waits on
 * the Open work orders page, where the approvers already look (RW-W2).
 *
 * The action's request is the order's id and the version that was approved: lane F's executor reads the order itself
 * (`getRepairWorkOrder`) and refuses unless it is still `approved`, so a stale plan can never write FleetPal.
 */

/** Lane F's composite action (RW-F1, `fleetpalWriteContract.ts`); the registry entry is theirs. */
export const FLEETPAL_OPEN_WORK_ORDER_ACTION = "fleetpal.open_work_order";

export const REPAIR_WORK_ORDERS_HOLDS = ["awaiting_approval", "not_submitted"] as const;
export type RepairWorkOrdersHold = (typeof REPAIR_WORK_ORDERS_HOLDS)[number];

export const REPAIR_WORK_ORDERS_HOLD_LABELS: Readonly<Record<RepairWorkOrdersHold, string>> = {
  awaiting_approval: "Waiting for someone to approve it",
  not_submitted: "Still a draft — nobody has asked for approval yet",
};

export interface RepairWorkOrdersFacts {
  /** The order still exists in this org. */
  found: boolean;
  status: RepairWorkOrderStatus | null;
  /** The version the plan names, so the executor can tell the order it was asked about from a later one. */
  version: number | null;
  /** FleetPal's work order id, once lane F recorded it. */
  fleetpalWorkOrderId: string | null;
}

const IN_FLEETPAL: readonly (RepairWorkOrderStatus | null)[] = ["in_fleetpal", "completed"];
const CLOSED: readonly (RepairWorkOrderStatus | null)[] = ["rejected", "cancelled"];

/** Is the problem gone? FleetPal has it (GREEN), or there is nothing to open (GRAY). Null = still to do. */
export function repairWorkOrdersResolved(f: RepairWorkOrdersFacts): "fixed" | "not_a_problem" | null {
  if (!f.found) return "not_a_problem";
  if (f.fleetpalWorkOrderId || IN_FLEETPAL.includes(f.status)) return "fixed";
  if (CLOSED.includes(f.status)) return "not_a_problem";
  return null;
}

function gate(f: RepairWorkOrdersFacts): OpsGateResult<RepairWorkOrdersHold> {
  if (f.status === "draft") return { hold: "not_submitted" };
  if (f.status !== "approved") return { hold: "awaiting_approval" };
  return { act: true };
}

export const repairWorkOrdersPlaybook = definePlaybook<RepairWorkOrdersFacts, RepairWorkOrdersHold>({
  key: "repair_work_orders",
  label: "Repair work orders to FleetPal",
  version: 1,
  // The subject is a 360 order, never a vehicle: no pilot or holdout list applies (D-ORC34).
  vehicleSubjects: false,
  signals: ["repair_work_orders"],
  // Our own table, read at the moment of the decision: no feed to go stale, so no fact with a freshness bound.
  facts: [],
  holdReasons: REPAIR_WORK_ORDERS_HOLDS,
  recheckHolds: REPAIR_WORK_ORDERS_HOLDS,
  // An approval waits on a person; a quarter hour is soon enough to open the order after it, and costs one read.
  holdRecheckMin: 15,
  holdLabels: REPAIR_WORK_ORDERS_HOLD_LABELS,
  gate,
  actions: [FLEETPAL_OPEN_WORK_ORDER_ACTION],
  // After a call, look again: FleetPal's ids are recorded by then, or the executor's own lookup-before-create
  // (RW-F1: FleetPal has no idempotency key) finds what the first call made and records it.
  recheckAfterMin: 15,
  // Three calls that did not record a FleetPal work order is a person's turn (attempts_exhausted).
  maxAttempts: 3,
  // No ladder until the approvers' case exists (see the top): the ladder climbs a case.
  escalation: [],
  caseCategory: "maintenance",
  severityOf: () => "normal",
  weeklyReport: { metrics: ["orders_opened_in_fleetpal", "holds_by_reason", "attempts_exhausted"] },
  limits: {
    // No driver is ever reached; the field must be at least one.
    perDriverPerDay: 1,
    // ESTIMATE: production opened 3,292 FleetPal WORK_ORDER purchase orders in 180 days (~18 a day, 2026-12-07,
    // read-only). Five times the busiest plausible day is a detector bug, not a busy shop.
    perOrgPerDay: 100,
  },
});
