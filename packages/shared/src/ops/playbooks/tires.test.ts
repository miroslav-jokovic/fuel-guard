import { describe, expect, it } from "vitest";
import { driverMessageCategory } from "../../driverMessagingContract.js";
import type { DeskWarning } from "../../followUpRules.js";
import { KPA_PER_PSI } from "../../samsara/tirePressure.js";
import { isRecheckHold, playbookHoldLabel } from "../playbookContract.js";
import { signalBand, TIRE_TEXT_LOSS, TIRES_HOLDS, tiresMessage, tiresPlaybook, tiresTemplateKey, untoldBand, type TireSignalFact, type TiresFacts, type TiresHold } from "./tires.js";
import { atisBand, TRAILER_TIRES_HOLDS, trailerTiresMessage, trailerTiresPlaybook, trailerTiresTemplateKey, type TrailerTiresFacts } from "./trailerTires.js";

// ORC-T1 v2 T1-8 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC20: "a gate test per hold reason"). A truck's left steer tire 25 %
// lower than the truck's other tires, measured against seven of them, a driver on the truck, nothing told.
const kpa = (psi: number) => psi * KPA_PER_PSI;
const NOW = "2026-12-03T18:00:00Z";
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();

const loss = (over: Partial<TireSignalFact> = {}): TireSignalFact => ({
  kind: "air_loss", positions: ["axle1tirefromleft1"], startedAt: ago(40), lastAt: ago(1), lossNow: 0.25, peak: 0.25, commonModeChecked: true,
  gaugeNowKpa: kpa(90), gaugeUsualKpa: kpa(118), ...over,
});
const flat = (over: Partial<TireSignalFact> = {}): TireSignalFact => loss({ kind: "flat", lossNow: null, peak: 4, ...over });

function truck(over: Partial<TiresFacts> = {}): TiresFacts {
  return {
    open: true,
    reading: { kpa: kpa(90), at: ago(1) },
    signal: loss(),
    encoding: "gauge",
    encodingSource: "observed_flat",
    tireJobAt: null,
    driverId: "00000000-0000-4000-8000-00000000d001",
    carrier: "Silvicom",
    unitNumber: "765",
    positionName: "left front steer tire",
    toldBands: [],
    ...over,
  };
}

const TRUCK_HOLDS: Record<TiresHold, () => TiresFacts> = {
  tire_job: () => truck({ signal: flat(), tireJobAt: ago(300) }),
  not_compared: () => truck({ signal: loss({ commonModeChecked: false }) }),
  shop_only: () => truck({ signal: loss({ lossNow: 0.15, peak: 0.15 }) }),
  no_driver: () => truck({ driverId: null }),
  already_told: () => truck({ toldBands: ["stop_safe_place"] }),
};

describe("tires playbook v2 (ORC-T1 v2, T1-8) — trucks, the tire data contract's signals", () => {
  it("acts on a loss past the text line against the truck's other tires, and on a flat, with a driver on the truck", () => {
    expect(tiresPlaybook.gate(truck())).toEqual({ act: true });
    expect(tiresPlaybook.gate(truck({ signal: flat() }))).toEqual({ act: true });
    expect(tiresPlaybook.version).toBe(2);
    expect(tiresPlaybook.evidenceCarriesFrom).toBeUndefined();
  });

  it.each(TIRES_HOLDS)("holds with %s", (h) => {
    expect(tiresPlaybook.gate(TRUCK_HOLDS[h]())).toEqual({ hold: h });
  });

  it("declares every hold the gate returns, each with words, and every hold is rechecked", () => {
    expect([...TIRES_HOLDS].sort()).toEqual(Object.keys(TRUCK_HOLDS).sort());
    for (const h of TIRES_HOLDS) {
      expect(playbookHoldLabel(tiresPlaybook, h)).toBeTruthy();
      expect(isRecheckHold(tiresPlaybook, h)).toBe(true);
    }
  });

  it("the text line is the replay's 20 %, on the loss NOW: a loss that was worse and came back under it is the shop's", () => {
    expect(TIRE_TEXT_LOSS).toBe(0.2);
    expect(signalBand({ kind: "air_loss", lossNow: 0.2 })).toBe("stop_safe_place");
    expect(signalBand({ kind: "air_loss", lossNow: 0.19 })).toBeNull();
    expect(tiresPlaybook.gate(truck({ signal: loss({ lossNow: 0.12, peak: 0.4 }) }))).toEqual({ hold: "shop_only" });
  });

  it("a shop tire job on the truck holds a flat (842's old sensor) and an air loss (800's tire being mounted) alike", () => {
    expect(tiresPlaybook.gate(truck({ tireJobAt: ago(300) }))).toEqual({ hold: "tire_job" });
    expect(tiresPlaybook.gate(truck({ signal: flat(), tireJobAt: ago(300) }))).toEqual({ hold: "tire_job" });
  });

  it("a flat after a loss already told is worse, so it is told; the same loss again is not", () => {
    expect(untoldBand("do_not_move_call", ["stop_safe_place"])).toBe("do_not_move_call");
    expect(untoldBand("stop_safe_place", ["do_not_move_call"])).toBeNull();
    expect(tiresPlaybook.gate(truck({ signal: flat(), toldBands: ["stop_safe_place"] }))).toEqual({ act: true });
  });

  it("the message says flat, or how much lower than the other tires in percent, with psi where the data proved the sensor type, and never to add air", () => {
    const f = truck();
    expect(tiresMessage(f, f.signal!, "stop_safe_place")).toBe(
      "Silvicom: truck 765, the left front steer tire is about 25% lower than the truck's other tires — 90 psi, it usually runs about 118 psi. Please stop at the nearest safe place, do not add air to this tire, and call the office. Reply STOP to end.",
    );
    expect(tiresMessage(truck({ encodingSource: "same_model" }), f.signal!, "stop_safe_place")).toContain("— 90 psi, it usually runs about 118 psi.");
    expect(tiresMessage(truck({ encoding: "unknown", encodingSource: "none" }), f.signal!, "stop_safe_place")).toBe(
      "Silvicom: truck 765, the left front steer tire is about 25% lower than the truck's other tires. Please stop at the nearest safe place, do not add air to this tire, and call the office. Reply STOP to end.",
    );
    expect(tiresMessage(f, flat(), "do_not_move_call")).toBe(
      "Silvicom: truck 765, the left front steer tire reads flat. Please do not move the truck, do not add air to this tire, and call the office. Reply STOP to end.",
    );
  });

  it("its messages are the maintenance category's (D-ORC37), so the opt-out and the desk read the same word", () => {
    expect(tiresTemplateKey("stop_safe_place")).toBe("maintenance.tires.stop_safe_place");
    expect(driverMessageCategory(tiresTemplateKey("do_not_move_call"))).toBe("maintenance");
    expect(tiresPlaybook.caseCategory).toBe("maintenance");
  });

  it("severity follows the band; a flat is critical (D-ORC12)", () => {
    expect(tiresPlaybook.severityOf({ band: "stop_safe_place" })).toBe("high");
    expect(tiresPlaybook.severityOf({ band: "do_not_move_call" })).toBe("critical");
  });

  it("its one fact is the reading, dated by the TPMS feed so a stalled poll holds every run (D-ORC6, D-ORC36)", () => {
    expect(tiresPlaybook.facts).toEqual([{ key: "reading", maxAgeMs: 30 * 60_000, source: "samsara_tires" }]);
    expect(tiresPlaybook.signals).toEqual(["tire_signal_episodes"]);
  });

  it("both reach the driver by notify_driver, app and text together, with the STOP line every text carries (ORC-T1)", () => {
    expect(tiresPlaybook.actions).toEqual(["messaging.notify_driver"]);
    expect(trailerTiresPlaybook.actions).toEqual(["messaging.notify_driver"]);
  });
});

const lamp = (minutesOn: number): DeskWarning => ({
  kind: "atis",
  subjectKind: "trailer",
  vehicleSamsaraId: null,
  trailerSamsaraId: "t1",
  driverSamsaraId: null,
  unitName: "T-512",
  driverName: null,
  label: "Trailer tire losing air (ATIS lamp on)",
  happenedAt: ago(minutesOn),
  endedAt: null,
  stillActive: true,
});

function trailer(over: Partial<TrailerTiresFacts> = {}): TrailerTiresFacts {
  return {
    open: true,
    lamp: { startedAt: ago(25), checkedAt: ago(2) },
    minutesOn: 25,
    band: "check_next_stop",
    trailerUnit: "T-512",
    truckFrom: "hauler",
    truckUnit: "765",
    driverId: "00000000-0000-4000-8000-00000000d001",
    carrier: "Silvicom",
    toldBands: [],
    ...over,
  };
}

describe("trailer_tires playbook v2 — the ATIS lamp is the shop's meter, never a driver text", () => {
  it("holds every lamp as shop_meter, even one on long enough with a truck and a driver (version 1 texted it)", () => {
    expect(trailerTiresPlaybook.version).toBe(2);
    expect(trailerTiresPlaybook.evidenceCarriesFrom).toBeUndefined();
    expect(trailerTiresPlaybook.gate(trailer())).toEqual({ hold: "shop_meter" });
    expect(trailerTiresPlaybook.gate(trailer({ minutesOn: 300, band: "stop_safe_place" }))).toEqual({ hold: "shop_meter" });
  });

  it("shop_meter is final, not rechecked; version 1's holds keep their words for the steps they recorded", () => {
    expect(isRecheckHold(trailerTiresPlaybook, "shop_meter")).toBe(false);
    for (const h of TRAILER_TIRES_HOLDS) expect(playbookHoldLabel(trailerTiresPlaybook, h)).toBeTruthy();
  });

  it("the band is the desk's own: on four hours or more is the desk's high, stop_safe_place; never do_not_move_call", () => {
    const now = Date.parse(NOW);
    expect(atisBand(lamp(30), now)).toBe("check_next_stop");
    expect(atisBand(lamp(239), now)).toBe("check_next_stop");
    expect(atisBand(lamp(240), now)).toBe("stop_safe_place");
  });

  it("the message names the trailer and the fixed action; it is the maintenance category's", () => {
    expect(trailerTiresMessage(trailer())).toContain("trailer T-512 has been on 25 min");
    expect(trailerTiresTemplateKey("check_next_stop")).toBe("maintenance.trailer_tires.check_next_stop");
    expect(trailerTiresPlaybook.caseCategory).toBe("maintenance");
  });

  it("its fact is the lamp, dated by the desk's ATIS read, so a stalled desk holds trailer runs and never truck runs", () => {
    expect(trailerTiresPlaybook.facts.map((f) => f.source)).toEqual(["samsara_atis"]);
    expect(tiresPlaybook.facts.map((f) => f.source)).not.toContain("samsara_atis");
  });
});
