import { describe, expect, it } from "vitest";
import { driverMessageCategory } from "../../driverMessagingContract.js";
import type { DeskWarning } from "../../followUpRules.js";
import { KPA_PER_PSI } from "../../samsara/tirePressure.js";
import { isRecheckHold, playbookHoldLabel } from "../playbookContract.js";
import { TIRES_FINAL_HOLDS, TIRES_HOLDS, tiresMessage, tiresPlaybook, tiresTemplateKey, untoldBand, type TiresFacts, type TiresHold } from "./tires.js";
import { atisBand, TRAILER_TIRES_HOLDS, trailerTiresMessage, trailerTiresPlaybook, trailerTiresTemplateKey, type TrailerTiresFacts, type TrailerTiresHold } from "./trailerTires.js";

// ORC-P3 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC20: "a gate test per hold reason"). A truck's left steer tire at 90 psi
// against a 118 psi baseline, confirmed by three low readings over ten minutes, a driver on the truck, nothing told.
const kpa = (psi: number) => psi * KPA_PER_PSI;
const NOW = "2026-12-03T18:00:00Z";
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();

function truck(over: Partial<TiresFacts> = {}): TiresFacts {
  return {
    open: true,
    reading: { kpa: kpa(90), at: ago(1) },
    baselineKpa: kpa(118),
    episode: { band: "check_next_stop", startedAt: ago(11), lastLowAt: ago(1), lowCount: 3, minKpa: kpa(90), baselineKpa: kpa(118) },
    deadSensor: false,
    driverId: "00000000-0000-4000-8000-00000000d001",
    carrier: "Silvicom",
    unitNumber: "765",
    positionName: "left front steer tire",
    toldBands: [],
    ...over,
  };
}

const TRUCK_HOLDS: Record<TiresHold, () => TiresFacts> = {
  dead_sensor: () => truck({ deadSensor: true, reading: { kpa: 0, at: ago(1) } }),
  dropout: () => truck({ reading: { kpa: 0, at: ago(1) } }),
  back_in_band: () => truck({ reading: { kpa: kpa(116), at: ago(1) } }),
  single_low: () => truck({ episode: { ...truck().episode!, lowCount: 1 } }),
  under_10_min: () => truck({ episode: { ...truck().episode!, startedAt: ago(6) } }),
  no_driver: () => truck({ driverId: null }),
  already_told: () => truck({ toldBands: ["check_next_stop"] }),
};

describe("tires playbook (ORC-P3) — trucks", () => {
  it("acts on a confirmed low tire with a driver on the truck", () => {
    expect(tiresPlaybook.gate(truck())).toEqual({ act: true });
  });

  it.each(TIRES_HOLDS)("holds with %s", (h) => {
    expect(tiresPlaybook.gate(TRUCK_HOLDS[h]())).toEqual({ hold: h });
  });

  it("declares every hold the gate returns, each with words, and only a dead sensor ends the run", () => {
    expect([...TIRES_HOLDS].sort()).toEqual(Object.keys(TRUCK_HOLDS).sort());
    for (const h of TIRES_HOLDS) {
      expect(playbookHoldLabel(tiresPlaybook, h)).toBeTruthy();
      expect(isRecheckHold(tiresPlaybook, h)).toBe(!TIRES_FINAL_HOLDS.includes(h));
    }
  });

  it("a band WORSE than any told is told; the same or a milder one is not", () => {
    expect(untoldBand("stop_safe_place", ["check_next_stop"])).toBe("stop_safe_place");
    expect(untoldBand("check_next_stop", ["stop_safe_place"])).toBeNull();
    expect(tiresPlaybook.gate(truck({ toldBands: ["check_next_stop"], episode: { ...truck().episode!, band: "do_not_move_call" } }))).toEqual({ act: true });
  });

  it("the message names the tire in plain words, the pressure against its usual, and the fixed action — never a roadside call", () => {
    const f = truck();
    const text = tiresMessage(f, f.episode!);
    expect(text).toBe("Silvicom: truck 765, the left front steer tire is low — 90 psi, it usually runs about 118 psi. Please check and inflate it at your next stop. Reply STOP to end.");
    expect(tiresMessage(f, { ...f.episode!, band: "do_not_move_call" })).toContain("do not move the truck — call the office");
    expect(tiresMessage(f, { ...f.episode!, band: "stop_safe_place" })).toContain("stop at the nearest safe place and check it");
  });

  it("its messages are the maintenance category's (D-ORC37), so the opt-out and the desk read the same word", () => {
    expect(tiresTemplateKey("stop_safe_place")).toBe("maintenance.tires.stop_safe_place");
    expect(driverMessageCategory(tiresTemplateKey("check_next_stop"))).toBe("maintenance");
    expect(tiresPlaybook.caseCategory).toBe("maintenance");
  });

  it("severity follows the band; the worst band is critical (D-ORC12)", () => {
    expect(tiresPlaybook.severityOf({ band: "check_next_stop" })).toBe("normal");
    expect(tiresPlaybook.severityOf({ band: "stop_safe_place" })).toBe("high");
    expect(tiresPlaybook.severityOf({ band: "do_not_move_call" })).toBe("critical");
  });

  it("its one fact is the reading, dated by the TPMS feed so a stalled poll holds every run (D-ORC6, D-ORC36)", () => {
    expect(tiresPlaybook.facts).toEqual([{ key: "reading", maxAgeMs: 30 * 60_000, source: "samsara_tires" }]);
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

const TRAILER_HOLDS: Record<TrailerTiresHold, () => TrailerTiresFacts> = {
  atis_short: () => trailer({ minutesOn: 9 }),
  no_truck: () => trailer({ truckUnit: null, driverId: null }),
  no_driver: () => trailer({ driverId: null }),
  already_told: () => trailer({ toldBands: ["check_next_stop"] }),
};

describe("trailer_tires playbook (ORC-P3) — the ATIS lamp, read from the warning desk", () => {
  it("acts on a lamp on ten minutes or more, with a truck and a driver", () => {
    expect(trailerTiresPlaybook.gate(trailer())).toEqual({ act: true });
    expect(trailerTiresPlaybook.gate(trailer({ minutesOn: 10 }))).toEqual({ act: true });
  });

  it.each(TRAILER_TIRES_HOLDS)("holds with %s", (h) => {
    expect(trailerTiresPlaybook.gate(TRAILER_HOLDS[h]())).toEqual({ hold: h });
  });

  it("every hold is 'not yet', with words", () => {
    expect([...TRAILER_TIRES_HOLDS].sort()).toEqual(Object.keys(TRAILER_HOLDS).sort());
    for (const h of TRAILER_TIRES_HOLDS) {
      expect(isRecheckHold(trailerTiresPlaybook, h)).toBe(true);
      expect(playbookHoldLabel(trailerTiresPlaybook, h)).toBeTruthy();
    }
  });

  it("the band is the desk's own: on four hours or more is the desk's high, stop_safe_place; never do_not_move_call", () => {
    const now = Date.parse(NOW);
    expect(atisBand(lamp(30), now)).toBe("check_next_stop");
    expect(atisBand(lamp(239), now)).toBe("check_next_stop");
    expect(atisBand(lamp(240), now)).toBe("stop_safe_place");
  });

  it("the message names the trailer and the fixed action; it is the maintenance category's", () => {
    expect(trailerTiresMessage(trailer())).toBe("Silvicom: the tire-pressure lamp on trailer T-512 has been on 25 min — a trailer tire is losing air. Please check and inflate it at your next stop. Reply STOP to end.");
    expect(trailerTiresTemplateKey("check_next_stop")).toBe("maintenance.trailer_tires.check_next_stop");
    expect(trailerTiresPlaybook.caseCategory).toBe("maintenance");
  });

  it("its fact is the lamp, dated by the desk's ATIS read, so a stalled desk holds trailer runs and never truck runs", () => {
    expect(trailerTiresPlaybook.facts.map((f) => f.source)).toEqual(["samsara_atis"]);
    expect(tiresPlaybook.facts.map((f) => f.source)).not.toContain("samsara_atis");
  });
});
