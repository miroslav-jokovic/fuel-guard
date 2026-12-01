import { beforeEach, describe, expect, it, vi } from "vitest";
import { NEVER_EXPOSED_FIELDS, runDataQuery } from "@silvicom/shared";

/**
 * `query_data`'s `idle_days` dataset (D-AIN13). Its header promises the rows are the Idling page's own three
 * reads, kept to the in-service trucks the page counts, hours as measured (engine-on = idle + drive, as
 * the page's driver board defines it), and NO avoidable or cost figure — those are `idle_report`'s.
 */
const readRollupRows = vi.fn();
const readVehicles = vi.fn();
const readDriverNames = vi.fn();
vi.mock("./fuelIdleVerdict.js", () => ({
  readRollupRows: (...a: unknown[]) => readRollupRows(...a),
  readVehicles: (...a: unknown[]) => readVehicles(...a),
  readDriverNames: (...a: unknown[]) => readDriverNames(...a),
}));
const { IDLE_DAYS_DATASET, readIdleDataset } = await import("./assistantIdleDataset.js");

const ORG = "org-1";
const day = (vehicle_id: string, d: string, idle: number, drive: number, o: Record<string, unknown> = {}) => ({
  vehicle_id, day: d, idle_sec: idle * 3600, drive_sec: drive * 3600, rest_idle_sec: 0, work_idle_sec: 0, attributed_driver_id: "d1", ...o,
});

beforeEach(() => {
  readRollupRows.mockReset().mockResolvedValue([
    day("v748", "2026-11-28", 3, 5, { rest_idle_sec: 2 * 3600, work_idle_sec: 3600 }), // a Saturday
    day("v748", "2026-11-30", 1, 9),
    day("v751", "2026-11-28", 6, 0, { attributed_driver_id: null }),
    day("vSOLD", "2026-11-28", 9, 0), // not in service: the page does not count it
  ]);
  readVehicles.mockReset().mockResolvedValue([
    { id: "v748", unitNumber: "748", hasApu: false, hasOptimizedIdle: null, learnedCapability: "unknown" },
    { id: "v751", unitNumber: "751", hasApu: true, hasOptimizedIdle: false, learnedCapability: "apu" },
  ]);
  readDriverNames.mockReset().mockResolvedValue(new Map([["d1", "Ana Diaz"]]));
});

describe("readIdleDataset", () => {
  it("reads the Idling page's own rows, in-service trucks only, hours as measured", async () => {
    const rows = await readIdleDataset({} as never, ORG, { from: "2026-11-01", to: "2026-11-30" });
    expect(readRollupRows).toHaveBeenCalledWith({}, ORG, "2026-11-01", "2026-11-30");
    expect(readVehicles).toHaveBeenCalledWith({}, ORG);
    expect(rows).toEqual([
      expect.objectContaining({ date: "2026-11-28", weekday: "Sat", truck: "748", driver: "Ana Diaz", idle_hours: 3, drive_hours: 5, engine_on_hours: 8, rest_idle_hours: 2, work_idle_hours: 1, apu: "no", optimized_idle: "unknown" }),
      expect.objectContaining({ date: "2026-11-30", weekday: "Mon", truck: "748", idle_hours: 1, engine_on_hours: 10 }),
      expect.objectContaining({ truck: "751", driver: null, apu: "yes", optimized_idle: "no" }),
    ]);
  });

  it("answers 'idle share on weekends vs weekdays' with a ratio of sums, as the model is told", async () => {
    const rows = await readIdleDataset({} as never, ORG, { from: "2026-11-01", to: "2026-11-30" });
    const out = runDataQuery(IDLE_DAYS_DATASET, rows, {
      where: [{ field: "truck", op: "eq", value: "748" }],
      group_by: ["weekday"],
      measures: [{ as: "idle", fn: "sum", field: "idle_hours" }, { as: "on", fn: "sum", field: "engine_on_hours" }],
      ratios: [{ as: "idle_share", numerator: "idle", denominator: "on" }],
      order_by: [{ column: "idle_share", desc: true }],
    });
    expect(out).toMatchObject({ ok: true, result: { rows: [{ weekday: "Sat", idle_share: 0.375 }, { weekday: "Mon", idle_share: 0.1 }] } });
  });

  it("offers no avoidable, cost or score field (idle_report's official figures) and no never-exposed field", () => {
    const fields = Object.keys(IDLE_DAYS_DATASET.fields);
    expect(fields.filter((f) => /avoid|cost|usd|score|price|gallon/i.test(f))).toEqual([]);
    for (const f of fields) expect(NEVER_EXPOSED_FIELDS).not.toContain(f);
    expect(IDLE_DAYS_DATASET.description).toMatch(/NOT for avoidable idle, idle cost or the idle score.*idle_report/);
  });
});
