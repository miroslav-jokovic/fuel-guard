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

// ORC-T1 v2: the tire workers' read tools are projections of the facts the playbooks gather. The same truck as
// tires.test.ts — left steer 25 % lower than the truck's other tires.
const kpa = (psi: number) => psi * KPA_PER_PSI;
const NOW = "2026-12-04T18:00:00Z";
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();

function truck(over: Partial<TiresFacts> = {}): TiresFacts {
  return {
    open: true,
    reading: { kpa: kpa(90), at: ago(1) },
    signal: { kind: "air_loss", positions: ["axle1tirefromleft1"], startedAt: ago(41), lastAt: ago(1), lossNow: 0.25, peak: 0.3, commonModeChecked: true, gaugeNowKpa: kpa(90), gaugeUsualKpa: kpa(118) },
    encoding: "gauge",
    encodingSource: "observed_flat",
    tireJobAt: null,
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

describe("tire worker read tools (ORC-T1 v2) — trucks, the tire data contract's signals", () => {
  it("tire_now reads the signal against the truck's other tires, in percent, with how long it has been open", () => {
    expect(tireNow(truck())).toEqual({
      open: true,
      unit: "765",
      tire: "left front steer tire",
      kind: "air_loss",
      swapped_pair: false,
      loss_now_pct: 25,
      loss_worst_pct: 30,
      compared_with_other_tires: true,
      psi_now: 90,
      psi_usual: 118,
      encoding_source: "observed_flat",
      band: "stop_safe_place",
      open_for_min: 40,
      shop_tire_job: false,
    });
  });

  it("psi appears wherever the data proved the sensor's encoding, with no gauge check (owner, 2026-12-06)", () => {
    expect(tireNow(truck({ encodingSource: "same_model" }))).toMatchObject({ psi_now: 90, psi_usual: 118 });
    expect(tireNow(truck({ encodingSource: "none", encoding: "unknown" }))).toMatchObject({ psi_now: null, psi_usual: null });
    expect(tireNow(truck({ encodingSource: "same_model", encoding: "unknown" }))).toMatchObject({ psi_now: null, psi_usual: null });
  });

  it("rule_answer gives the band the rule would message, and holds a band already told", () => {
    expect(tiresRuleAnswer(truck())).toEqual({ rule_says: "message", band: "stop_safe_place", hold: null, hold_label: null, bands_already_told: [] });
    expect(tiresRuleAnswer(truck({ toldBands: ["stop_safe_place"] }))).toMatchObject({ rule_says: "hold", hold: "already_told", hold_label: TIRES_HOLD_LABELS.already_told });
  });

  it("the policy is the declared constants, read: a flat is do-not-move, air loss from 20 % against the other tires is stop-and-check", () => {
    const p = tiresPolicy();
    expect(p.flat.band).toBe("do_not_move_call");
    expect(p.air_loss).toMatchObject({ band: "stop_safe_place", from_pct_below_other_tires: 20 });
    expect(p.psi_when_the_data_proved_the_sensor_type).toBe(true);
  });

  it("the legitimate closes are the gate's own excusing holds, in its own words (D-ORC69)", () => {
    expect(TIRES_LEGIT_REASONS.map((r) => r.key)).toEqual(["tire_job", "shop_only", "not_compared"]);
    for (const r of TIRES_LEGIT_REASONS) expect(r.label).toBe(TIRES_HOLD_LABELS[r.key]);
  });

  it("every tool's answer parses against its own strict schema, on a loss, a flat on a swapped pair and a closed tire", () => {
    const pairFlat = truck({ signal: { ...truck().signal!, kind: "flat", positions: ["axle3tirefromleft1", "axle3tirefromleft2"], lossNow: null, peak: 4 } });
    expect(tireNow(pairFlat)).toMatchObject({ kind: "flat", swapped_pair: true, loss_now_pct: null, loss_worst_pct: null, band: "do_not_move_call" });
    for (const f of [truck(), pairFlat, truck({ open: false, signal: null, reading: null })]) {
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

  it("rule_answer holds every lamp as the shop's meter, version 2: a lamp on long enough with a driver is still no text", () => {
    expect(trailerTiresRuleAnswer(trailer())).toMatchObject({ rule_says: "hold", band: null, hold: "shop_meter", hold_label: TRAILER_TIRES_HOLD_LABELS.shop_meter });
    expect(trailerTiresRuleAnswer(trailer({ truckUnit: null, driverId: null }))).toMatchObject({ rule_says: "hold", hold: "shop_meter" });
  });

  it("the policy texts no driver, and still reads the desk's atis rule for the lamp's minutes", () => {
    const p = trailerTiresPolicy();
    expect(p.texts_driver).toBe(false);
    expect(p.lamp_counts_after_min).toBe(10);
    expect(p.lamp_serious_after_min).toBe(240);
    expect(TRAILER_TIRES_LEGIT_REASONS.map((r) => r.key)).toEqual(["shop_meter", "atis_short"]);
  });

  it("every tool's answer parses against its own strict schema", () => {
    for (const f of [trailer(), trailer({ open: false, lamp: null, truckUnit: null, driverId: null })]) {
      for (const t of TRAILER_TIRES_READ_TOOLS) expect(() => t.output.parse(t.read(f, new Date(NOW)))).not.toThrow();
    }
    expect(lampNowSchema.safeParse({ ...lampNow(trailer(), new Date(NOW)), extra: 1 }).success).toBe(false);
  });
});
