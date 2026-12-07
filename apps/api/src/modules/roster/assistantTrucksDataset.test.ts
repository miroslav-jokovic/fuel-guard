import { describe, expect, it } from "vitest";
import { NEVER_EXPOSED_FIELDS, runDataQuery } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { TRUCKS_DATASET, readTrucksDataset } from "./assistantTrucksDataset.js";

/**
 * `query_data`'s `trucks` dataset (D-AIN14). The header promises: the Vehicles page's columns as that page
 * shows them, the fuel pair through the roster's one `toFuel`, gallons only where a tank is entered (never a
 * guess), no position, and both reads org-scoped.
 */
const ORG = "org-1";
const NOW = new Date("2026-12-07T20:00:00Z");

// PostgREST sends `numeric` as strings ("89.0", "240.00"); the fixture does too.
const vehicles = [
  {
    id: "v639", unit_number: "639", status: "active", assigned_driver_id: "d1", co_driver_id: null,
    samsara_fuel_percent: "89.0", samsara_fuel_at: "2026-12-07T19:45:00Z", mcleod_fleet_code: "VINNIEV", winding_down: false,
    dot_annual_inspection_expires_at: "2027-03-01", current_odometer: "412000",
    make: "Freightliner", model: "Cascadia", year: 2024, vin: "1FUJHHDR0RLVA0000", plate: "P639", fuel_type: "diesel",
    tank_capacity_gal: "240.00", has_apu: true, has_optimized_idle: null, registration_expires_at: "2027-06-30",
    ownership_type: "company", next_pm_due_at: "2026-12-20", next_pm_due_odometer: "425000", next_pm_verdict: "ok",
  },
  {
    id: "v848", unit_number: "848", status: "active", assigned_driver_id: null, co_driver_id: null,
    samsara_fuel_percent: "54.0", samsara_fuel_at: "2026-12-07T19:47:00Z", mcleod_fleet_code: null, winding_down: false,
    dot_annual_inspection_expires_at: null, current_odometer: "0",
    make: "International", model: "LT", year: 2023, vin: null, plate: null, fuel_type: "diesel",
    tank_capacity_gal: "0.00", has_apu: false, has_optimized_idle: false, registration_expires_at: null,
    ownership_type: null, next_pm_due_at: null, next_pm_due_odometer: null, next_pm_verdict: "unknown",
  },
  {
    id: "v900", unit_number: "900", status: "retired", assigned_driver_id: null, co_driver_id: null,
    samsara_fuel_percent: null, samsara_fuel_at: null, mcleod_fleet_code: null, winding_down: false,
    dot_annual_inspection_expires_at: null, current_odometer: null,
    make: "Volvo", model: null, year: null, vin: null, plate: null, fuel_type: "diesel",
    tank_capacity_gal: "150", has_apu: null, has_optimized_idle: null, registration_expires_at: null,
    ownership_type: null, next_pm_due_at: null, next_pm_due_odometer: null, next_pm_verdict: null,
  },
];

const recorder = () =>
  createSupabaseRecorder({
    tables: { vehicles, drivers: [{ id: "d1", first_name: "Ana", last_name: "Diaz" }] },
  });

describe("readTrucksDataset", () => {
  it("answers 'fuel level on 639' with the Vehicles page's level, when it was read, and the gallons it comes to", async () => {
    const rec = recorder();
    const rows = await readTrucksDataset(rec.client as never, ORG, NOW);
    expect(rows.find((r) => r.truck === "639")).toEqual(
      expect.objectContaining({
        make: "Freightliner", driver: "Ana Diaz", fuel_percent: 89, fuel_minutes_old: 15, tank_gallons: 240, fuel_gallons_est: 214,
        odometer: 412000, apu: "yes", optimized_idle: "unknown", in_service: "yes", next_pm: "ok", annual_inspection_expires: "2027-03-01",
      }),
    );
    expectOrgScoped(rec, ORG);
  });

  it("gives no gallons where no tank is entered (848 in production carries tank 0) — never a guess", async () => {
    const rows = await readTrucksDataset(recorder().client as never, ORG, NOW);
    const t848 = rows.find((r) => r.truck === "848")!;
    expect(t848.fuel_percent).toBe(54);
    expect(t848.tank_gallons).toBeNull();
    expect(t848.fuel_gallons_est).toBeNull();
    // Odometer 0 is the column's default, not a reading.
    expect(t848.odometer).toBeNull();
  });

  it("keeps a retired truck, marked out of service, and a never-reported tank empty", async () => {
    const rows = await readTrucksDataset(recorder().client as never, ORG, NOW);
    expect(rows.find((r) => r.truck === "900")).toEqual(expect.objectContaining({ in_service: "no", fuel_percent: null, fuel_minutes_old: null }));
  });

  it("answers 'how many Internationals do we run in service' by grouping on make", async () => {
    const rows = await readTrucksDataset(recorder().client as never, ORG, NOW);
    const out = runDataQuery(TRUCKS_DATASET, rows, {
      where: [{ field: "in_service", op: "eq", value: "yes" }],
      group_by: ["make"],
      measures: [{ as: "trucks", fn: "count" }],
    } as never);
    expect(out.ok && out.result.rows).toEqual(expect.arrayContaining([{ make: "International", trucks: 1 }, { make: "Freightliner", trucks: 1 }]));
  });

  it("carries no position (the live map's, behind dispatch) and no never-exposed field", () => {
    for (const f of Object.keys(TRUCKS_DATASET.fields)) expect(NEVER_EXPOSED_FIELDS).not.toContain(f);
    for (const f of ["location", "latitude", "longitude", "speed_mph", "state"]) expect(TRUCKS_DATASET.fields).not.toHaveProperty(f);
  });
});
