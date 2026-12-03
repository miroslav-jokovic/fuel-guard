import { describe, expect, it } from "vitest";
import { idleBurnBand } from "../../idleEngine/burnRate.js";
import { IDLE_REPEAT_STOPS } from "../../idleTexts.js";
import { repeatIdlerReport, type IdlingReportPricing, type IdlingReportStop } from "./idlingReport.js";

// ORC-P2 (D-ORC21.1): the weekly repeat-idler figures, by truck and by driver, priced by the idle engine.

const WEEK = { from: "2026-11-30T06:00:00.000Z", to: "2026-12-07T06:00:00.000Z" };
const CONFIGURED: IdlingReportPricing = {
  pricing: "configured",
  rates: { cells: [], cohorts: [], fleet: { learned: false, measuredGalPerHour: null } as never },
  basis: { idleGalPerHour: 0.8, fuelPricePerGal: 4 },
};

const stop = (over: Partial<IdlingReportStop>): IdlingReportStop => ({
  vehicleId: "v765", unit: "765", driverId: "d1", driverName: "Reginald Jones", idleMinutes: 60, messaged: true,
  equipment: "no_apu", ambientMilliC: null, ...over,
});

describe("repeat-idler report (ORC-P2)", () => {
  it(`marks a driver and a truck repeat idlers at ${IDLE_REPEAT_STOPS} messaged stops — D-IT12's call-line mark`, () => {
    const r = repeatIdlerReport(
      [stop({}), stop({}), stop({}), stop({ driverId: "d2", driverName: "Tyler Edwards", vehicleId: "v662", unit: "662" }), stop({ driverId: "d2", driverName: "Tyler Edwards", vehicleId: "v662", unit: "662", messaged: false })],
      CONFIGURED,
      WEEK,
    );
    expect(r.byDriver.map((d) => [d.label, d.messagedStops, d.repeat])).toEqual([["Reginald Jones", 3, true], ["Tyler Edwards", 1, false]]);
    expect(r.byTruck.map((t) => [t.label, t.stops, t.repeat])).toEqual([["765", 3, true], ["662", 2, false]]);
  });

  it("prices every hour at the carrier's configured gal/h and $/gal (the cost basis)", () => {
    const r = repeatIdlerReport([stop({ idleMinutes: 90 }), stop({ idleMinutes: 30 })], CONFIGURED, WEEK);
    expect(r.totals).toEqual({ stops: 2, messagedStops: 2, idleHours: 2, gallons: 1.6, usd: 6.4 });
  });

  it("prices each stop at the idle engine's learned rate when the carrier chose it, by its equipment and air", () => {
    // A battery-APU truck in freezing air burns 0.35 gal/h by the fleet's own engines (a learned cell).
    const cell = { equipment: "battery_apu", band: idleBurnBand(-5_000), galPerHour: 0.35 };
    const learned: IdlingReportPricing = { ...CONFIGURED, pricing: "learned", rates: { ...CONFIGURED.rates, cells: [cell as never] } };
    const r = repeatIdlerReport([stop({ idleMinutes: 120, equipment: "battery_apu", ambientMilliC: -5_000 })], learned, WEEK);
    expect(r.byTruck[0]).toMatchObject({ idleHours: 2, gallons: 0.7, usd: 2.8 });
    // The same stop under the configured basis is 0.8 gal/h.
    expect(repeatIdlerReport([stop({ idleMinutes: 120, equipment: "battery_apu", ambientMilliC: -5_000 })], CONFIGURED, WEEK).byTruck[0]).toMatchObject({ gallons: 1.6 });
  });

  it("counts a stop with nobody known driving for its truck and the totals, and in no driver's row", () => {
    const r = repeatIdlerReport([stop({ driverId: null, driverName: null }), stop({})], CONFIGURED, WEEK);
    expect(r.unattributedStops).toBe(1);
    expect(r.byDriver).toHaveLength(1);
    expect(r.byTruck[0]!.stops).toBe(2);
  });
});
