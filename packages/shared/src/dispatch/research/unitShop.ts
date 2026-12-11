/**
 * RES-6 `unit_shop` — what the shop holds against the truck and its trailer: PM due, an open work order, the
 * annual inspection, and whether the truck is out of service (DISPATCH-WORKERS-PLAN §5.2; LOG-3's "no shop or
 * out-of-service date before delivery"). The answer half: pure, over the board row's own warnings and
 * in-shop flag, which `readBoardRows` already judged with the shared rules (`pmWarning`, `annualWarning`,
 * D-DBV5, Q-DBV2), so this unit and the board cannot disagree about one truck.
 *
 * ── UNKNOWN WHEN FLEETPAL DOES NOT KNOW THE UNIT ─────────────────────────────────────────────────
 * The board shows no PM chip for a truck FleetPal has never matched, which reads exactly like a truck with
 * nothing due. That silence is not an answer: the caller says whether the unit is matched (`fleetpal_units`
 * carries our vehicle or trailer id), and an unmatched truck answers unknown. An unmatched trailer makes the
 * trailer's half unknown and leaves the truck's answer standing — the rule for each is LOG-3's.
 *
 * Only what is due or overdue reaches the board (the 30-day "due" window of `maintenanceDue.ts`); a PM due
 * later than that cannot fall inside a trip LOG-1 plans, which reaches days, not weeks.
 */
import type { BoardWarning, DispatchBoardRow } from "../../dispatchBoardContract.js";
import { unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const UNIT_SHOP_UNIT = unitMeta("unit_shop", 1);

export interface UnitShopInput {
  row: Pick<DispatchBoardRow, "unitNumber" | "inShop" | "trailerId" | "warnings">;
  /** `fleetpal_units` carries this truck's vehicle id. */
  truckMatched: boolean;
  /** The same for the row's trailer; ignored when the row has no trailer. */
  trailerMatched: boolean;
}

/** What is due on one unit, split by kind so LOG-3 reads each by its own rule. */
export interface ShopDue {
  annual: BoardWarning | null;
  /** The 6-month inspection and the oil change. */
  pmDue: BoardWarning[];
  openWorkOrder: boolean;
}

export interface UnitShop {
  /** The roster has the truck in the shop (`IN_SHOP_VEHICLE_STATUS`). */
  outOfService: boolean;
  truck: ShopDue;
  /** Null when the truck carries no trailer. */
  trailer: UnitAnswer<ShopDue> | null;
}

function dueOn(warnings: readonly BoardWarning[], unit: "truck" | "trailer"): ShopDue {
  const mine = warnings.filter((w) => w.unit === unit);
  return {
    annual: mine.find((w) => w.kind === "annual") ?? null,
    pmDue: mine.filter((w) => w.kind === "six_month" || w.kind === "oil"),
    openWorkOrder: mine.some((w) => w.kind === "repair_order"),
  };
}

export function unitShop(input: UnitShopInput): UnitAnswer<UnitShop> {
  const { row } = input;
  if (!input.truckMatched) return unknownAnswer(`truck ${row.unitNumber} is not matched in FleetPal`);
  return {
    outOfService: row.inShop,
    truck: dueOn(row.warnings, "truck"),
    trailer: row.trailerId == null
      ? null
      : input.trailerMatched
        ? dueOn(row.warnings, "trailer")
        : unknownAnswer(`the trailer on truck ${row.unitNumber} is not matched in FleetPal`),
  };
}
