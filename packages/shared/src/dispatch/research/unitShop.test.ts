import { describe, expect, it } from "vitest";
import type { BoardWarning } from "../../dispatchBoardContract.js";
import { isUnknown } from "../unit.js";
import { unitShop, UNIT_SHOP_UNIT, type UnitShopInput } from "./unitShop.js";

const w = (unit: BoardWarning["unit"], kind: BoardWarning["kind"], verdict: BoardWarning["verdict"] = "due"): BoardWarning => ({
  unit, kind, verdict, dueOn: "2026-12-20", milesLeft: null,
});

const input = (o: Partial<UnitShopInput["row"]> = {}, m: Partial<Omit<UnitShopInput, "row">> = {}): UnitShopInput => ({
  row: { unitNumber: "501", inShop: false, trailerId: "t-1", warnings: [], ...o },
  truckMatched: true,
  trailerMatched: true,
  ...m,
});

describe("RES-6 unit_shop", () => {
  it("declares its key and version", () => {
    expect(UNIT_SHOP_UNIT).toEqual({ key: "unit_shop", version: 1 });
  });

  it("a matched truck with nothing due answers nothing due — an answer, not an unknown", () => {
    expect(unitShop(input())).toEqual({
      outOfService: false,
      truck: { annual: null, pmDue: [], openWorkOrder: false },
      trailer: { annual: null, pmDue: [], openWorkOrder: false },
    });
  });

  it("splits the board's warnings by unit and kind", () => {
    const a = unitShop(input({ warnings: [w("truck", "oil"), w("truck", "annual", "overdue"), w("trailer", "repair_order"), w("trailer", "six_month")] }));
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.truck.pmDue.map((x) => x.kind)).toEqual(["oil"]);
    expect(a.truck.annual?.verdict).toBe("overdue");
    expect(a.truck.openWorkOrder).toBe(false);
    if (!a.trailer || isUnknown(a.trailer)) throw new Error("trailer expected");
    expect(a.trailer.openWorkOrder).toBe(true);
    expect(a.trailer.pmDue.map((x) => x.kind)).toEqual(["six_month"]);
  });

  it("ignores a driver's warning: the driver's file is RES-4's", () => {
    const a = unitShop(input({ warnings: [{ ...w("driver", "cdl"), unit: "driver" }] }));
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.truck).toEqual({ annual: null, pmDue: [], openWorkOrder: false });
  });

  it("carries the roster's in-shop status as out of service", () => {
    const a = unitShop(input({ inShop: true }));
    expect(!isUnknown(a) && a.outOfService).toBe(true);
  });

  it("is unknown when FleetPal has not matched the truck, even with no warnings on the row", () => {
    const a = unitShop(input({}, { truckMatched: false }));
    expect(isUnknown(a) && a.unknownWhy).toBe("truck 501 is not matched in FleetPal");
  });

  it("an unmatched trailer makes only the trailer's half unknown; no trailer is null", () => {
    const a = unitShop(input({}, { trailerMatched: false }));
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.trailer && isUnknown(a.trailer)).toBe(true);
    const none = unitShop(input({ trailerId: null }, { trailerMatched: false }));
    expect(!isUnknown(none) && none.trailer).toBeNull();
  });
});
