import { beforeEach, describe, expect, it, vi } from "vitest";
import { NEVER_EXPOSED_FIELDS, runDataQuery } from "@silvicom/shared";

/**
 * `query_data`'s `inspections` dataset (D-AIN13). Its header promises the page's own list read with units,
 * FMCSA's blank counts kept unknown (never a clean inspection), the power unit's and first trailer's
 * company numbers with the match shown, and no driver field (the attribution is the inspection page's).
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
  it("reads the page's list with units, one row each; blank counts stay unknown, never clean", async () => {
    const rows = await readInspectionsDataset({} as never, "org-1", { from: "2026-11-01", to: "2026-11-30" });
    expect(readRoadsideInspections).toHaveBeenCalledWith({}, "org-1", { from: "2026-11-01", to: "2026-11-30", withUnits: true });
    expect(rows.map((r) => [r.state, r.level, r.truck, r.unit_matched, r.trailer, r.clean, r.out_of_service, r.hazmat_placard])).toEqual([
      ["TX", 2, "748", "yes", "5301", "yes", "no", "no"],
      ["OK", 1, "751", "no", null, "no", "yes", "no"],
      ["TX", 2, null, null, null, null, null, null],
    ]);
  });

  it("answers 'out-of-service rate by level' with a conditioned count over a count", async () => {
    const rows = await readInspectionsDataset({} as never, "org-1", { from: "2026-11-01", to: "2026-11-30" });
    const out = runDataQuery(INSPECTIONS_DATASET, rows, {
      group_by: ["level"],
      measures: [{ as: "oos", fn: "count", where: [{ field: "out_of_service", op: "eq", value: "yes" }] }, { as: "all", fn: "count" }],
      ratios: [{ as: "oos_rate", numerator: "oos", denominator: "all" }],
      order_by: [{ column: "level" }],
    });
    expect(out).toMatchObject({ ok: true, result: { rows: [{ level: 1, oos: 1, all: 1, oos_rate: 1 }, { level: 2, oos: 0, all: 2, oos_rate: 0 }] } });
  });

  it("fails the question rather than answer from a failed read, and has no driver or never-exposed field", async () => {
    readRoadsideInspections.mockResolvedValue({ error: { message: "boom" } });
    await expect(readInspectionsDataset({} as never, "org-1", { from: "2026-11-01", to: "2026-11-30" })).rejects.toThrow("boom");
    const fields = Object.keys(INSPECTIONS_DATASET.fields);
    expect(fields).not.toContain("driver");
    for (const f of fields) expect(NEVER_EXPOSED_FIELDS).not.toContain(f);
  });
});
