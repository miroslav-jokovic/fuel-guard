/**
 * roadrepair — breakdowns and repair search (docs/plans/maintenance/REPAIR-SEARCH-PLAN.md, D-S360-9). A
 * harness module: owns `repair_shops` and `repair_shop_claims` (0673), and `breakdowns` and
 * `breakdown_events` (RS5).
 *
 * It imports no other module. Its inputs from FleetPal (the repair stores) and fuel (chain stations by
 * store number) are handed in by `orchestration/repairShops.ts`, which wires each owner's exported reader
 * (docs/ARCHITECTURE.md D-ARC3).
 */
export {
  buildRepairShops,
  type ChainStationInput,
  type RepairStoreInput,
  type ShopBuildResult,
  type ShopBuilderDeps,
} from "./shopBuilder.js";
// RS5b: the breakdown case's office routes, and its reads/doors for the driver's route (S8a).
export { breakdownsRouter } from "./routes/breakdowns.js";
export { repairShopsRouter } from "./routes/repairShops.js";
export { recordShopClaims, type ShopClaimsOutcome } from "./shopClaims.js";
export {
  actOnBreakdown,
  isBreakdownFailure,
  listBreakdowns,
  openBreakdown,
  openBreakdownAsPolicy,
  readBreakdown,
  type BreakdownFailure,
  type BreakdownPolicyInput,
} from "./breakdowns.js";
// RW-R3b's read half (D-RW55, D-RW60): proposed FleetPal issues and a person's approval, over 0753's door.
// RW-R4: the road worker's choice of shop on `shop_now` (D-RW77) and, after approval, the driver sent (D-RW78), over
// 0772's policy doors; and the chosen shop as the driver is told it.
export { chooseBreakdownShopAsPolicy, closeBreakdownOnCompletionAsPolicy, readRepairShopPlace, sendBreakdownDriverAsPolicy } from "./breakdownShopChoice.js";
export { listRepairClosesForCheckback, reopenBreakdownAsPolicy } from "./breakdownCheckbacks.js"; // RW-R5 slice 2 (D-RW85)
export { approveBreakdownIssue, proposeBreakdownIssue, readProposedBreakdownIssues, type ProposedBreakdownIssue } from "./breakdownIssues.js";
// R#6 reader (b): what lane F's `fleetpal.create_issue` reads and records, over 0753 (MAIN's adapter maps the port).
export { readBreakdownIssueActsByRun, readBreakdownIssueForWrite, recordBreakdownIssue, type BreakdownIssueForWrite } from "./breakdownIssueWrite.js";
// RW-R4 (D-RW78, BLACK Q8 a): lane W's approve route records a 360 order's approval on its breakdown (0772).
export { linkRepairWorkOrder, type BreakdownWorkOrderLinked } from "./breakdownWorkOrderLink.js";
// S8a (Q-DA3 (a)): the driver's report, through the same doors.
export { reportBreakdownFromDriver } from "./driverReport.js";
export { readDriverTruck, type DriverTruck } from "./driverTruck.js";
// RS6 (RW-S1b): the repair search. Callers outside this module use `orchestration/repairShopSearch.ts`'s
// `findRepairShops`, which wires Overture's and FleetPal's readers into it.
export {
  searchRepairShops,
  type SearchQuestion,
  type ShopSearchDeps,
  type ShopSearchInput,
  type ShopSearchResult,
} from "./shopSearch.js";
// RW-R5 slice 3 (D-RW81): a new case names the repair it repeats (0774).
export { linkBreakdownRepeatAsPolicy, readRecentRepairCase } from "./breakdownRepeats.js";
