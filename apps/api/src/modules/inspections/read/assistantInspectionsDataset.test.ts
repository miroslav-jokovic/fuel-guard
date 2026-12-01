import { beforeEach, describe, expect, it, vi } from "vitest";
import { NEVER_EXPOSED_FIELDS, roadsideStats, runDataQuery } from "@silvicom/shared";

/**
 * `query_data`'s `inspections` dataset (D-AIN13). Its header promises the page's own list read with units,
 * the Roadside card's own predicates for clean and out-of-service (so the card's rates come back out of the
 * engine exactly), the power unit's and first trailer's company numbers with the match shown, and the
 * driver, CSA points and categories from the inbox's own work read (`readInspectionsWork`, Q-AIN13 (b)).
 */
const readRoadsideInspections = vi.fn();
vi.mock("./inspectionsList.js", () => ({ readRoadsideInspections: (...a: unknown[]) => readRoadsideInspections(...a) }));
const readInspectionsWork = vi.fn();
vi.mock("./inspectionsWork.js", () => ({ readInspectionsWork: (...a: unknown[]) => readInspectionsWork(...a) }));
vi.mock("../../org/index.js", () => ({ orgToday: async () => "2026-12-01" }));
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

const workLine = (id: string, o: Record<string, unknown> = {}) => ({
  id, driver: null, open: { total: 0, byOwner: { safety: 0, maintenance: 0 } }, next: null, points: null, awaitsReport: false, categories: [], ...o,
});

beforeEach(() => {
  readInspectionsWork.mockReset().mockResolvedValue([
    workLine("i1", { driver: { name: "Ana Diaz", by: "samsara" }, points: 0 }),
    workLine("i2", { driver: { name: "Ben Cole", by: "person" }, points: 12, categories: [3, 1], next: { title: "Upload the officer's report", owner: "safety", dueOn: null, clock: null } }),
  ]);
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
    expect(readInspectionsWork).toHaveBeenCalledWith({}, "org-1", { from: "2026-11-01", to: "2026-11-30", today: "2026-12-01" });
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

  it("names the driver as the inbox does, with whose word it is; an unsettled inspection names nobody (Q-AIN13 (b))", async () => {
    const rows = await readInspectionsDataset({} as never, "org-1", { from: "2026-11-01", to: "2026-11-30" });
    expect(rows.map((r) => [r.driver, r.driver_by, r.csa_points, r.next_step])).toEqual([
      ["Ana Diaz", "samsara", 0, null],
      ["Ben Cole", "person", 12, "Upload the officer's report"],
      [null, null, null, null],
    ]);
    expect(String(rows[1]!.categories)).toMatch(/,/);
  });

  it("fails the question rather than answer from a failed read, and has no never-exposed field", async () => {
    readRoadsideInspections.mockResolvedValue({ error: { message: "boom" } });
    await expect(readInspectionsDataset({} as never, "org-1", { from: "2026-11-01", to: "2026-11-30" })).rejects.toThrow("boom");
    readRoadsideInspections.mockResolvedValue([]);
    readInspectionsWork.mockResolvedValue({ error: { message: "work boom" } });
    await expect(readInspectionsDataset({} as never, "org-1", { from: "2026-11-01", to: "2026-11-30" })).rejects.toThrow("work boom");
    for (const f of Object.keys(INSPECTIONS_DATASET.fields)) expect(NEVER_EXPOSED_FIELDS).not.toContain(f);
  });
});
