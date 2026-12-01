import { beforeEach, describe, expect, it, vi } from "vitest";
import { NEVER_EXPOSED_FIELDS, runDataQuery } from "@silvicom/shared";

/**
 * `query_data`'s `loads` dataset (D-AIN13). Its header promises the rows are the Loads page's Delivered
 * tab — `listLoads` with the page's own delivery instants, kept to the `delivered` queue — each dated by
 * the carrier's delivery DAY, lane from the first pickup and the last delivery, McLeod's miles kept as
 * given (none stays empty, never 0), and no rate. So `listLoads` is a spy answering rows the Delivered
 * tab would not list beside ones it would, with a delivery that is the next day in UTC.
 */
const listLoads = vi.fn();
vi.mock("./dispatchLoads/queries.js", () => ({ listLoads: (...a: unknown[]) => listLoads(...a) }));
const { LOADS_DATASET, readLoadsDataset } = await import("./assistantLoadsDataset.js");

const ORG = "org-1";
const stop = (seq: number, kind: "pickup" | "dropoff", city: string, state: string, left: string | null) => ({
  seq, kind, city, state, actual_departure_at: left, completed_at: null,
});
const load = (o: Record<string, unknown>) => ({
  status: "delivered", source: "tms", external_status: "D", ref: "L1", equipment: "Van", commodity: "Paper",
  hazmat: false, loaded: true, total_miles: 500, customer_name: "Acme", driver_name: "Ana Diaz", co_driver_name: null,
  dispatcher_name: "EAST", vehicle_unit: "748", trailer_unit: "5301",
  stops: [stop(1, "pickup", "Joliet", "IL", "2026-11-02T14:00:00Z"), stop(2, "dropoff", "Dallas", "TX", "2026-11-03T20:00:00Z")],
  ...o,
});

beforeEach(() => listLoads.mockReset());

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

  it("offers no rate, revenue or never-exposed field (rates sit behind dispatch.load_rates)", () => {
    const fields = Object.keys(LOADS_DATASET.fields);
    for (const f of fields) expect(NEVER_EXPOSED_FIELDS).not.toContain(f);
    expect(fields.filter((f) => /rate|revenue|pay|charge|amount/i.test(f))).toEqual([]);
  });
});
