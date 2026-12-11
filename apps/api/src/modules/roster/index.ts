/**
 * roster — the canonical fleet identity, second core-store module of the 2026-08-26 re-founding
 * (docs/ARCHITECTURE.md §3).
 *
 * Owns `drivers`, `vehicles`, `trailers`, `driver_vehicle_assignments`, `driver_time_off` — the
 * rows every collector enriches and every feature reads. The write topology the manifest pins is
 * the architecture working as drawn: `mcleod` masters identity when the org says so, `samsara`
 * fills the telematics-shaped columns, `efs`/`idle` link cards and assignments, and this module
 * owns the human-facing CRUD, archiving (D-driver-archive: archive, never delete), app-login
 * credential issuance, and the reconcile/merge machinery (`merge_driver` RPC keeps its
 * every-new-table obligation — see merge-driver cascade trap).
 *
 * Two resolutions this carve-out delivers (audit 2026-08-26):
 *  - `terminals` is DROPPED (migration 0259): zero rows, zero producers, zero readers since 0097,
 *    measured against production before removal. A future terminals feature recreates it WITH a
 *    producer — `lint:table-producers` now guarantees that ordering.
 *  - CDL/medical dual-source: `certifications` (evidence) is authoritative — the §391 gate
 *    already reads it. The `drivers.cdl_*`/medical columns REMAIN as the roster's operational
 *    projection (McLeod sync and the application intake write them) until the projection is made
 *    mechanical; new code reads certifications, and this header is the pointer that says so.
 *
 * `routes/sevenDay` writes `seven_day_statements` (recruiting-owned, 0236): the route lives here
 * because it is driver-scoped roster UI; the write is manifest-pinned for the recruiting
 * carve-out to claim.
 */
// Unit number + assigned driver for a whole fleet, for the live map's board (LM6). Narrow on
// purpose: `vehicles` and `drivers` are roster's, and one question is what this answers.
export { writeAssignmentHistory, type HistoryWrite } from "./driverVehicleAssignmentWrites.js";
export { TRUCKS_DATASET, readTrucksDataset } from "./assistantTrucksDataset.js";
export { readFleetIdentities, readTrailerAnnualInspections, UNNAMED_DRIVER, type FleetIdentity } from "./fleetIdentityReads.js";
// The warning desk's line (WARNING-DESK-PLAN WD4, D-WD15): Samsara ids → unit numbers, the driver to call and their phone.
export { readSamsaraSubjects, readSharedLoginSamsaraIds, readUnitSamsaraId, type SamsaraSubjects, type SubjectDriver, type SubjectTrailer, type SubjectTruck } from "./samsaraSubjectReads.js";
// The Dispatch Board's note chips (UNIT-NOTES-PLAN D-UN18): open mentions of a unit, one value per carrier.
export { readOpenUnitMentions, type OpenUnitMentions } from "./notes/noteUnits.js";
// Home time (HOME-TIME-PLAN HT2): the board merges each seat's live period and the carrier's thresholds.
export { readDriverHomeTime, readHomeTimeSettings, readLiveHomeTimes, type HomeTimeRow } from "./homeTime/homeTime.js";
// …and the alert job (HT4) ends a period the driver has plainly finished, and names who it alerts about.
export { endHomeTime, hydrateHomeTimes, isHomeTimeRefusal, readDriversOffRoster } from "./homeTime/homeTime.js";
export { rosterHomeTimeRouter } from "./homeTime/routes.js";
export { moveApplicantRosterEmail } from "./applicantRosterEmail.js";
// The truck's TMS home fleet, written by mcleod's roster sweep (DISPATCH-BOARD-PLAN DB1).
export { recordVehicleFleetCodes, recordVehicleWindingDown, type FleetPlacement, type WindingDownPlacement } from "./vehicleFleetCodes.js";
// The one door a person's driver row is made through — the roster route and recruiting's lead conversion
// (ads D1c) both call it, so `identity_source: "manual"` and the `driver.created` audit cannot drift.
export { createDriverRecord } from "./driverCreate.js";
export { getDriverV1, listDriversV1 } from "./v1Drivers.js"; // INTEGRATION-API-PLAN API-4a: GET /v1/drivers
export { getTrailerV1, getTruckV1, listTrailersV1, listTrucksV1 } from "./v1Equipment.js"; // API-4b: GET /v1/trucks, /v1/trailers
export { rosterDriversRouter } from "./routes/drivers.js";
export { rosterArchiveRouter } from "./routes/archive.js";
export { rosterCredentialsRouter } from "./routes/credentials.js";
/** The offboarding hold — ban + push revoke + app_access_enabled=false. Exported for the driver
 *  app's own account closure (P4.2): the driver-side close and the fleet-side hold must mean the
 *  same thing to GoTrue, so there is one implementation and driver-app calls it through here. */
export { disableDriverLogin } from "./driverCredentials.js";
// A former driver the TMS has rehired (D-MR7a): `mcleod` proves it, roster writes it.
export { restoreRehiredDriver, type RehireFacts } from "./driverRehire.js";
export { handApplicationToTms } from "./driverTmsHandover.js";
export { rosterSevenDayRouter } from "./routes/sevenDay.js";
export { recordInferredTrailerPairing } from "./trailerPairing.js";
// The equipment half of the §396.17 inspection — `maintenance` reads identity and projects the
// expiry through here, because `vehicles` and `trailers` are this module's tables (D-AVI9/D-AVI10).
export { getEquipmentIdentities, getEquipmentIdentity, listAnnualInspectionExpiries, listEquipmentIdentities, recordEquipmentInspectionExpiry } from "./equipmentInspection.js";
// The other end of the projection: read the claim before finalize takes it, give it back when the
// report that took it is deleted (0285, D-AVI29).
export { readEquipmentIdentitySource, releaseEquipmentInspectionClaim } from "./equipmentInspection.js";
export type { EquipmentIdentity, EquipmentListOptions } from "./equipmentInspection.js";
export { listUnitFileFacts, type UnitFileFacts } from "./unitFileFacts.js";
// The truck's page (M3): one unit's identity and meter for the shop, read through the owner.
export { getUnitShopFacts, type UnitShopFacts } from "./unitShopFacts.js";
// F11: FleetPal's collector computes the next PM due point and this module writes it (D-FP2).
export { recordVehiclePmDue, type PmDuePlacement } from "./vehiclePmDue.js";
// The attribution trail (DISPATCH-LOADS-COUNTS-PLAN D-DLC5): Samsara's driver↔vehicle segments, the
// roster's table, read by the Loads module's history endpoint through here.
export {
  readDriverVehicleAssignments,
  resolveAssignmentParties,
  samsaraIdsOf,
  segmentStillHeld,
  STILL_HELD_WITHIN_MS,
  type AssignmentParty,
  type AssignmentSegment,
  type AssignmentSegmentQuery,
} from "./driverVehicleAssignmentReads.js";
// Q-ORC21: the phone on a member's own driver row — where Settings › Notifications may send a confirmation code.
export { readMemberRosterPhones } from "./memberRosterPhones.js";
