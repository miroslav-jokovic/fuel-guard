import { beforeEach, describe, expect, it, vi } from "vitest";
import { datasetForCaller, LOAD_RATES_PERMISSION, NEVER_EXPOSED_FIELDS, runDataQuery } from "@silvicom/shared";

/**
 * `query_data`'s `loads` dataset (D-AIN13). Its header promises the rows are the Loads page's Delivered
 * tab — `listLoads` with the page's own delivery instants, kept to the `delivered` queue — each dated by
 * the carrier's delivery DAY, lane from the first pickup and the last delivery, McLeod's miles kept as
 * given (none stays empty, never 0), and no rate. So `listLoads` is a spy answering rows the Delivered
 * tab would not list beside ones it would, with a delivery that is the next day in UTC.
 */
const listLoads = vi.fn();
vi.mock("./dispatchLoads/queries.js", () => ({ listLoads: (...a: unknown[]) => listLoads(...a) }));
const readLoadCharges = vi.fn();
vi.mock("./loadCharges.js", () => ({ readLoadCharges: (...a: unknown[]) => readLoadCharges(...a) }));
const { LOADS_DATASET, readLoadsDataset } = await import("./assistantLoadsDataset.js");

const ORG = "org-1";
const stop = (seq: number, kind: "pickup" | "dropoff", city: string, state: string, left: string | null) => ({
  seq, kind, city, state, actual_departure_at: left, completed_at: null,
});
const load = (o: Record<string, unknown>) => ({
  id: String(o.ref ?? "L1"),
  status: "delivered", source: "tms", external_status: "D", ref: "L1", equipment: "Van", commodity: "Paper",
  hazmat: false, loaded: true, total_miles: 500, customer_name: "Acme", driver_name: "Ana Diaz", co_driver_name: null,
  dispatcher_name: "EAST", vehicle_unit: "748", trailer_unit: "5301",
  stops: [stop(1, "pickup", "Joliet", "IL", "2026-11-02T14:00:00Z"), stop(2, "dropoff", "Dallas", "TX", "2026-11-03T20:00:00Z")],
  ...o,
});

beforeEach(() => {
  listLoads.mockReset();
  readLoadCharges.mockReset();
});
const NOV = { from: "2026-11-01", to: "2026-11-30", timezone: "America/Chicago" };
const charge = (total: number, billed: number | null, legs = 1) => ({
  total_charge: total, linehaul: total - 100, other_charges: 100, currency: "USD", billed_miles: billed, order_loaded_movements: legs,
});

describe("readLoadsDataset", () => {
  it("reads the Delivered tab's rows with the page's instants, one row per delivered load, dated on the carrier's clock", async () => {
    listLoads.mockResolvedValue([
      load({}),
      // 03:30 UTC on 11/05 is still 11/04 in Chicago: the carrier's day, not UTC's.
      load({
        ref: "L2", customer_name: "Beta", equipment: "Reefer", hazmat: true, total_miles: null, loaded: false, co_driver_name: "Ben Cole",
        stops: [stop(1, "pickup", "Gary", "IN", null), stop(2, "dropoff", "Tulsa", "OK", null), stop(3, "dropoff", "Waco", "TX", "2026-11-05T03:30:00Z")],
      }),
      load({ ref: "L3", status: "in_transit", external_status: "P" }), // on the board, not on the Delivered tab
    ]);
    const rows = await readLoadsDataset({} as never, ORG, { from: "2026-11-01", to: "2026-11-30", timezone: "America/Chicago" });
    expect(listLoads).toHaveBeenCalledWith({}, ORG, { from: "2026-11-01T05:00:00.000Z", before: "2026-12-01T06:00:00.000Z" });
    expect(rows).toEqual([
      expect.objectContaining({
        date: "2026-11-03", month: "2026-11", week: "2026-11-02", weekday: "Tue", pickup_date: "2026-11-02", load: "L1",
        truck: "748", trailer: "5301", driver: "Ana Diaz", co_driver: null, dispatcher: "EAST", customer: "Acme",
        type: "Regular", hazmat: "no", loaded: "loaded", miles: 500, stops: 2,
        origin_city: "Joliet", origin_state: "IL", destination_city: "Dallas", destination_state: "TX",
      }),
      expect.objectContaining({
        date: "2026-11-04", pickup_date: null, load: "L2", type: "Reefer", hazmat: "yes", loaded: "empty", miles: null, stops: 3,
        co_driver: "Ben Cole", origin_state: "IN", destination_city: "Waco", destination_state: "TX",
      }),
    ]);
  });

  it("answers 'loads per customer' through the engine, empty moves left out when asked", async () => {
    listLoads.mockResolvedValue([load({}), load({ ref: "L2" }), load({ ref: "L3", loaded: false }), load({ ref: "L4", customer_name: "Beta", total_miles: 300 })]);
    const rows = await readLoadsDataset({} as never, ORG, { from: "2026-11-01", to: "2026-11-30", timezone: "America/Chicago" });
    const out = runDataQuery(LOADS_DATASET, rows, {
      where: [{ field: "loaded", op: "eq", value: "loaded" }],
      group_by: ["customer"],
      measures: [{ as: "loads", fn: "count" }, { as: "avg_miles", fn: "avg", field: "miles" }],
      order_by: [{ column: "loads", desc: true }],
    });
    expect(out).toMatchObject({ ok: true, result: { rows: [{ customer: "Acme", loads: 2, avg_miles: 500 }, { customer: "Beta", loads: 1, avg_miles: 300 }] } });
  });

  it("every price field needs dispatch.load_rates, and no field is a never-exposed one (D-AI7)", () => {
    const fields = Object.entries(LOADS_DATASET.fields);
    for (const [f] of fields) expect(NEVER_EXPOSED_FIELDS).not.toContain(f);
    const priced = fields.filter(([f]) => /rate|linehaul|billed|split|revenue|charge/i.test(f));
    expect(priced.map(([f]) => f)).toEqual(["rate", "linehaul", "billed_miles", "rate_per_mile", "split_trips"]);
    for (const [, d] of priced) expect(d.requires).toBe(LOAD_RATES_PERMISSION);
  });

  it("without dispatch.load_rates the price fields do not exist and load_charges is never read (D-RATE7)", async () => {
    listLoads.mockResolvedValue([load({})]);
    const cut = datasetForCaller(LOADS_DATASET, {});
    expect(Object.keys(cut.fields)).not.toContain("rate");
    const rows = await readLoadsDataset({} as never, ORG, NOV, cut);
    expect(readLoadCharges).not.toHaveBeenCalled();
    expect(Object.keys(rows[0]!)).not.toContain("rate");
    expect(runDataQuery(cut, rows, { measures: [{ as: "r", fn: "sum", field: "rate" }] })).toEqual({ ok: false, error: expect.stringMatching(/Unknown field "rate"/) });
  });

  it("with dispatch.load_rates: the order's figures from load_charges, per-mile on BILLED miles, a split order marked, no price left empty", async () => {
    listLoads.mockResolvedValue([load({ ref: "A" }), load({ ref: "B", customer_name: "Beta" }), load({ ref: "C", loaded: false })]);
    readLoadCharges.mockResolvedValue(new Map([["A", charge(2000, 800)], ["B", charge(3000, null, 2)]]));
    const cut = datasetForCaller(LOADS_DATASET, { [LOAD_RATES_PERMISSION]: true });
    const rows = await readLoadsDataset({} as never, ORG, NOV, cut);
    expect(readLoadCharges).toHaveBeenCalledWith({}, ORG, ["A", "B", "C"]);
    expect(rows.map((r) => [r.load, r.rate, r.linehaul, r.billed_miles, r.rate_per_mile, r.split_trips])).toEqual([
      ["A", 2000, 1900, 800, 2.5, 1],
      ["B", 3000, 2900, null, null, 2],
      ["C", null, null, null, null, null],
    ]);
    // "Revenue per customer, split orders left out" — the words the model is given, run through the engine.
    const out = runDataQuery(cut, rows, {
      where: [{ field: "split_trips", op: "lte", value: 1 }],
      group_by: ["customer"],
      measures: [{ as: "revenue", fn: "sum", field: "rate" }],
    });
    expect(out).toMatchObject({ ok: true, result: { rows: [{ customer: "Acme", revenue: 2000 }] } });
  });
});
