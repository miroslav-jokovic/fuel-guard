import { describe, it, expect } from "vitest";
import { spanBurnGallons, tankLevelScaleGal } from "./spanBurn.js";
import { computedMpg } from "./helpers.js";
import type { TxnView } from "./types.js";

function fill(
  i: number,
  odometer: number,
  gallons: number,
  level: { beforePct: number; afterPct: number } | null,
): TxnView {
  return {
    id: `f${i}`,
    vehicleId: "v1",
    driverId: null,
    fueledAt: new Date(Date.UTC(2026, 10, 25 + i)).toISOString(),
    odometer,
    gallons,
    pricePerGal: null,
    totalCost: null,
    tankLevel: level,
  };
}

describe("spanBurnGallons — D-MPG7", () => {
  // Truck 844's four production fills, 2026-11-25 → 12-07, all tank-confirmed. The 11-25 fill was
  // 50 gal into a near-empty tank, so fill-to-full charged the whole 150 gal of 12-04 to 193 miles.
  const t844 = [
    // Odometers are the engine (OBD) readings production's 193.1 / 994.2 / 948.8 mile spans came from.
    fill(0, 152.7, 50, { beforePct: 2, afterPct: 35 }),
    fill(1, 345.8, 150.17, { beforePct: 6, afterPct: 22 }),
    fill(2, 1340, 158.78, { beforePct: 22, afterPct: 100 }),
    fill(3, 2288.8, 134.67, { beforePct: 37, afterPct: 43 }),
  ];

  it("truck 844's short-fill span no longer reads 1.29 MPG once the tank scale is known", () => {
    expect(computedMpg(t844[1]!, t844[0]!, 0, 0)).toBe(1.29); // no scale → fill-to-full, unchanged
    const corrected = computedMpg(t844[1]!, t844[0]!, 0, 240)!;
    expect(corrected).toBeGreaterThan(2.5);
    expect(spanBurnGallons(t844[1]!, t844[0]!, 0, 240)!.basis).toBe("tank_level");
  });

  it("corrections telescope: summed over consecutive spans, only the two end levels move the total", () => {
    const scale = 240;
    const spans = [1, 2, 3].map((i) => spanBurnGallons(t844[i]!, t844[i - 1]!, 0, scale)!);
    expect(spans.every((s) => s.basis === "tank_level")).toBe(true);
    const total = spans.reduce((s, x) => s + x.gallons, 0);
    const bought = 150.17 + 158.78 + 134.67;
    // Level after a fill = max(post reading, before + gallons ÷ scale), capped at 100 (spanBurn.ts choice 2).
    const after = (t: TxnView) => Math.min(100, Math.max(t.tankLevel!.afterPct, t.tankLevel!.beforePct + (100 * t.gallons) / scale));
    expect(total).toBeCloseTo(bought + (scale * (after(t844[0]!) - after(t844[3]!))) / 100, 6);
  });

  it("two fills that both top off give exactly the fill-to-full figure", () => {
    const a = fill(0, 1000, 120, { beforePct: 40, afterPct: 100 });
    const b = fill(1, 1700, 100, { beforePct: 50, afterPct: 100 });
    expect(spanBurnGallons(b, a, 0, 200)).toEqual({ gallons: 100, basis: "tank_level" });
    expect(computedMpg(b, a, 0, 200)).toBe(7);
  });

  it("a span with an unconfirmed end keeps fill-to-full", () => {
    const a = fill(0, 1000, 50, null);
    const b = fill(1, 1700, 150, { beforePct: 10, afterPct: 90 });
    expect(spanBurnGallons(b, a, 0, 200)).toEqual({ gallons: 150, basis: "fill_to_full" });
    expect(spanBurnGallons(a, b, 0, 200)).toEqual({ gallons: 50, basis: "fill_to_full" });
  });

  it("a post-fill reading taken before the sender settled is overruled by before + gallons", () => {
    // Read 6% → 22% for 150 gal on a 200-gal sender: the arithmetic says 81%, and 81% is used.
    const a = fill(0, 1000, 150, { beforePct: 6, afterPct: 22 });
    const b = fill(1, 1700, 100, { beforePct: 31, afterPct: 81 });
    expect(spanBurnGallons(b, a, 0, 200)!.gallons).toBeCloseTo(100, 6);
  });

  it("intermediate gallons still count inside the span", () => {
    const a = fill(0, 1000, 100, { beforePct: 50, afterPct: 100 });
    const b = fill(1, 1700, 60, { beforePct: 70, afterPct: 100 });
    expect(spanBurnGallons(b, a, 40, 200)!.gallons).toBeCloseTo(100, 6);
  });

  it("a non-physical correction falls back to fill-to-full rather than dividing by a guess", () => {
    // Sender claims the tank ended fuller than it started by more than was bought.
    const a = fill(0, 1000, 10, { beforePct: 0, afterPct: 5 });
    const b = fill(1, 1100, 10, { beforePct: 95, afterPct: 100 });
    expect(spanBurnGallons(b, a, 0, 200)).toEqual({ gallons: 10, basis: "fill_to_full" });
  });

  it("nothing bought is nothing to divide by", () => {
    expect(spanBurnGallons(fill(1, 1700, 0, null), fill(0, 1000, 50, null), 0, 200)).toBeNull();
  });
});

describe("tankLevelScaleGal", () => {
  it("prefers the sensor-measured scale over a larger entered nameplate", () => {
    expect(tankLevelScaleGal({ sensorCapacityGal: 203, tankCapacityGal: 240 })).toBe(203);
  });
  it("uses the entered capacity when no sensor scale is learned, and 0 when neither exists", () => {
    expect(tankLevelScaleGal({ tankCapacityGal: 240 })).toBe(240);
    expect(tankLevelScaleGal({ sensorCapacityGal: 0, tankCapacityGal: 0 })).toBe(0);
  });
});
