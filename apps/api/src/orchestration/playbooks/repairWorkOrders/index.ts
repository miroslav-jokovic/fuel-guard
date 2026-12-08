// The `repair_work_orders` playbook (RW-W4, D-RW31): an approved 360 repair work order reaches FleetPal. Its runtime
// goes to the runner and its detector to a five-minute pass — both together, after lane F's registry entry (runtime.ts).
export {
  liveRepairWorkOrders,
  repairWorkOrdersFactsOf,
  repairWorkOrdersRuntime,
  startRepairWorkOrderRuns,
  REPAIR_WORK_ORDER_SOURCE_KIND,
  REPAIR_WORK_ORDER_SUBJECT_KIND,
  REPAIR_WORK_ORDERS_MAX_RUNS_PER_SOURCE,
  type ReadRepairWorkOrderState,
} from "./runtime.js";
