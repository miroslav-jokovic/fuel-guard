/**
 * samsara — the Samsara telematics collector, third module of the 2026-08-26 re-founding
 * (D-ARC1, docs/ARCHITECTURE.md §2).
 *
 * The collector PROCESSES live here: driver/vehicle/trailer roster syncs (which defer to McLeod
 * on identity when `mcleod`'s `isTmsRosterMaster` says so — the one cross-module import, carried
 * in API_ALLOW with that reason), IFTA jurisdiction-mile fetches, the reconciliation sweep, the
 * diagnostics probe, and the scheduler that paces them. Owns `samsara_feed_cursors`, `samsara_ifta_fetches`,
 * `samsara_ifta_jurisdiction_miles` and `samsara_odometer_readings`.
 *
 * One debt paid, one named so the next carve-outs inherit it knowingly:
 *  - the low-level vendor client lives at `./lib/samsara*` since 2026-08-27 (program step P1.3)
 *    — module consumers (idle, anomalies, performance) import it under their existing API_ALLOW
 *    pairs; flat callers (fuelPlanning, mapProxies, integrations) point here until they carve;
 *  - `samsaraScheduler` still orchestrates the idle/HOS/score syncs in `services/` — it is the
 *    Samsara-cadence clock for domains that have not moved yet, so those imports point outward
 *    until the `idle` module exists. The doc's matrix parks `hos_duty_segments`,
 *    `vehicle_engine_days`, `duty_equipment_segments` and `idle_telemetry_windows` under this
 *    module; their writers live in `services/idle*Sync`/`hosSync` and will land here (or in
 *    `idle`) with that carve-out — the writer manifest, not this comment, is the enforcement.
 */
export { syncDriversFromSamsara } from "./samsaraDriverSync.js";
// Raw answers for the roadside inspection's frozen evidence (INSPECTION-CHALLENGE-PLAN IC5, D-IC4):
// every page as Samsara sent it, so `inspections` hashes bytes, not our parse of them.
export { makeSamsaraRawFetcher, type SamsaraRawAnswer, type SamsaraRawFetcher } from "./lib/samsaraEvidence.js";
export { loadSamsaraToken } from "./lib/samsaraToken.js";
export { fetchReadingHistory, type ReadingHistoryRow } from "./readingHistory.js";
// The read governor's deferral (D-ORC16, ORC-M4): a playbook reads inside `withSamsaraDeferral`, and a 429 or
// a spent bucket surfaces as `SamsaraDeferral` for lane K's K6 to map to `deferred` (D-ORC38).
export { samsaraDeferralOf, SamsaraDeferredError, withSamsaraDeferral, type SamsaraDeferral } from "./lib/samsaraGovernor.js";
// GPS history and the asset lists, for the toll GPS check (TOLLS-PER-TRUCK-PLAN TL8a): every vehicle
// and trailer gateway near a plaza when a toll was printed, sold units included.
export {
  makeSamsaraVehiclesGpsFetcher,
  makeSamsaraTrailerGpsFetcher,
  makeSamsaraVehicleLister,
  makeSamsaraTrailerLister,
  type AssetGpsFetcher,
} from "./lib/samsara.js";
// The owner's read for `vehicle_positions` — a raw table `check-table-access.mjs` seals to this
// module, so the live map reaches it through here rather than selecting from it (LM6, D-ARC3).
export {
  readVehiclePosition,
  readVehiclePositions,
  type VehiclePositionRow,
  type VehiclePositionsResult,
} from "./vehiclePositionReads.js";
// The owner's read for `driver_hos_clocks` (raw, sealed here) — the dispatch board's HOS column (DB4).
export { readDriverHosClock, readHosClocks, readHosClocksWithCycle, readHosSeats } from "./hosClocksReads.js";
// The idle-text detector's live Samsara facts: air, PTO inputs, yards, and the idle incidents the desk
// collected (IDLE-TEXTS-PLAN IT3).
export { listIdleIncidents, readIdleLiveStats, readSamsaraAddresses, readVehicleNow, type IdleIncident, type IdleLiveStats } from "./idleLiveFacts.js";
// One truck's GPS history on demand: the live map's driven path (DISPATCH-BOARD-V2-PLAN DBV6).
export { readVehicleTrail, type TrailPoint, type VehicleTrail } from "./vehicleTrailReads.js";
export {
  syncVehiclesFromSamsara,
  NoSamsaraTokenError,
  type VehicleSyncResult,
} from "./samsaraVehicleSync.js";
export {
  syncVehicleStatsFromSamsara,
  VEHICLE_STATS_FEED,
  type VehicleStatsFeedResult,
} from "./samsaraStatsFeed.js";
export {
  readTelematicsCoverage,
  type TelematicsCoverageResult,
} from "./telematicsCoverage.js";
export { syncTrailersFromSamsara } from "./samsaraTrailerSync.js";
export { monthsToSync, syncIftaMilesForMonth, syncIftaMonths } from "./samsaraIftaSync.js";
export { syncSamsaraDocuments } from "./samsaraDocumentsSync.js";
export {
  syncVehicleOdometerReadings,
  ODOMETER_SOURCE_WINDOW_DAYS,
  type OdometerSyncResult,
} from "./samsaraOdometerSync.js";
export { reconcileWithSamsara, SamsaraUnavailableError } from "./samsaraRecon.js";
export { startSamsaraScheduler } from "./samsaraScheduler.js";
export { runSamsaraDiagnostics } from "./samsaraDiagnostics.js";
export { syncHosDutySegments, syncHosCurrentStatus } from "./hosSync.js";
export { readDutySegments, type DutySegmentRead } from "./dutySegmentsRead.js";
export {
  processSamsaraWebhook,
  readSamsaraWebhookStatus,
  samsaraWebhookBootWarning,
  SAMSARA_WEBHOOK_PATH,
  type SamsaraWebhookStatus,
} from "./fuelEventsWebhook.js";
export { registerSamsaraIntegrationRoutes } from "./routes/integration.js";
export {
  readVehicleMonthlyMiles,
  readMonthlyMileageByMonth,
  readJurisdictionVehicleMiles,
  readQuarterTruckStateMiles,
  type JurisdictionVehicleMiles,
} from "./samsaraIftaReads.js";
export {
  readFleetDistance,
  readFleetDistancePeriods,
  ODOMETER_LOOKBACK_DAYS,
  type FleetDistanceResult,
} from "./samsaraOdometerReads.js";
// The warning desk's collector and its reads (WARNING-DESK-PLAN WD2). The desk reads samsara_warnings
// only through these.
export { syncSamsaraWarnings, readAlertConfigurations, type WarningsSyncResult } from "./warnings/syncWarnings.js";
export {
  listWarningsUpdatedSince,
  listActiveWarnings,
  listSubjectWarnings,
  // The daily briefing's tire list (insights), the same rows the desk counts.
  listTireWarnings,
  type StoredWarning,
  type SubjectWarningQuery,
} from "./warnings/warningReads.js";
// A safety event's video, fetched fresh per click and never stored (D-WD7).
export { fetchSafetyEventVideo, type SafetyEventMedia } from "./warnings/safetyVideo.js";
// A maintenance follow-up's truck: its fault codes now and those that came and went, read on open and
// never stored (OUT-OF-ROUTE-MAP-ANALYSIS D-ORM9).
export { readTruckFaultCodes, type TruckFaultCodesRead } from "./warnings/faultCodes.js";
// A DVIR defect type's label, for the shop search's chip suggestion (REPAIR-SEARCH-PLAN §6.2, RW-S1c).
export { readDvirDefectTypeLabels } from "./warnings/defectTypes.js";
// Every Samsara tier's staleness (SAM-S5): the operations briefing's connector figures (ORC-R1) read the
// same reader `/samsara/feed-freshness` and `/samsara/feed-pulse` serve, never a second heartbeat (D-ORC27).
export { readSamsaraFeedHealth, type SamsaraFeedHealthResult } from "./samsaraFeedHealth.js";
// Truck tire pressure (OPERATIONS-ORCHESTRATOR-PLAN ORC-P3): the TPMS poll's reads for the `tires` playbook, and the
// ATIS lamp episodes for `trailer_tires` — the warning desk's own episodes, read, never collected twice.
export { syncTirePressure, TIRE_PRESSURE_FEED, type TirePressureSyncResult } from "./tirePressureFeed.js";
export { syncTrailerAir, type TrailerAirSyncResult } from "./trailerAirSync.js";
// Each trailer's air standing for the repair worker's tire detector (D-RW42): the only way out of trailer_air_days.
export { readTrailerAirStandings, type TrailerAirStandingsRead } from "./trailerAirReads.js";
export { readTirePositions, readTireEpisodes, type TirePositionRead, type TireEpisodeRead } from "./tirePressureReads.js";
export { readTireSignals, type TireSignalReads } from "./tireSignalReads.js";
export { readAtisLampEpisodes } from "./warnings/warningReads.js";
