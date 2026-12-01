import { beforeEach, describe, expect, it, vi } from "vitest";
import { NEVER_EXPOSED_FIELDS, roadsideStats, runDataQuery } from "@silvicom/shared";

/**
 * `query_data`'s `inspections` dataset (D-AIN13). Its header promises the page's own list read with units,
 * the Roadside card's own predicates for clean and out-of-service (so the card's rates come back out of the
 * engine exactly), the power unit's and first trailer's company numbers with the match shown, and no
 * driver field (the attribution is the inspection page's).
 */
const readRoadsideInspections = vi.fn();
vi.mock("./inspectionsList.js", () => ({ readRoadsideInspections: (...a: unknown[]) => readRoadsideInspections(...a) }));
const { INSPECTIONS_DATASET, readInspectionsDataset } = await import("./assistantInspectionsDataset.js");

const insp = (o: Record<string, unknown>) => ({
  id: "i1", reportNumber: "TX1", reportState: "TX", inspectionDate: "2026-11-03", level: 2, locationDesc: "I-35", hazmatPlacardRequired: false,
  violations: 0, driverOos: 0, vehicleOos: 0, hazmatOos: 0,
  units: [
    { seq: 1, kind: "tractor", companyNumber: "748", plate: null, plateState: null, matched: true },
    { seq: 2, kind: "trailer", companyNumber: "5301", plate: null, plateState: null, matched: false },
  ],
  ...o,
});

beforeEach(() => {
  readRoadsideInspections.mockReset().mockResolvedValue([
    insp({}),
    insp({ id: "i2", reportState: "OK", level: 1, violations: 3, vehicleOos: 1, units: [{ seq: 1, kind: "tractor", companyNumber: "751", plate: null, plateState: null, matched: false }] }),
    insp({ id: "i3", violations: null, driverOos: null, vehicleOos: null, hazmatOos: null, hazmatPlacardRequired: null, units: [] }),
  ]);
});

describe("readInspectionsDataset", () => {
  it("reads the page's list with units, one row each; a blank violation count is not clean (Q-FM8 (a))", async () => {
    const rows = await readInspectionsDataset({} as never, "org-1", { from: "2026-11-01", to: "2026-11-30" });
    expect(readRoadsideInspections).toHaveBeenCalledWith({}, "org-1", { from: "2026-11-01", to: "2026-11-30", withUnits: true });
    expect(rows.map((r) => [r.state, r.level, r.truck, r.unit_matched, r.trailer, r.clean, r.vehicle_oos, r.oos_violations])).toEqual([
      ["TX", 2, "748", "yes", "5301", "yes", "no", 0],
      ["OK", 1, "751", "no", null, "no", "yes", 1],
      ["TX", 2, null, null, null, "no", "no", null],
    ]);
  });

  it("the Roadside card's clean and OOS rates come out of the engine exactly, by the words the model is given", async () => {
    const list = [
      ...(await readRoadsideInspections()),
      insp({ id: "i4", level: 3, driverOos: 1, units: [] }), // driver-only: in the driver rate's whole, not the vehicle's
      insp({ id: "i5", level: 5, vehicleOos: 2, units: [] }), // vehicle-only
    ];
    readRoadsideInspections.mockResolvedValue(list);
    const rows = await readInspectionsDataset({} as never, "org-1", { from: "2026-11-01", to: "2026-11-30" });
    const card = roadsideStats(list as never, null);
    const count = (as: string, field?: string) => ({ as, fn: "count" as const, ...(field ? { where: [{ field, op: "eq" as const, value: "yes" }] } : {}) });
    const out = runDataQuery(INSPECTIONS_DATASET, rows, {
      measures: [count("clean", "clean"), count("all"), count("v_oos", "vehicle_oos"), count("v_all", "vehicle_inspection"), count("d_oos", "driver_oos"), count("d_all", "driver_inspection")],
    });
    expect(out.ok && out.result.rows[0]).toMatchObject({
      clean: card.clean.count, all: card.clean.of,
      v_oos: card.vehicleOos.count, v_all: card.vehicleOos.of,
      d_oos: card.driverOos.count, d_all: card.driverOos.of,
    });
    expect(card.vehicleOos.of).not.toBe(card.clean.of); // the wholes differ — one OOS rate over all would be wrong
  });

  it("fails the question rather than answer from a failed read, and has no driver or never-exposed field", async () => {
    readRoadsideInspections.mockResolvedValue({ error: { message: "boom" } });
    await expect(readInspectionsDataset({} as never, "org-1", { from: "2026-11-01", to: "2026-11-30" })).rejects.toThrow("boom");
    const fields = Object.keys(INSPECTIONS_DATASET.fields);
    expect(fields).not.toContain("driver");
    for (const f of fields) expect(NEVER_EXPOSED_FIELDS).not.toContain(f);
  });
});
