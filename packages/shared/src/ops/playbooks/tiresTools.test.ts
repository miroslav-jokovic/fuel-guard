import { describe, expect, it } from "vitest";
import { KPA_PER_PSI } from "../../samsara/tirePressure.js";
import { TIRES_HOLD_LABELS, type TiresFacts } from "./tires.js";
import { TRAILER_TIRES_HOLD_LABELS, type TrailerTiresFacts } from "./trailerTires.js";
import {
  lampNow,
  lampNowSchema,
  TIRES_LEGIT_REASONS,
  TIRES_READ_TOOLS,
  tireNow,
  tireNowSchema,
  tiresPolicy,
  tiresRuleAnswer,
  TRAILER_TIRES_LEGIT_REASONS,
  TRAILER_TIRES_READ_TOOLS,
  trailerTiresPolicy,
  trailerTiresRuleAnswer,
} from "./tiresTools.js";

// ORC-T1 slice 2: the tire workers' read tools are projections of the facts the playbooks gather. The same truck as
// tires.test.ts — left steer at 90 psi against its usual 118, low for ten minutes over three readings.
const kpa = (psi: number) => psi * KPA_PER_PSI;
const NOW = "2026-12-04T18:00:00Z";
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();

function truck(over: Partial<TiresFacts> = {}): TiresFacts {
  return {
    open: true,
    reading: { kpa: kpa(90), at: ago(1) },
    baselineKpa: kpa(118),
    episode: { band: "check_next_stop", startedAt: ago(11), lastLowAt: ago(1), lowCount: 3, minKpa: kpa(90), baselineKpa: kpa(118) },
    deadSensor: false,
    driverId: "drv-1",
    carrier: "Silvicom",
    unitNumber: "765",
    positionName: "left front steer tire",
    toldBands: [],
    ...over,
  };
}

function trailer(over: Partial<TrailerTiresFacts> = {}): TrailerTiresFacts {
  return {
    open: true,
    lamp: { startedAt: ago(25), checkedAt: ago(3) },
    minutesOn: 25,
    band: "check_next_stop",
    trailerUnit: "T-512",
    truckFrom: "hauler",
    truckUnit: "765",
    driverId: "drv-1",
    carrier: "Silvicom",
    toldBands: [],
    ...over,
  };
}

describe("tire worker read tools (ORC-T1) — trucks, factory TPMS (D-ORC89)", () => {
  it("tire_now reads the tire against its own usual pressure, in psi, with how long it has been low", () => {
    expect(tireNow(truck())).toEqual({
      open: true,
      unit: "765",
      tire: "left front steer tire",
      reading_psi: 90,
      reading_is_dropout: false,
      dead_sensor: false,
      usual_psi: 118,
      below_usual_pct: 24,
      band: "check_next_stop",
      lowest_psi: 90,
      low_readings: 3,
      low_for_min: 10,
    });
  });

  it("a dropout is reported as one, with no percentage below usual, and the rule holds — it never fires (D-ORC21.2)", () => {
    const f = truck({ reading: { kpa: 0, at: ago(1) } });
    expect(tireNow(f)).toMatchObject({ reading_psi: 0, reading_is_dropout: true, below_usual_pct: null });
    expect(tiresRuleAnswer(f)).toMatchObject({ rule_says: "hold", hold: "dropout", band: null });
  });

  it("rule_answer gives the band the rule would message, and holds a band already told", () => {
    expect(tiresRuleAnswer(truck())).toEqual({ rule_says: "message", band: "check_next_stop", hold: null, hold_label: null, bands_already_told: [] });
    expect(tiresRuleAnswer(truck({ toldBands: ["check_next_stop"] }))).toMatchObject({ rule_says: "hold", hold: "already_told", hold_label: TIRES_HOLD_LABELS.already_told });
  });

  it("the policy is the ruled constants, read: bands 20/30/40% below usual, the 80 psi floor, the 20 psi dropout (T1-Q1)", () => {
    const p = tiresPolicy();
    expect(p.bands.map((b) => [b.band, b.starts_pct_below_usual])).toEqual([["do_not_move_call", 40], ["stop_safe_place", 30], ["check_next_stop", 20]]);
    expect(p.always_worst_band_below_psi).toBe(80);
    expect(p.dropout_below_psi).toBe(20);
    expect(p.low_confirmed_after_readings).toBe(2);
    expect(p.low_confirmed_over_min).toBe(10);
  });

  it("the legitimate closes are the gate's own excusing holds, in its own words (D-ORC69)", () => {
    expect(TIRES_LEGIT_REASONS.map((r) => r.key)).toEqual(["dead_sensor", "dropout", "back_in_band"]);
    for (const r of TIRES_LEGIT_REASONS) expect(r.label).toBe(TIRES_HOLD_LABELS[r.key]);
  });

  it("every tool's answer parses against its own strict schema, on an open, a dropout and a closed tire", () => {
    for (const f of [truck(), truck({ reading: { kpa: 0, at: ago(1) } }), truck({ open: false, episode: null, reading: null, baselineKpa: null })]) {
      for (const t of TIRES_READ_TOOLS) expect(() => t.output.parse(t.read(f))).not.toThrow();
    }
    expect(tireNowSchema.safeParse({ ...tireNow(truck()), extra: 1 }).success).toBe(false);
  });
});

describe("tire worker read tools (ORC-T1) — trailers, ATIS lamp (D-ORC85)", () => {
  it("lamp_now reads the lamp, its truck and how fresh the lamp read is, by the run's clock", () => {
    expect(lampNow(trailer(), new Date(NOW))).toEqual({ open: true, trailer: "T-512", truck: "765", truck_from: "hauler", driver_known: true, lamp_on_min: 25, band: "check_next_stop", lamp_checked_min_ago: 3 });
    expect(lampNow(trailer({ lamp: null }), new Date(NOW)).lamp_checked_min_ago).toBeNull();
  });

  it("rule_answer holds a lamp with no truck, and messages one that is on long enough", () => {
    expect(trailerTiresRuleAnswer(trailer({ truckUnit: null, driverId: null }))).toMatchObject({ rule_says: "hold", hold: "no_truck", hold_label: TRAILER_TIRES_HOLD_LABELS.no_truck });
    expect(trailerTiresRuleAnswer(trailer())).toMatchObject({ rule_says: "message", band: "check_next_stop" });
  });

  it("the policy is the desk's atis rule, read: 10 minutes to count, 4 hours to be serious; a lamp never says do-not-move", () => {
    const p = trailerTiresPolicy();
    expect(p.lamp_counts_after_min).toBe(10);
    expect(p.lamp_serious_after_min).toBe(240);
    expect(p.bands.map((b) => b.band)).toEqual(["check_next_stop", "stop_safe_place"]);
    expect(TRAILER_TIRES_LEGIT_REASONS.map((r) => r.key)).toEqual(["atis_short"]);
  });

  it("every tool's answer parses against its own strict schema", () => {
    for (const f of [trailer(), trailer({ open: false, lamp: null, truckUnit: null, driverId: null })]) {
      for (const t of TRAILER_TIRES_READ_TOOLS) expect(() => t.output.parse(t.read(f, new Date(NOW)))).not.toThrow();
    }
    expect(lampNowSchema.safeParse({ ...lampNow(trailer(), new Date(NOW)), extra: 1 }).success).toBe(false);
  });
});
