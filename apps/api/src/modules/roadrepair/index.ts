/**
 * roadrepair — breakdowns and repair search (docs/plans/maintenance/REPAIR-SEARCH-PLAN.md, D-S360-9). A
 * harness module: owns `repair_shops` and `repair_shop_claims` (0673), and later `breakdowns` and
 * `breakdown_events` (RS5).
 *
 * The shop builder imports no other module: FleetPal's repair stores and fuel's chain stations are handed in by
 * `orchestration/repairShops.ts`. The breakdown routes read two owners' exports directly, as the follow-up
 * desk does: Samsara's stored positions (where the unit is) and the roster's unit identities and trailer
 * pairing (D-ARC3; declared in `scripts/check-feature-boundaries.mjs`).
 */
export {
  buildRepairShops,
  type ChainStationInput,
  type RepairStoreInput,
  type ShopBuildResult,
  type ShopBuilderDeps,
} from "./shopBuilder.js";
export { breakdownsRouter } from "./routes/index.js";
