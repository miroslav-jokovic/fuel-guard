// The `repair_work_orders` playbook's runtime and detector (RW-W4, MAIN ruling D-RW31): what only the API can do
// around the pure declaration in packages/shared (`repairWorkOrdersPlaybook`) — read the order a run is about, say
// whether FleetPal has it, and name the one action an approval means. The subject of a run IS the 360 order.
//
// ── WIRED BY RW-F1w (D-RW51) ──────────────────────────────────────────────────────────────────────────────────
// The runtime is in `opsRegistry.ts`'s `opsPlaybooks`, and `startRepairWorkOrderRuns` runs in `repairSweeps.ts`'s
// five-minute pass — both together, as they must be: the runner refuses an action missing from the registry BEFORE it
// reads the mode (`runner.ts` `actOne`, `undeclared_action`), and a detector without its runtime starts runs the
// runner fails `no_playbook`. Lane F's `fleetpal.open_work_order` is declared (RW-F1) and its executor registered.
import {
  FLEETPAL_OPEN_WORK_ORDER_ACTION,
  REPAIR_WORK_ORDER_SUBJECT_KIND,
  fleetpalMissing,
  repairWorkOrderNeedsFleetpal,
  repairWorkOrdersPlaybook,
  repairWorkOrdersResolved,
  type RepairWorkOrdersFacts,
  type RepairWorkOrdersHold,
} from "@silvicom/shared";
import type { OpsPlannedAction, OpsRunRow, OpsStore, PlaybookRuntime } from "../../../modules/ops/index.js";
import type { RepairWorkOrderState } from "../../../modules/maintenance/index.js";
import { startSourceRuns, type LiveSource } from "../sourceRuns.js";

/** A run's signal and its subject are both the 360 order (`repair_work_orders.id`); the subject kind is shared's (D-RW66). */
export const REPAIR_WORK_ORDER_SOURCE_KIND = "repair_work_order";
export { REPAIR_WORK_ORDER_SUBJECT_KIND };

/**
 * Runs per order: an order sent back for approval by a bill above its approved amount (Q-RW13) is started again, and
 * a run cancelled by a switch is started again when it is switched back on. Five is idling's and the tires' bound.
 */
export const REPAIR_WORK_ORDERS_MAX_RUNS_PER_SOURCE = 5;

/** Reads one order of the org, or null — maintenance's `readRepairWorkOrderState`, bound to the admin client. */
export type ReadRepairWorkOrderState = (orgId: string, id: string) => Promise<RepairWorkOrderState | null>;

export function repairWorkOrdersFactsOf(order: RepairWorkOrderState | null): RepairWorkOrdersFacts {
  return {
    found: !!order,
    status: order?.status ?? null,
    version: order?.version ?? null,
    // D-RW63: done only when FleetPal holds everything the order needs — lane F's list, never an id alone.
    missing: order ? fleetpalMissing(order) : [],
  };
}

export function repairWorkOrdersRuntime(readOrder: ReadRepairWorkOrderState): PlaybookRuntime<RepairWorkOrdersFacts, RepairWorkOrdersHold> {
  return {
    contract: repairWorkOrdersPlaybook,

    async gather(orgId: string, run: OpsRunRow) {
      const facts = repairWorkOrdersFactsOf(run.subject_id ? await readOrder(orgId, run.subject_id) : null);
      // Our own table, read now: the playbook declares no fact with a freshness bound, so none is dated.
      return { facts, observedAt: {} };
    },

    resolved: repairWorkOrdersResolved,

    plan(f: RepairWorkOrdersFacts, run: OpsRunRow): readonly OpsPlannedAction[] {
      // Approved, or in FleetPal with something still missing (D-RW63): the same composite, whose steps are no-ops
      // where already done. A re-approved order sent back by a bill is planned the same way.
      if (!repairWorkOrderNeedsFleetpal(f) || f.version === null) return [];
      return [
        {
          // One key for the whole run: each cycle is its own attempt (the cycle is in the action's key), and lane F's
          // executor looks FleetPal up before it creates, so a second cycle finds the first one's work order.
          stepKey: "open_in_fleetpal",
          capability: FLEETPAL_OPEN_WORK_ORDER_ACTION,
          request: { repairWorkOrderId: run.subject_id, version: f.version, runId: run.id },
          driverId: null,
        },
      ];
    },

    // The version moves on every edit and bill; the decision reads only the status and what FleetPal still lacks.
    decisionFacts: (f) => ({ found: f.found, status: f.status, missing: f.missing.join(",") }),
  };
}

/** Every order with work in it, as the engine's live signals: one run per order. */
export function liveRepairWorkOrders(orders: readonly RepairWorkOrderState[]): LiveSource[] {
  return orders.map((o) => ({
    sourceId: o.id,
    subjectKind: REPAIR_WORK_ORDER_SUBJECT_KIND,
    subjectId: o.id,
    // The subject is the order, not a vehicle (`vehicleSubjects: false`): no pilot list reads it.
    vehicleId: null,
    since: o.createdAt,
  }));
}

/**
 * The detector's sweep for one org: a run per order waiting for approval, approved, or in FleetPal with something
 * missing (`listRepairWorkOrdersToCarry` reads exactly those), none twice (`startSourceRuns`).
 */
export async function startRepairWorkOrderRuns(store: OpsStore, orgId: string, orders: readonly RepairWorkOrderState[]): Promise<{ started: number }> {
  return startSourceRuns(store, orgId, repairWorkOrdersPlaybook, REPAIR_WORK_ORDER_SOURCE_KIND, REPAIR_WORK_ORDERS_MAX_RUNS_PER_SOURCE, liveRepairWorkOrders(orders));
}
