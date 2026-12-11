import { buildActionRegistry } from "./action.js";
import { driverMessagingActions } from "../driverMessagingContract.js";
import { driverCallActions } from "../driverCallContract.js";
import { efsCardActions } from "./efs.js";
import { followUpCaseActions } from "../followUpCaseAction.js";
import { repairWorkOrderActions } from "../repairWorkOrderDraftAction.js";
import { fleetpalWriteActions } from "../fleetpalWriteContract.js";
import { roadRepairActions } from "../roadRepair/proposeIssueAction.js";

export * from "./action.js";
export * from "./ledger.js";
export { EFS_CARD_ACTION_RISK, efsCardActions } from "./efs.js";

/**
 * Every action the orchestrator may name, by key (D-ORC13).
 *
 * A collector lane adds its actions with ONE additive line here (plan §8.1 "shared registries are one-line
 * additive edits") — e.g. `...driverMessagingActions(),` declared beside its contract (ORC-M2).
 * `buildActionRegistry` refuses a duplicate key, so two lanes cannot silently shadow each other.
 */
export const ACTION_REGISTRY = buildActionRegistry([
  ...efsCardActions(),
  ...driverMessagingActions(),
  ...driverCallActions(), // ORC-V1 (D-ORC75): messaging.call_driver
  ...followUpCaseActions(), // ORC-C4 (D-ORC40): followups.open_case
  ...repairWorkOrderActions(), // RW-W5 (D-RW50): maintenance.draft_repair_work_order; D-RW53: maintenance.attach_repair_bill
  ...fleetpalWriteActions(), // RW-F1 (REPAIR-WORKER-PLAN D-RW24): fleetpal.open_work_order
  ...roadRepairActions(), // RW-R3b (D-RW55): roadrepair.propose_issue — the road worker's can_wait proposal
]);
