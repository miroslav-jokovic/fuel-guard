import { describe, expect, it } from "vitest";
import { dataConditionHolds, dataQuerySchema, runDataQuery, type DataDataset, type DataRow } from "./assistantDataQuery.js";

/**
 * `query_data`'s engine (D-AIN13). The headline case is the question that started it (2026-11-30):
 * "which drivers use ONE9 truck stops all the time" — fills grouped by driver, ONE9 fills beside all
 * fills, the share as a ratio — answered with no ONE9-specific code anywhere.
 */
const DS: DataDataset = {
  key: "fuel_fills",
  description: "test",
  fields: {
    date: { type: "date", description: "" },
    driver: { type: "text", description: "" },
    brand: { type: "text", description: "" },
    truck: { type: "text", description: "" },
    gallons: { type: "number", description: "" },
    cost: { type: "number", description: "" },
  },
};
const fill = (driver: string | null, brand: string | null, cost = 400, o: Partial<DataRow> = {}): DataRow => ({
  date: "2026-11-02", driver, brand, truck: "748", gallons: 100, cost, ...o,
});
const ROWS: DataRow[] = [
  fill("Ana Diaz", "one9"), fill("Ana Diaz", "one9", 300), fill("Ana Diaz", "pilot"),
  fill("Ben Cole", "one9"), fill("Ben Cole", "pilot"), fill("Ben Cole", "pilot"), fill("Ben Cole", "loves"),
  fill("Cy Dunn", "pilot"),
  fill(null, null, 520),
];
const run = (q: object) => runDataQuery(DS, ROWS, dataQuerySchema.parse(q));

describe("runDataQuery", () => {
  it("answers 'which drivers use ONE9 all the time' as a query: share of each driver's own fills", () => {
    const out = run({
      group_by: ["driver"],
      measures: [
        { as: "one9_fills", fn: "count", where: [{ field: "brand", op: "eq", value: "ONE9" }] },
        { as: "all_fills", fn: "count" },
        { as: "one9_spend", fn: "sum", field: "cost", where: [{ field: "brand", op: "eq", value: "one9" }] },
      ],
      ratios: [{ as: "share", numerator: "one9_fills", denominator: "all_fills" }],
      having: [{ field: "one9_fills", op: "gt", value: 0 }],
      order_by: [{ column: "share", desc: true }],
    });
    expect(out).toEqual({
      ok: true,
      result: {
        columns: ["driver", "one9_fills", "all_fills", "one9_spend", "share"],
        rows: [
          { driver: "Ana Diaz", one9_fills: 2, all_fills: 3, one9_spend: 700, share: 0.6667 },
          { driver: "Ben Cole", one9_fills: 1, all_fills: 4, one9_spend: 400, share: 0.25 },
        ],
        groups_total: 2,
        rows_read: 9,
        rows_matched: 9,
      },
    });
  });

  it("with no group_by gives one total row, and a total over nothing is zeros, not no answer", () => {
    expect(run({ measures: [{ as: "spend", fn: "sum", field: "cost" }] })).toMatchObject({ ok: true, result: { rows: [{ spend: 3620 }] } });
    expect(run({ where: [{ field: "brand", op: "eq", value: "ta" }], measures: [{ as: "n", fn: "count" }] }))
      .toMatchObject({ ok: true, result: { rows: [{ n: 0 }], rows_matched: 0 } });
  });

  it("keeps a null key as its own group, so the sums add up to the whole", () => {
    const out = run({ group_by: ["driver"], measures: [{ as: "spend", fn: "sum", field: "cost" }] });
    if (!out.ok) throw new Error(out.error);
    expect(out.result.rows.find((r) => r.driver === null)).toEqual({ driver: null, spend: 520 });
    expect(out.result.rows.reduce((s, r) => s + (r.spend as number), 0)).toBe(3620);
  });

  it("defaults to a row count sorted highest first, and caps the rows it returns", () => {
    const out = run({ group_by: ["brand"], limit: 2 });
    expect(out).toMatchObject({ ok: true, result: { columns: ["brand", "rows"], rows: [{ brand: "pilot", rows: 4 }, { brand: "one9", rows: 3 }], groups_total: 4 } });
    const many = runDataQuery(DS, Array.from({ length: 80 }, (_, i) => fill(`D${i}`, "pilot")), { group_by: ["driver"], limit: 500 });
    expect(many.ok && many.result.rows.length).toBe(50);
  });

  it("refuses an unknown field, by name, before reading a row — the model can correct itself", () => {
    expect(run({ group_by: ["ssn"] })).toEqual({ ok: false, error: expect.stringMatching(/Unknown field "ssn".*Fields: date, driver/) });
    expect(run({ where: [{ field: "password", op: "eq", value: "x" }] })).toMatchObject({ ok: false });
    expect(run({ measures: [{ as: "x", fn: "sum", field: "driver" }] })).toMatchObject({ ok: false, error: expect.stringMatching(/needs a number field/) });
    expect(run({ measures: [{ as: "x", fn: "avg" }] })).toMatchObject({ ok: false, error: expect.stringMatching(/needs a field/) });
    expect(run({ order_by: [{ column: "nope" }] })).toMatchObject({ ok: false, error: expect.stringMatching(/not an output column/) });
    expect(run({ ratios: [{ as: "r", numerator: "a", denominator: "rows" }] })).toMatchObject({ ok: false });
    expect(run({ where: [{ field: "brand", op: "eq" }] })).toMatchObject({ ok: false, error: expect.stringMatching(/needs a value/) });
  });

  it("a zero denominator is null, never Infinity or 0", () => {
    const out = run({
      group_by: ["driver"],
      measures: [{ as: "ta", fn: "count", where: [{ field: "brand", op: "eq", value: "ta" }] }, { as: "loves", fn: "count", where: [{ field: "brand", op: "eq", value: "loves" }] }],
      ratios: [{ as: "r", numerator: "loves", denominator: "ta" }],
    });
    expect(out.ok && out.result.rows.every((r) => r.r === null)).toBe(true);
  });

  it("averages, mins, maxes and counts distinct values over non-empty values only", () => {
    const out = run({ measures: [
      { as: "avg", fn: "avg", field: "cost" }, { as: "min", fn: "min", field: "cost" }, { as: "max", fn: "max", field: "date" },
      { as: "drivers", fn: "count_distinct", field: "driver" },
    ] });
    expect(out).toMatchObject({ ok: true, result: { rows: [{ avg: 402.2222, min: 300, max: "2026-11-02", drivers: 3 }] } });
  });
});

describe("dataConditionHolds", () => {
  it("compares text without case, lists with in/not_in, and numbers and dates in order", () => {
    expect(dataConditionHolds("ONE9", { op: "eq", value: "one9" })).toBe(true);
    expect(dataConditionHolds("loves", { op: "in", value: ["Pilot", "Loves"] })).toBe(true);
    expect(dataConditionHolds("loves", { op: "not_in", value: ["pilot"] })).toBe(true);
    expect(dataConditionHolds("PILOT FERNLEY 340", { op: "contains", value: "fernley" })).toBe(true);
    expect(dataConditionHolds(150, { op: "gte", value: "150" })).toBe(true);
    expect(dataConditionHolds("2026-11-02", { op: "lt", value: "2026-11-10" })).toBe(true);
    expect(dataConditionHolds(748, { op: "eq", value: "748" })).toBe(true);
  });

  it("a missing value matches only the negative and the emptiness tests", () => {
    expect(dataConditionHolds(null, { op: "eq", value: "x" })).toBe(false);
    expect(dataConditionHolds(null, { op: "neq", value: "x" })).toBe(true);
    expect(dataConditionHolds(null, { op: "gt", value: 1 })).toBe(false);
    expect(dataConditionHolds("", { op: "is_empty" })).toBe(true);
    expect(dataConditionHolds("a", { op: "not_empty" })).toBe(true);
  });
});
