/**
 * FleetPal — the maintenance collector (docs/plans/maintenance/FLEETPAL-INTEGRATION-PLAN.md).
 *
 * FleetPal is the only source in this stack that knows what ONE TRUCK cost to repair.
 * `mcleod_gl_totals` is grained org × company × period × post_module × glid with no equipment
 * dimension at all, and `mcleod_ap_vouchers` names the truck in free text D-FS5 forbids parsing.
 * `/v1/service-history` carries cost split five ways, labour hours and the meter reading at the
 * time, per unit, per repair.
 *
 * ── ⚠ AND NONE OF THAT MONEY IS FINANCIAL (D-FP3, D-FP4) ───────────────────────────────────────
 * Nothing here projects into `financial_entries` and nothing here reaches the fleet report. The
 * 2026-09-03 fleet ruling (D-FLEET2) made McLeod's general ledger the entire financial input and
 * that stands. What FleetPal knows is what the shop spent THROUGH FLEETPAL; what the ledger knows
 * is what the company spent on maintenance through every channel, and a roadside call invoiced
 * straight to AP never touches FleetPal. The two will disagree, the gap is not an error, and it is
 * why no surface may print a per-unit total without the coverage ratio beside it.
 *
 * The dedup contract this module would have needed under the old ruling is **deleted, not
 * deferred** — there is no second door left for a dedup key to guard. Anyone arriving here to add
 * one should read `docs/ARCHITECTURE.md` §2 and `FINANCE-FLEET-REPORT-PLAN.md` §0 first.
 *
 * ── THIS MODULE WRITES NO TABLE IT DOES NOT OWN (D-FP2) ────────────────────────────────────────
 * It owns `fleetpal_credentials`, `fleetpal_sync_state`, `fleetpal_units` and
 * `fleetpal_webhook_deliveries` (0334), and the staging tables F6 and F7 add. It does NOT write
 * `vehicles`, `trailers`, `parts`, `part_stock` or `part_movements`: where it must affect one it
 * calls the owning module's exported function (`recordMovement`, `createPart` in
 * `modules/maintenance/inventory`), which is the door D-ARC3 provides and `lint:table-access`
 * permits. A direct write would be a new site `lint:table-writers` refuses, and that refusal is
 * what keeps D-INV10's split — the shelf is ours, the repair job is FleetPal's — from eroding one
 * convenient exception at a time.
 */
export { startFleetpalScheduler, isFleetpalSyncDue } from "./scheduler.js";
export { registerFleetpalIntegrationRoutes } from "./routes/integration.js";
export { probeApiKey, type ProbeOutcome } from "./probe.js";
export {
  getCredential,
  getApiKey,
  orgsWithFleetpal,
  setApiKey,
  setEnabled,
  recordSweep,
  type FleetpalCredential,
} from "./credentials.js";
export {
  listSyncState,
  getSyncState,
  advance,
  recordFailure,
  readFleetpalPaperworkSyncedAt,
  FLEETPAL_PAPERWORK_RESOURCES,
  type FleetpalSyncState,
  type SyncPosition,
} from "./syncState.js";
export { listUnits, countUnmatched, readMatchedUnitIds, stageUnit, setMatch, type FleetpalUnitRow } from "./units.js";
export {
  matchFleetpalUnit,
  normaliseUnitNumber,
  normaliseVin,
  censusOf,
  type MatchCensus,
  type MatchableUnit,
  type Roster,
  type RosterCandidate,
  type UnitMatch,
} from "./unitMatch.js";
export { resolveStagedUnits, type ResolveOutcome } from "./resolveUnits.js";
export { readCoverage, monthsBetween, type CoverageAnswer } from "./coverage.js";
export { readRollup, type RollupAnswer, type RollupOutcome, type RollupQuery } from "./rollup.js";
export {
  readShopBacklog,
  readOpenWorkOrders,
  readUnresolvedDefects,
  readFleetpalCleanup,
  OPEN_WORK_ORDER_STATUS,
  type ShopBacklog,
} from "./shopBacklog.js";
export { readUnitCost, resolveUnitIds, type UnitCostAnswer, type UnitRepair } from "./unitCost.js";
export { readFleetPalAnnualDue, readUnitMaintenance, type UnitMaintenance } from "./unitMaintenance.js";
// The truck's page and the worklist's "needs attention" (M3, F10/F11): every PM schedule judged by
// the shared `pmStatus`, and one unit's whole shop record.
export { readPmDueFleet, judgeSchedule, type UnitPmDue } from "./pmDue.js";
export { readUnitShopRecord, type UnitShopRecord } from "./unitShopRecord.js";
// Shop parts by use (SHOP-PARTS-USAGE-PLAN.md SP-U2): the list, and one part's figures and history.
export { readPartUsageList, readPartUsageDetail, type PartUsageListQuery } from "./partUsage.js";
export { projectPmDue } from "./projectPmDue.js";
export { readWorkOrdersOnUnits, type UnitWorkOrder, type UnitWorkOrderIndex } from "./unitWorkOrders.js";
export { readWorkOrderDetail, readWorkOrderRecords, type WorkOrderKey, type WorkOrderRecord, type WorkOrderRecords } from "./workOrderRecord.js";
export { countWorkOrderInvoices } from "./workOrderInvoiceCounts.js";
export { downloadInvoiceFiles, fetchInvoiceFile, listWorkOrderFiles, readWorkOrderInvoiceIds, type DownloadedInvoiceFile, type InvoiceFileResult } from "./invoiceFiles.js";
export { findPurchaseOrders, purchaseOrderRefs, PURCHASE_ORDER_CHOICES_MAX } from "./purchaseOrderRefs.js";
export { describeComponents, clearComponentCache, searchComponents, type ComponentLabel } from "./vmrs.js";
export { readComponentCodes, readComponentSearch } from "./componentCodes.js";
// REPAIR-WORKER-PLAN RW-B0 (lane B): the repair-bill replay corpus — outside invoices beside what a person typed.
export { readBillCorpus, openBillCorpusSource, type BillCorpusRow, type BillCorpusJob } from "./bills/corpusReads.js";
// REPAIR-SEARCH-PLAN RS2b: the repair stores the breakdown search builds its shop list from.
export { readRepairVendorLocations, type RepairVendorLocation } from "./vendorLocationReads.js";
// REPAIR-SEARCH-PLAN RS3: what each store near a truck has fixed for us ("used before").
export { readUsedBefore, type UsedBeforeAnswer } from "./usedBeforeReads.js";
// REPAIR-WORKER-PLAN RW-B1 (lane B): the `repair_bill` profile's read gate, wired in the document_read handler.
export { repairBillReadGate } from "./bills/repairBillReadGate.js";
export {
  matchBill, normalBillNumber, BILL_HAND_OFF_REASONS,
  type BillMatch, type BillHandOffReason, type BillMatchSources, type BillNumberFrom, type StoreRung, type UnitRung,
} from "./bills/matchBill.js";
export { readBillMatchBase, billMatchSources, type BillMatchBase } from "./bills/matchSources.js";
export {
  VMRS_CODE, componentChoices, pickComponent, readComponentChoices, readJobComponents, type ComponentChoice, type ComponentPick,
} from "./bills/vmrsPick.js";
// RW-B3: the bill-run opener lane M's mover calls, D-RW35's bill bytes for lane F, and the mover's schedule.
export { openRepairBillRun, recordBillMail, type RecordedBillMail } from "./bills/billMails.js";
export { readBillBytes, type BillBytes } from "./bills/billBytes.js";
export { startBillIntakeScheduler, runBillIntake, type BillIntakeDeps } from "./bills/billIntakeScheduler.js";
// 0770 (lane B audit B#3): the bills on one Follow-ups case, for its drawer, and each one's stored file.
export { readCaseBills, readCaseBillFile, CASE_BILLS_LIMIT } from "./bills/caseBills.js";
// RW-B4: the bills worker's ledger reads and its one write, and the truck or trailer a bill's unit is (D-RW49).
export {
  openBillMails, readBillMail, fileAlreadySettled, markBillMailFailed, settleBillMailHandedOff, stampBillMailRun, isSettledBillMail, OPEN_BILL_MAILS_LIMIT, type BillMailRow,
} from "./bills/billLedger.js";
export { billUnitSubject, type BillUnitSubject } from "./bills/billUnitSubject.js";
export { labelRepairs } from "./componentLabels.js";
// REPAIR-WORKER-PLAN RW-F1: the `fleetpal.*` writes, run only from an approved 360 work order (D-RW24) — and
// `fleetpal.create_issue`, from an approved breakdown case (D-RW55).
export {
  gateFleetpalWrite,
  runFleetpalWrite,
  runFleetpalIssue,
  gateFleetpalIssue,
  fleetpalWriterFor,
  proveApproval,
  type FleetpalIssueDeps,
  type BreakdownForIssue,
  type BreakdownIssuePort,
  LOOKUP_RETRY_MS,
  type FleetpalWriteDeps,
  type FleetpalWriteOutcome,
  type RepairOrderForFleetpal,
  type RepairOrderPort,
  type RepairOrderApproval,
  type BillFilePort,
  type FleetpalIdsToRecord,
} from "./write/index.js";
export {
  sweepRepairRecord,
  runIngest,
  purchaseOrdersIngest,
  poInvoicesIngest,
  poPaymentsIngest,
  poItemsIngest,
  ingestDefects,
  ingestExpirations,
  issuesIngest,
  ingestPmSchedules,
  ingestShops,
  metersIngest,
  vendorsIngest,
  workOrdersIngest,
  jobsIngest,
  jobItemsIngest,
  serviceHistoryIngest,
  type IngestContext,
  type IngestResult,
  type ResourceIngest,
} from "./ingest/index.js";
export { claimDelivery, finishDelivery, listRecentDeliveries } from "./deliveries.js";
export {
  receiveDelivery,
  readInstantUpdates,
  subscribeAll,
  unsubscribeAll,
  verifyFleetpalSignature,
  type DeliveryOutcome,
} from "./webhooks.js";
export { FleetpalClient, MAX_PAGE_SIZE, type FleetpalClientOptions, type FleetpalRequestLog } from "./client.js";
export {
  FleetpalError,
  parseRetryAfter,
  errorFromResponse,
  RATE_LIMIT_FALLBACK_SEC,
  type FleetpalErrorKind,
} from "./errors.js";
// Ask AI's `maintenance_cost` (F21 R6b): the truck page's repair bills, refused like its route (D-FP4).
export { assistantMaintenanceCost, maintenanceCostCapability, MAX_MAINTENANCE_UNITS } from "./assistantMaintenanceCost.js";
