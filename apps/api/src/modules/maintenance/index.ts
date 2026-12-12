/**
 * maintenance — its own section, built ahead of its collector (program step P5.3, D-SEP8 — the
 * owner's 2026-08-27 ruling: separate section in architecture and policies now, FleetPal data and
 * custom features later).
 *
 * IT OWNS FOUR TABLES (scripts/table-modules.json, module=maintenance): `maintenance_inspectors`,
 * `vehicle_inspections`, `vehicle_inspection_items` and `maintenance_print_profiles` — the §396.17
 * annual inspection and the per-printer calibration for the pre-printed pads (0279-0283,
 * docs/plans/maintenance/ANNUAL-INSPECTION-PLAN.md). This header said "Owns no tables yet" until
 * 2026-09-08; it had been wrong since 0279.
 *
 * WHAT THIS MODULE IS AUTHORITATIVE FOR, and what it is not (D-INV10, 2026-09-08). The shelf is
 * ours: on-hand quantities, locations, reorder points, counts, asset identity and kits, arriving as
 * ten more owned tables across INVENTORY-PLAN.md steps I2-I11. The repair job is FleetPal's: the
 * work order and what it consumed. The two are tied by a nullable `work_order_ref` on the issue row
 * and by nothing stronger — no shared key, no projection, no reconciliation until I14.
 *
 * Money is neither. The FLEETPAL DEDUP CONTRACT that stood in this header from 2026-08-27 — that a
 * projected work-order expense must carry `maint:<vendor-invoice-or-wo-ref>` computed identically
 * for the McLeod AP voucher billing the same wrench, so 0257's canonical index rather than reviewer
 * vigilance keeps one wrench from being paid twice — is DELETED, and deleted rather than deferred.
 * The 2026-09-03 fleet ruling (D-FLEET2, docs/plans/financial/FINANCE-FLEET-REPORT-PLAN.md §0) made
 * `mcleod_gl_totals` x `mcleod_gl_accounts` the entire financial input and removed FleetPal from
 * Finance altogether, so there is no second arrival for a dedup key to arbitrate. Parts cost does
 * not arrive either (D-INV11): GL 30230000 Shop Parts already carries $270,670.22 of it, and a part
 * issue is not a spend event — the money left when the part was bought. D-SEP8's gate survives in
 * its operational half: a FleetPal ingest PR still may not merge without stating its contract, but
 * the contract it must now state is an ownership one against this module, not a dedup one against
 * `financial`.
 */
export { maintenanceRouter } from "./routes/index.js";
export { printStationRouter } from "./routes/printStation.js";
export { createInspectionDraft, getInspection, patchInspection } from "./inspections/inspections.js";
export { listInspections } from "./inspections/inspectionList.js";
export { createInspector, inspectorFor, isQualifiedOn, listInspectors } from "./inspections/inspectors.js";
export type { InspectorDto, InspectorInput, InspectorRow } from "./inspections/inspectors.js";
export { syncFleetpalPart } from "./inventory/partsSync.js";
export type { FleetpalPartCandidate, PartSyncOutcome } from "./inventory/partsSync.js";
// F13: the shelf follows FleetPal through these, never through the collector touching our tables.
export { getFleetpalShelf, partIdsByFleetpalId, recordFleetpalMovement } from "./inventory/fleetpalShelf.js";
export type { FleetpalMovement, FleetpalMovementOutcome, FleetpalShelf } from "./inventory/fleetpalShelf.js";
// Ask AI's `annual_inspections_due` (F21 R6b): the Shop worklist's annual inspection group.
export { annualDueCapability, assistantAnnualDue, ANNUAL_DUE_KINDS } from "./assistantAnnualDue.js";
// RW-W2 (REPAIR-WORKER-PLAN D-RW24): the 360 repair work order's two doors for other lanes — a worker run drafts
// one (lanes B and R), `fleetpal.open_work_order` reads one and records its FleetPal ids back (lane F).
export { draftRepairWorkOrder, recordFleetpalIds, attachRepairBill, isRepairWorkOrderRefusal } from "./workOrders/repairWorkOrders.js";
export { recordRepairOrderCompleted } from "./workOrders/repairWorkOrderCompleted.js";
// RW-R5 slice 1 (lane R): the completed order that closes a breakdown case (0774).
export { readCompletedOrdersForCases } from "./workOrders/caseReads.js";
export type { RepairActor, RepairWorkOrderRefusal, RepairWorkOrderRefusalCode } from "./workOrders/repairWorkOrders.js";
// RW-W4 (D-RW31): what the `repair_work_orders` playbook (orchestration/) reads of an order — its status, not its names.
export { listRepairWorkOrdersToCarry, readRepairWorkOrderState, REPAIR_WORK_ORDER_SWEEP_LIMIT } from "./workOrders/playbookReads.js";
export type { RepairWorkOrderState } from "./workOrders/playbookReads.js";
// RW-W6 (D-RW51): what lane F's RepairOrderPort reads — 0737's columns, the raw approver, a run's own events.
export { readRepairOrderForFleetpal, readRepairOrderApproval } from "./workOrders/fleetpalReads.js";
export type { RepairWorkOrderForFleetpal, RepairWorkOrderApproval } from "./workOrders/fleetpalReads.js";
// D-RW53: lane B's matcher reads a unit's approved orders at a FleetPal store, never 0737 itself.
export { listRepairOrdersForBillMatch, BILL_ATTACHABLE_STATUSES, BILL_MATCH_ORDER_LIMIT } from "./workOrders/billMatchReads.js";
export type { RepairOrderForBillMatch } from "./workOrders/billMatchReads.js";
export { precheckRepairDraft, precheckRepairBillAttach, type RepairPrecheck } from "./workOrders/prechecks.js";
