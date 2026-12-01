import { beforeEach, describe, expect, it, vi } from "vitest";
import { NEVER_EXPOSED_FIELDS, runDataQuery } from "@silvicom/shared";

/**
 * `query_data`'s `driver_files` dataset (D-AIN13). Its header promises the Drivers page's own derivation
 * (`getComplianceOverview` on the carrier's today, default horizon, no Med-Stop or papers), flattened to one
 * row per non-current item, never a date judged here.
 */
const getComplianceOverview = vi.fn();
const orgToday = vi.fn();
vi.mock("./complianceOverview.js", () => ({ getComplianceOverview: (...a: unknown[]) => getComplianceOverview(...a) }));
vi.mock("../org/index.js", () => ({ orgToday: (...a: unknown[]) => orgToday(...a) }));
const { DRIVER_FILES_DATASET, readDriverFilesDataset } = await import("./assistantDriverFilesDataset.js");

const item = (label: string, state: string, goodUntil: string | null, daysRemaining: number | null) => ({
  key: label, label, citation: "", group: "medical", state, goodUntil, evidenceDate: null, daysRemaining,
});

beforeEach(() => {
  orgToday.mockReset().mockResolvedValue("2026-12-01");
  getComplianceOverview.mockReset().mockResolvedValue({
    drivers: [
      { driver_id: "d1", driver_name: "Ana Diaz", driver_status: "active", state: "incomplete", attention: [item("Medical certificate", "expiring", "2026-12-20", 19), item("Annual review", "missing", null, null)] },
      { driver_id: "d2", driver_name: "Ben Cole", driver_status: "active", state: "incomplete", attention: [item("Medical certificate", "expired", "2026-11-15", -16)] },
      { driver_id: "d3", driver_name: "Cy Ruiz", driver_status: "active", state: "complete", attention: [] },
    ],
    includesHazmat: false,
    truncated: false,
  });
});

describe("readDriverFilesDataset", () => {
  it("asks the page's derivation on the carrier's today, with no Med-Stop or papers option, and flattens its open items", async () => {
    const rows = await readDriverFilesDataset({} as never, "org-1");
    expect(getComplianceOverview).toHaveBeenCalledWith({}, "org-1", "2026-12-01");
    expect(rows.map((r) => [r.driver, r.item, r.state, r.good_until_month, r.days_remaining, r.as_of])).toEqual([
      ["Ana Diaz", "Medical certificate", "expiring", "2026-12", 19, "2026-12-01"],
      ["Ana Diaz", "Annual review", "missing", null, null, "2026-12-01"],
      ["Ben Cole", "Medical certificate", "expired", "2026-11", -16, "2026-12-01"],
    ]);
  });

  it("answers 'which item is most often not current' by counting rows per item", async () => {
    const rows = await readDriverFilesDataset({} as never, "org-1");
    const out = runDataQuery(DRIVER_FILES_DATASET, rows, { group_by: ["item"], measures: [{ as: "drivers", fn: "count_distinct", field: "driver" }], order_by: [{ column: "drivers", desc: true }] });
    expect(out).toMatchObject({ ok: true, result: { rows: [{ item: "Medical certificate", drivers: 2 }, { item: "Annual review", drivers: 1 }] } });
  });

  it("carries no never-exposed field (no licence number, no date of birth, no test result)", () => {
    for (const f of Object.keys(DRIVER_FILES_DATASET.fields)) expect(NEVER_EXPOSED_FIELDS).not.toContain(f);
    expect(Object.keys(DRIVER_FILES_DATASET.fields).filter((f) => /test|result|license|licence|dob|birth/i.test(f))).toEqual([]);
  });
});
