// RW-F1 (REPAIR-WORKER-PLAN D-RW8, D-RW24): the FleetPal writes, run only from an approved 360 work order.
export { runFleetpalWrite, fleetpalWriterFor, writerOfClient, type FleetpalWriteDeps } from "./actions.js";
export { LOOKUP_RETRY_MS, type FleetpalWriteOutcome } from "./outcome.js";
export { proveApproval, type ApprovalProof } from "./approval.js";
export type {
  BillFile,
  BillFilePort,
  FleetpalIdsToRecord,
  FleetpalWriter,
  RepairOrderApproval,
  RepairOrderForFleetpal,
  RepairOrderPort,
  RepairOrderStatus,
} from "./ports.js";
