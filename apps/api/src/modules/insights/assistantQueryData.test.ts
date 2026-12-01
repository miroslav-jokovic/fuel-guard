import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { ASSISTANT_DATASET_NAMES, NEVER_EXPOSED_FIELDS } from "@silvicom/shared";
import { assistantQueryData, DATASETS, queryDataCapability, queryDataCapabilityFor } from "./assistantQueryData.js";
import { runCapability } from "../../lib/assistantCapability.js";

/**
 * `query_data` (D-AIN13): the general data tool, wired to the fuel fills. The engine's arithmetic is
 * `assistantDataQuery.test.ts`'s; what is pinned here is the WIRING — the carrier's calendar, the one
 * org-scoped read, a refused field costing no read, and the question that started it answered end to end.
 */
const ORG = "org-1";
const line = (driver: string | null, brand: string | null, net = 400, o: Record<string, unknown> = {}) => ({
  tran_date: "2026-11-02", brand, state: "TX", site: "340", city: "Dallas", unit: "748", driver, tank: "tractor",
  gallons: 100, net_amount: net, retail_amount: null, contract_amount: null, quote_stale_days: null, station_id: "s", ...o,
});
const LINES = [
  line("Ana Diaz", "one9"), line("Ana Diaz", "one9"), line("Ana Diaz", "pilot"), line("Ana Diaz", "one9", 90, { tank: "reefer" }),
  line("Ben Cole", "one9"), line("Ben Cole", "pilot"), line("Ben Cole", "pilot"), line("Ben Cole", "loves"),
];
const rec = () =>
  createSupabaseRecorder({
    tables: { organizations: [{ id: ORG, operating_hours: { tz: "America/Chicago" } }] },
    rpc: { fuel_spend_lines: LINES },
  });

const ONE9_DRIVERS = {
  dataset: "fuel_fills" as const,
  period: "last_n_days" as const,
  days: 90,
  where: [{ field: "tank", op: "eq" as const, value: "tractor" }],
  group_by: ["driver"],
  measures: [
    { as: "one9_fills", fn: "count" as const, where: [{ field: "brand", op: "eq" as const, value: "one9" }] },
    { as: "all_fills", fn: "count" as const },
  ],
  ratios: [{ as: "share", numerator: "one9_fills", denominator: "all_fills" }],
  having: [{ field: "one9_fills", op: "gt" as const, value: 0 }],
  order_by: [{ column: "share", desc: true }],
};

describe("assistantQueryData", () => {
  it("answers 'which drivers use ONE9 all the time' from the fuel fills, on the carrier's calendar", async () => {
    const r = rec();
    // 22:00 Central on 11/29 is still the 29th for the carrier, though UTC has moved on.
    const out = await assistantQueryData(r.client, ORG, ONE9_DRIVERS, new Date("2026-11-30T04:00:00Z"));
    expect(out).toMatchObject({
      dataset: "fuel_fills",
      from: "2026-09-01",
      to: "2026-11-29",
      timezone: "America/Chicago",
      columns: ["driver", "one9_fills", "all_fills", "share"],
      // Ana's reefer top-up at ONE9 is left out by the tank filter, as the model is told to.
      rows: [{ driver: "Ana Diaz", one9_fills: 2, all_fills: 3, share: 0.6667 }, { driver: "Ben Cole", one9_fills: 1, all_fills: 4, share: 0.25 }],
      rows_read: 8,
      rows_matched: 7,
    });
    expect(r.rpcs()).toEqual([{ fn: "fuel_spend_lines", args: { p_from: "2026-09-01", p_to: "2026-11-29", p_vehicles: null, p_org: ORG } }]);
    expectOrgScoped(r, ORG);
  });

  it("refuses a field the dataset does not have, in words, before reading any fill", async () => {
    const r = rec();
    const out = await assistantQueryData(r.client, ORG, { dataset: "fuel_fills", group_by: ["ssn"] });
    expect(out).toEqual({ error: expect.stringMatching(/Unknown field "ssn" in fuel_fills\. Fields: date, month/) });
    expect(r.rpcs()).toEqual([]);
  });

  it("refuses an impossible window, before reading any fill", async () => {
    const r = rec();
    expect(await assistantQueryData(r.client, ORG, { dataset: "fuel_fills", from: "2026-11-30", to: "2026-11-01" })).toEqual({ error: expect.any(String) });
    expect(r.rpcs()).toEqual([]);
  });

  it("the capability refuses a dataset that does not exist and drops a key it does not know", async () => {
    await expect(runCapability(queryDataCapability, rec().client, ORG, { dataset: "drivers_ssn" })).rejects.toThrow(/Invalid arguments for query_data: dataset/);
    const r = rec();
    const out = await runCapability(queryDataCapability, r.client, ORG, { dataset: "fuel_fills", sql: "select * from auth.users" });
    expect(out).toMatchObject({ dataset: "fuel_fills", columns: ["rows"], rows: [{ rows: 8 }] });
  });

  it("names every field and the page tool to prefer in the words the model is shown", () => {
    const d = queryDataCapability.description;
    for (const f of ["driver", "brand", "truck", "state", "gallons", "cost", "one9 (ONE9)"]) expect(d).toContain(f);
    expect(d).toMatch(/NOT for fleet totals of fuel spend, price per gallon, MPG or cost per mile/);
  });

  it("every dataset has a gate and a reader: the shared gate list and the readers here are the same keys", () => {
    expect(Object.keys(DATASETS).sort()).toEqual([...ASSISTANT_DATASET_NAMES].sort());
    for (const [k, { dataset }] of Object.entries(DATASETS)) expect(dataset.key).toBe(k);
  });

  it("refuses a dataset outside the caller's own, before reading anything (a safety manager asking for loads)", async () => {
    const r = rec();
    const out = await assistantQueryData(r.client, ORG, { dataset: "loads" }, new Date(), ["fuel_fills"]);
    expect(out).toEqual({ error: "That dataset is not available with this person's access. Datasets: fuel_fills." });
    expect(r.rpcs()).toEqual([]);
    expect(r.forTable("organizations")).toEqual([]);
  });

  it("shows a caller only their datasets: the enum and the field list hold nothing else", async () => {
    const fuelOnly = queryDataCapabilityFor(["fuel_fills"]);
    expect(fuelOnly.description).toContain("Dataset fuel_fills");
    expect(fuelOnly.description).not.toContain("Dataset loads");
    expect(fuelOnly.description).not.toContain("customer");
    await expect(runCapability(fuelOnly, rec().client, ORG, { dataset: "loads" })).rejects.toThrow(/Invalid arguments for query_data: dataset/);
    expect(queryDataCapability.description).toContain("Dataset loads");
  });

  it("shows a load's rate only to a holder of dispatch.load_rates (Q-AIN12 (b))", () => {
    const without = queryDataCapabilityFor(["loads"]).description;
    const holder = queryDataCapabilityFor(["loads"], { "dispatch.load_rates": true }).description;
    expect(without).not.toMatch(/rate_per_mile|split_trips|\brate \(number\)/);
    expect(holder).toMatch(/rate \(number\)/);
    expect(holder).toContain("split_trips");
  });

  it("no dataset carries a never-exposed field (D-AI7), whatever it is named in the catalogue", () => {
    for (const { dataset } of Object.values(DATASETS)) {
      for (const f of Object.keys(dataset.fields)) expect(NEVER_EXPOSED_FIELDS, `${dataset.key}.${f}`).not.toContain(f.toLowerCase());
    }
  });
});
