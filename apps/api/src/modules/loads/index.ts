/**
 * loads — the load lifecycle core, thirteenth module (carved 2026-08-27, docs/ARCHITECTURE.md §3).
 *
 * Owns `loads`, `load_stops`, `load_events`, `load_stop_photos`, `load_stop_eta_predictions` (0453,
 * the dispatch board's recorded ETAs): the dispatch machinery
 * (create/update/transition with the D45 approval gate — a load is invisible to its driver until
 * a human releases it), assignment history, duty coupling, exceptions, and the driver-facing
 * accept/decline/start/complete verbs the me-surface serves. `mcleod` ingests loads from the TMS
 * (collector→core, manifest-pinned); the hazmat link/unlink bridge stays with `hazmat` until its
 * carve-out claims it.
 */
export { dispatchRouter } from "./routes/dispatch.js";
// Ask AI's `loads_by_truck` (F21 R6b): the Loads page's Delivered tab, counted per truck.
export { assistantLoadsByTruck, loadsByTruckCapability, MAX_LOADS_TRUCKS, MAX_LOADS_UNITS } from "./assistantLoadsByTruck.js";
// Ask 360's `query_data` dataset `loads` (D-AIN13): the Delivered tab's rows, one per load.
export { LOADS_DATASET, readLoadsDataset } from "./assistantLoadsDataset.js";
// What each truck is hauling right now, for the live map (LM6). Which loads count is shared
// `isLoadOnTruck` (D-MCC12 for McLeod); an empty answer before the first sync is correct, not broken.
export {
  readLiveLoadContext,
  readLoadForRoute,
  readTrailersOnLoads,
  readTruckLoadTrailer,
  type LiveLoadContext,
  type LiveLoadStop,
  type LoadForRoute,
  type LoadRouteStop,
} from "./liveLoadReads.js";
// What each load pays (`load_charges`, LOAD-RATES-PLAN D-RATE7), for a reader the CALLER has already
// asked `dispatch.load_rates` of — the board adds it per reader after its org-wide row cache.
export { readLoadCharges } from "./loadCharges.js";
// Every load one truck ran, as a time span: which load it was on when Samsara said it left its route
// (OUT-OF-ROUTE-MAP-ANALYSIS D-ORM2).
export { readTruckLoadSpans } from "./truckLoadSpans.js";
// Each truck's current and next load, for the dispatch board (DISPATCH-BOARD-PLAN DB4).
export { readTruckLoadPlans, type TruckLoadPlan } from "./truckLoadPlanReads.js";
// Our own open loads with no truck, listed by the board's own "uncovered" rule — what the board only counts; the
// list the dispatch workers' `source_own` reads (DISPATCH-WORKERS-PLAN E49, DSW-S2a).
export { listUncoveredLoads, type UncoveredLoad, type UncoveredStop } from "./uncoveredLoads.js";
// Pickups that actually happened since an instant, with who was on the load: the evidence that a
// driver marked home has gone back to work (HOME-TIME-PLAN D-HT6).
export { readDriverPickupsSince, type DriverPickup } from "./driverPickups.js";
// The board's ETA to each truck's next stop, recorded hourly so it can be scored against the arrival
// (DB7, 0453). `livemap` makes the estimate; the row is a fact about this module's stop.
export { recordStopEtaPredictions, type StopEtaPrediction } from "./etaPredictions.js";
export {
  acceptLoad,
  acknowledgeLoad,
  reportLate,
  addStopPhotos,
  completeStop,
  declineLoad,
  startLoad,
  type LoadResult,
} from "./driverLoads.js";
export { getDriverLoads, getDriverLoad, getDriverType } from "./driverLoadReads.js";
export { dispatchStopDocumentReads, runStopDocumentRead, type StopDocumentReadOutcome } from "./stopDocumentRead.js";
export { stopReadContext, type StopReadContext } from "./stopReadContext.js";
export { stopReadChecks } from "./stopReadChecks.js";
export { placardPhotosOf, type PlacardPhoto } from "./placardPhotos.js";
export { placardApproverFor, placardApproverOf } from "./placardApprover.js";
// McLeod's projected loads, written by the one module that owns `loads` (LOADS-MIRROR-PLAN.md LR4).
// `mcleod` reads its raw tables and calls this; it never writes `loads` for the mirror itself.
export { applyMirroredLoads, readMirroredLinks, type MirroredLinks, type MirroredLoad, type MirrorWriteResult } from "./mirrorLoads.js";
export { sendLoadToDriver } from "./sendLoad.js"; // Send, with its audit: the board and POST /v1/loads/{id}/dispatch
// INTEGRATION-API-PLAN API-4b / API-5w: GET /v1/loads, /v1/load-stops, /v1/load-dispatches
export { getLoadDispatchV1, getLoadStopV1, getLoadV1, listLoadDispatchesV1, listLoadStopsV1, listLoadsV1 } from "./v1Loads.js";
// DISPATCH-WORKERS-PLAN DSW-R0 (D-DSW73): the kinds the `dispatch` lane alone claims (queue/dispatchLane.ts).
export { DISPATCH_JOB_KINDS, isDispatchKind } from "./dispatchWorkers/flow/dispatchJobKinds.js";
