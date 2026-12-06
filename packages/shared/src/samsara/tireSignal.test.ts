import { describe, expect, it } from "vitest";
import { KPA_PER_PSI, TIRE_DEAD_SENSOR_READINGS } from "./tirePressure.js";
import {
  classifyTireReading,
  EMPTY_SENSOR_STATE,
  foldTireSensor,
  ownSlope,
  TIRE_DAY_MIN_READINGS,
  TIRE_READY_DAYS,
  tireSignals,
  toGaugeKpa,
  TIRE_GAUGE_REFERENCE_KPA,
  type TireSensorState,
  type TireTruckContext,
} from "./tireSignal.js";

// Synthetic shapes of the 2026-12-06 measurements (no fleet data): a reading every 5 minutes, the wheel's temperature
// swinging 0..40 °C over a day, pressure following it by a per-tire slope (F6).
const T0 = Date.parse("2026-11-01T00:00:00Z");
const STEP = 5 * 60_000;
const at = (i: number) => new Date(T0 + i * STEP).toISOString();
const tempAt = (i: number) => 20 + 20 * Math.sin((2 * Math.PI * (i * STEP)) / 86_400_000);
const truck: TireTruckContext = { priorSlope: 3, baroKpa: 100 };
const perDay = 86_400_000 / STEP;

/** Folds `days` of a tire whose pressure at 20 °C is `cold(i)` and whose own slope is `slope`. */
function drive(days: number, cold: (i: number) => number, slope = 2.5, from = 0, s0: TireSensorState = EMPTY_SENSOR_STATE): TireSensorState {
  let s = s0;
  for (let i = from; i < from + days * perDay; i++) {
    const T = Math.round(tempAt(i));
    // the sensor reports in 4-kPa steps (F5)
    const kpa = Math.round((cold(i) + slope * (T - 20)) / 4) * 4;
    s = foldTireSensor(s, { kpa, tempC: T, at: at(i) }, truck);
  }
  return s;
}

describe("classifyTireReading — a dropout is pressure 0 AND temperature 0 (F4)", () => {
  it("0 kPa at 0 °C, or with no temperature sent, is a dropout", () => {
    expect(classifyTireReading(0, 0)).toBe("dropout");
    expect(classifyTireReading(0, null)).toBe("dropout");
  });
  it("0 kPa with a live temperature, and every low non-zero value, is a measurement", () => {
    expect(classifyTireReading(0, 12)).toBe("measurement");
    expect(classifyTireReading(4, 18)).toBe("measurement");
    expect(classifyTireReading(104, 25)).toBe("measurement");
  });
});

describe("foldTireSensor — a flat is judged from a sensor's first reading, in either encoding", () => {
  it.each([
    ["absolute sensor parked at the atmosphere", 104],
    ["gauge sensor near zero", 4],
  ])("%s: flat and confirmed on the second reading, while the yardstick is still learning", (_, kpa) => {
    let s = foldTireSensor(EMPTY_SENSOR_STATE, { kpa, tempC: 25, at: at(0) }, truck);
    expect(tireSignals(s, "unknown", 100)).toMatchObject({ status: "flat", flatConfirmed: false, ready: false });
    s = foldTireSensor(s, { kpa, tempC: 26, at: at(1) }, truck);
    expect(tireSignals(s, "unknown", 100)).toMatchObject({ status: "flat", flatConfirmed: true, ready: false, airLoss: null });
  });

  it("a reading at or before the newest is already folded and changes nothing", () => {
    const s = foldTireSensor(EMPTY_SENSOR_STATE, { kpa: 700, tempC: 20, at: at(5) }, truck);
    expect(foldTireSensor(s, { kpa: 104, tempC: 20, at: at(5) }, truck)).toBe(s);
    expect(foldTireSensor(s, { kpa: 104, tempC: 20, at: at(4) }, truck)).toBe(s);
  });

  it("dropouts in a row become a dead sensor; one real reading ends the run", () => {
    let s = EMPTY_SENSOR_STATE;
    for (let i = 0; i < TIRE_DEAD_SENSOR_READINGS; i++) s = foldTireSensor(s, { kpa: 0, tempC: 0, at: at(i) }, truck);
    expect(tireSignals(s, "gauge", null).status).toBe("dead_sensor");
    s = foldTireSensor(s, { kpa: 700, tempC: 10, at: at(TIRE_DEAD_SENSOR_READINGS) }, truck);
    expect(tireSignals(s, "gauge", null).status).toBe("measuring");
  });
});

describe("foldTireSensor — temperature is removed with the tire's own slope (F6)", () => {
  it("learns the tire's own slope from stable frames", () => {
    const s = drive(4, () => 700, 2.5);
    expect(ownSlope(s.slope)).toBeCloseTo(2.5, 0);
  });

  it("a healthy tire's day swing is not air loss, cold morning or hot afternoon", () => {
    const s = drive(5, () => 700, 2.5);
    const sig = tireSignals(s, "gauge", null);
    expect(sig.ready).toBe(true);
    expect(Math.abs(sig.airLoss!)).toBeLessThan(0.02);
    // raw, the same tire swings ±50 kPa over the day — the 14 % the old baseline read as loss
    expect(s.ring.length).toBeGreaterThanOrEqual(TIRE_READY_DAYS);
  });

  it("is learning — air loss null, not zero — before TIRE_READY_DAYS complete days", () => {
    const s = drive(TIRE_READY_DAYS - 1, () => 700);
    expect(tireSignals(s, "gauge", null)).toMatchObject({ ready: false, airLoss: null, trendKpaPerDay: null });
  });
});

describe("tireSignals — air loss and leak against the tire's own seven days", () => {
  it("a 15 % loss reads ~15 % on a gauge sensor", () => {
    const healthy = drive(5, () => 700);
    const s = drive(0.1, () => 595, 2.5, 5 * perDay, healthy);
    expect(tireSignals(s, "gauge", null).airLoss).toBeCloseTo(0.15, 1);
  });

  it("on an absolute sensor the loss is taken in gauge with the truck's barometer, and psi numbers are given", () => {
    const healthy = drive(5, () => 800); // 700 gauge + 100 atmosphere
    const s = drive(0.1, () => 695, 2.5, 5 * perDay, healthy); // 595 gauge
    const sig = tireSignals(s, "absolute", 100);
    expect(sig.airLoss).toBeCloseTo(0.15, 1);
    expect(sig.gaugeUsualKpa! / KPA_PER_PSI).toBeCloseTo(700 / KPA_PER_PSI, -1);
  });

  it("an unknown encoding still yields air loss (reported units, the conservative side) but no gauge number", () => {
    const healthy = drive(5, () => 800);
    const s = drive(0.1, () => 695, 2.5, 5 * perDay, healthy);
    const sig = tireSignals(s, "unknown", 100);
    expect(sig.airLoss).toBeGreaterThan(0.1);
    expect(sig.airLoss).toBeLessThan(0.15);
    expect(sig.gaugeNowKpa).toBeNull();
    expect(sig.gaugeUsualKpa).toBeNull();
  });

  it("a slow leak of ~1 psi a day shows as the tire's own falling trend; a steady tire's is ~0", () => {
    const leak = drive(7, (i) => 700 - (7 * i) / perDay);
    const steady = drive(7, () => 700);
    expect(tireSignals(leak, "gauge", null).trendKpaPerDay!).toBeLessThan(-5);
    expect(Math.abs(tireSignals(steady, "gauge", null).trendKpaPerDay!)).toBeLessThan(1);
  });

  it("a day with too few readings (a parked truck) does not enter the yardstick", () => {
    let s = EMPTY_SENSOR_STATE;
    for (let d = 0; d < 4; d++) {
      for (let i = 0; i < TIRE_DAY_MIN_READINGS - 1; i++) s = foldTireSensor(s, { kpa: 700, tempC: 20, at: at(d * perDay + i) }, truck);
    }
    expect(s.ring).toHaveLength(0);
    expect(tireSignals(s, "gauge", null).ready).toBe(false);
  });
});

describe("toGaugeKpa", () => {
  it("absolute minus the truck's own barometer, unknown never", () => {
    expect(toGaugeKpa(800, "absolute", 85)).toBe(715);
    expect(toGaugeKpa(800, "absolute", null)).toBeNull();
    expect(toGaugeKpa(700, "unknown", 100)).toBeNull();
  });
  it("a gauge sensor is absolute less a fixed sea-level atmosphere, so it is re-referenced to the truck's own barometer", () => {
    // One air-tight tire, 801.325 kPa absolute, read by a gauge sensor (700) at sea level and at ~2,000 m (79 kPa):
    // its true gauge pressure rises by the 22 kPa of atmosphere the truck climbed out of.
    expect(toGaugeKpa(700, "gauge", TIRE_GAUGE_REFERENCE_KPA)).toBeCloseTo(700, 6);
    expect(toGaugeKpa(700, "gauge", 79)).toBeCloseTo(722.325, 6);
    // …and agrees with an absolute sensor on the same tire at the same place.
    expect(toGaugeKpa(700, "gauge", 79)).toBeCloseTo(toGaugeKpa(801.325, "absolute", 79)!, 6);
    // No barometer: gauge against sea level, as reported.
    expect(toGaugeKpa(700, "gauge", null)).toBe(700);
  });
});
