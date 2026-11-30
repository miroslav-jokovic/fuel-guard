import { describe, it, expect } from "vitest";
import { computeIdleBreakdown, idleRangeDays, type IdleBreakdownRollupRow, type IdleVehicle } from "./idleBreakdown.js";
import { computeIdleDriverBoard, UNATTRIBUTED_DRIVER_ID } from "./idleDriverBoard.js";

/**
 * The Idling page's Drivers tab, moved out of `useIdleDrivers.ts` so Ask AI's `idle_report by=driver`
 * reads the same figure (AIN-2). The first case is the claim the code makes: a driver's avoidable
 * dollars and their truck's are the same dollars.
 */

const H = 3600;
const COST = { idleGalPerHour: 0.8, fuelPricePerGal: 5 };
const DAYS = Array.from({ length: 7 }, (_, i) => `2026-08-${String(10 + i).padStart(2, "0")}`);

const row = (o: Partial<IdleBreakdownRollupRow> & { vehicle_id: string; day: string }): IdleBreakdownRollupRow => ({
  drive_sec: 8 * H, idle_sec: 10 * H, off_sec: 6 * H, coverage_sec: 24 * H,
  managed_idle_sec: 0, continuous_idle_sec: 10 * H,
  rest_idle_sec: 10 * H, work_idle_sec: 0, other_idle_sec: 0,
  optimized_envelope_inside_sec: 0, optimized_envelope_outside_sec: 0,
  optimized_envelope_unknown_sec: 0, optimized_envelope_ambiguous_sec: 0,
  optimized_envelope_status: "not_applicable", optimized_envelope_source: "none",
  hos_rest_sec: 10 * H, hos_work_sec: 0, hos_unknown_sec: 0, hos_ambiguous_sec: 0, hos_grace_sec: 0,
  hos_evidence_status: "sufficient",
  attributed_driver_id: null,
  ...o,
});
const apuTruck = (id: string): IdleVehicle => ({ id, unitNumber: id, hasApu: true, hasOptimizedIdle: null, learnedCapability: "unknown" });
const bareTruck = (id: string): IdleVehicle => ({ id, unitNumber: id, hasApu: null, hasOptimizedIdle: null, learnedCapability: "unknown" });
const NAMES = new Map([["d1", "Ana"], ["d2", "Bo"]]);
const board = (rows: IdleBreakdownRollupRow[], vehicles: IdleVehicle[], prices = new Map<string, number>()) =>
  computeIdleDriverBoard(rows, vehicles, NAMES, prices, { from: DAYS[0]!, to: DAYS[6]!, costBasis: COST });

describe("computeIdleDriverBoard — the Idling page's Drivers tab", () => {
  it("one driver on one truck all week carries exactly that truck's avoidable hours and dollars", () => {
    const rows = DAYS.map((day) => row({ vehicle_id: "t1", day, attributed_driver_id: "d1" }));
    const prices = new Map([[DAYS[0]!, 4.5], [DAYS[3]!, 3.9]]);
    const truck = computeIdleBreakdown(rows, [apuTruck("t1")], prices, {
      rangeDays: idleRangeDays(rows, DAYS[0]!, DAYS[6]!),
      costBasis: COST,
    }).trucks[0]!;
    const [d1] = board(rows, [apuTruck("t1")], prices);
    expect(truck.avoidableH).toBeGreaterThan(0);
    expect(d1).toMatchObject({ driverId: "d1", driverName: "Ana", avoidableH: truck.avoidableH, avoidableUsd: truck.avoidableUsd });
    expect(d1!.idleH).toBe(truck.idleH);
    expect(d1!.engineOnH).toBe(truck.engineOnH);
  });

  it("splits a truck's week between its drivers by day, and never blames a truck with no alternative", () => {
    const rows = [
      ...DAYS.map((day, i) => row({ vehicle_id: "t1", day, attributed_driver_id: i < 4 ? "d1" : "d2" })),
      ...DAYS.map((day) => row({ vehicle_id: "t2", day, attributed_driver_id: "d2" })),
    ];
    const out = board(rows, [apuTruck("t1"), bareTruck("t2")]);
    const d1 = out.find((r) => r.driverId === "d1")!;
    const d2 = out.find((r) => r.driverId === "d2")!;
    // t1's avoidable is split 4 days : 3 days; t2 (no APU) adds idle to d2 but no avoidable.
    expect(d1.avoidableH / d2.avoidableH).toBeCloseTo(4 / 3, 1);
    expect(d2.idleH).toBeCloseTo(100, 0); // 3 days on t1 + 7 on t2, 10 h each
    expect(out[0]!.driverId).toBe("d1"); // largest avoidable cost first
  });

  it("names a day with no attributed driver Unattributed, and leaves out retired trucks", () => {
    const rows = [row({ vehicle_id: "t1", day: DAYS[0]! }), row({ vehicle_id: "gone", day: DAYS[0]!, attributed_driver_id: "d1" })];
    const out = board(rows, [apuTruck("t1")]);
    expect(out.map((r) => [r.driverId, r.driverName])).toEqual([[UNATTRIBUTED_DRIVER_ID, "Unattributed"]]);
  });

  it("a driver whose name is not on the roster reads Unknown driver, never an id", () => {
    const out = board([row({ vehicle_id: "t1", day: DAYS[0]!, attributed_driver_id: "d9" })], [apuTruck("t1")]);
    expect(out[0]!.driverName).toBe("Unknown driver");
  });

  it("judges a truck over the days with data, as the Trucks tab does — never confident on one tab and thin on the other", () => {
    // A 90-day range with one week of rollup history: the Trucks tab counts 7 days, so the truck is
    // fully covered and confident. Counting all 90 would leave it at 8% coverage and blame-free.
    const rows = DAYS.map((day) => row({ vehicle_id: "t1", day, attributed_driver_id: "d1" }));
    const wide = { from: "2026-06-01", to: "2026-08-29" };
    const truck = computeIdleBreakdown(rows, [apuTruck("t1")], new Map(), {
      rangeDays: idleRangeDays(rows, wide.from, wide.to),
      costBasis: COST,
    }).trucks[0]!;
    const [d1] = computeIdleDriverBoard(rows, [apuTruck("t1")], NAMES, new Map(), { ...wide, costBasis: COST });
    expect(truck.confident).toBe(true);
    expect(d1!.avoidableH).toBe(truck.avoidableH);
    expect(d1!.avoidableUsd).toBe(truck.avoidableUsd);
  });
});
