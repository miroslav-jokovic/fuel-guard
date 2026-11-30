/**
 * roadrepair — breakdowns and repair search (docs/plans/maintenance/REPAIR-SEARCH-PLAN.md, D-S360-9). A
 * harness module: owns `repair_shops` and `repair_shop_claims` (0673), and later `breakdowns` and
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
