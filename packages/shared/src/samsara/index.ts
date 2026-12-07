/** Samsara — public barrel. Re-exports exactly the symbols the shared package exposed pre-split. */
export {
  metersToMiles,
  parseSamsaraSamples,
  matchFuelingMoment,
  sampleNearestTime,
  accumulateGpsFeedPage,
  latestGpsFix,
  accumulateEngineStateFeedPage,
} from "./core.js";
export type {
  SamsaraSample,
  OdometerSource,
  SourcedOdometer,
  FuelingMatch,
  RawGpsPoint,
  GpsFix,
  EngineStateEvent,
} from "./core.js";
export {
  normalizeStateCode,
  stateFromAddress,
  cityFromAddress,
  compareLocationState,
  approxFuelingUtcMs,
} from "./location.js";
export {
  MIN_MISMATCH_COVERAGE,
  odometerAtTime,
  pathDistanceMiles,
  odometerAtTimeSourced,
  matchFuelingStop,
  MIN_FUEL_RISE_PCT,
  findFuelingEvent,
} from "./stops.js";
export type { FuelingStopMatch, FuelingEvent } from "./stops.js";
export {
  minSampleDistanceMiles,
  resolveLocationConfidence,
  reconcileOdometerMiles,
  parseFuelPercents,
  tankPercentNear,
  reconcileTankFill,
} from "./reconcile.js";
export type {
  LocationConfidence,
  OdometerReconciliation,
  TankReading,
  TankFillReconciliation,
} from "./reconcile.js";
export {
  parseVehicleFuelPercents,
  parseVehicleStatsOdometer,
  parseVehicleGpsSnapshots,
  cityFromFormattedLocation,
  parseCurrentAssignments,
  parseAssignmentIntervals,
  mergeOperatorAssignments,
  matchAssignmentAt,
  parseSamsaraTrailers,
  parseTrailerAssignments,
  parseSamsaraDrivers,
  locationDistanceMiles,
} from "./entities.js";
export { parseSamsaraVehicles } from "./vehicleRecords.js";
export type { SamsaraVehicle } from "./vehicleRecords.js";
export { parseDriverCurrentTrucks, planDriverSeats } from "./driverTrucks.js";
export type { SeatTruck, SeatDriver, SeatPlan } from "./driverTrucks.js";
export {
  parseIftaVehicleReport,
  mergeIftaPages,
  iftaMonthNumber,
  IFTA_MONTHS,
} from "./ifta.js";
export type {
  IftaJurisdictionRow,
  IftaTroubleshooting,
  IftaVehicleReport,
  IftaMonth,
  RawIftaResponse,
} from "./ifta.js";
export type {
  VehicleFuelLevel,
  VehicleGpsSnapshot,
  SamsaraDriver,
  VehicleDriverLink,
  AssignmentInterval,
  OperatorObservation,
  SamsaraTrailer,
  TrailerVehicleLink,
} from "./entities.js";
export {
  findFuelLevelDrops,
  normalizeFuelSamples,
  accumulateStatsFeedPage,
  latestOdometerMiles,
  latestFuelLevel,
  feedPageHasData,
  FUEL_DROP_MAX_GAP_MINUTES,
} from "./statsFeed.js";
export type {
  FuelLevelSample,
  FuelLevelDrop,
  FuelDropOptions,
  StatsFeedPage,
  VehicleFeedSeries,
} from "./statsFeed.js";
export {
  computeTelematicsCoverage,
  coverageFromBuckets,
  telematicsCoverageBuckets,
  allTimeCoveragePct,
} from "./telematicsCoverage.js";
export type {
  TelematicsCoverageBucket,
  TelematicsCoverageInput,
  TelematicsCoverageMonth,
  TelematicsCoverageSummary,
} from "./telematicsCoverage.js";
export { lastReadingEachDay } from "./odometerReadings.js";
export type { OdometerStatSample, DailyOdometerReading } from "./odometerReadings.js";
export {
  SAMSARA_FEED_IDS,
  SAMSARA_RULED_TARGET_HOURS,
  samsaraFeedSpecs,
  describeSamsaraFeed,
  describeSamsaraFeeds,
  worstSamsaraFeed,
  oldestSamsaraFeed,
  samsaraFeedPulse,
  SAMSARA_WARNINGS_INTERVAL_MS,
} from "./feedHealth.js";
export type {
  SamsaraFeedId,
  SamsaraFeedSpec,
  SamsaraFeedObservation,
  SamsaraFeedState,
  SamsaraFeedHealth,
  SamsaraFeedPulse,
} from "./feedHealth.js";
export { decideSamsaraFeedAlerts } from "./feedAlerts.js";
export type {
  SamsaraAlertState,
  SamsaraFeedAlertMemory,
  SamsaraFeedAlertDecision,
  SamsaraFeedAlertPlan,
} from "./feedAlerts.js";
export { parseSamsaraDocument, SAMSARA_LOAD_REF_LABEL } from "./documents.js";
export type { SamsaraDocumentRow, SamsaraDocumentField } from "./documents.js";
export {
  KPA_PER_PSI,
  kpaToPsi,
  TIRE_DROPOUT_FLOOR_KPA,
  TIRE_DEAD_SENSOR_READINGS,
  TIRE_LOW_CONFIRM_COUNT,
  TIRE_CONFIRM_SPAN_MS,
  TIRE_BANDS,
  TIRE_BAND_BELOW_BASELINE,
  TIRE_ABSOLUTE_FLOOR_KPA,
  TIRE_ACTION,
  TIRE_BAND_SEVERITY,
  tireBandRank,
  TIRE_BASELINE_BOOTSTRAP,
  TIRE_BASELINE_QUANTILE,
  TIRE_BASELINE_STEP_KPA,
  TIRE_POSITIONS,
  tireReadingId,
  tirePositionOf,
  tirePositionName,
  tireBandOf,
  isTireDropout,
  EMPTY_TIRE_STATE,
  foldTireReadings,
  isDeadTireSensor,
} from "./tirePressure.js";
export type { TireBand, TirePositionState, TireEpisode, TireReading, TireFoldResult } from "./tirePressure.js";
// ORC-T1 v2 (T1-4): the tire data contract — one position (tireSignal) and the truck around it (tireFrame).
export * from "./tireSignal.js";
export * from "./tireFrame.js";
export * from "./tireStateSchema.js";
export * from "./tirePoll.js";
// ORC-T1 (trailers first): trailer air facts from the ATIS lamp, 7-way voltage and GPS speed (orchestrator-log 2026-12-06-ORC-T1-trailer-tire-data.md §5, §8).
export * from "./trailerAir.js";
