import { describe, expect, it } from "vitest";
import { DVIR_DEFECT_LABEL_CHIPS, LAMP_MODULE_CHIPS, suggestChips } from "./chipSignals.js";
import { REPAIR_CHIPS } from "./chips.js";

const lamp = (...modules: (number | null)[]) => suggestChips({ kind: "lamp", codes: modules.map((module) => ({ module })) });

describe("suggestChips — lamp codes (REPAIR-SEARCH-PLAN §6.2)", () => {
  it("maps each road-repair controller to its chip", () => {
    expect(lamp(0).chips).toEqual(["engine"]);
    expect(lamp(1).chips).toEqual(["engine"]);
    expect(lamp(3).chips).toEqual(["engine"]);
    expect(lamp(61).chips).toEqual(["engine"]);
    expect(lamp(11).chips).toEqual(["brakes"]);
    expect(lamp(48).chips).toEqual(["brakes"]);
    expect(lamp(51).chips).toEqual(["tire"]);
    expect(lamp(33).chips).toEqual(["electrical"]);
    expect(lamp(236).chips).toEqual(["electrical"]);
  });

  it("suggests nothing for cameras, radar, telematics, cluster and cruise, and does not call them gaps", () => {
    for (const m of [232, 42, 74, 76, 37, 23, 17]) expect(lamp(m)).toEqual({ chips: [], unmappedModules: [], unmappedLabel: null });
  });

  it("suggests nothing for a seen module marked ask, and does not call it a gap", () => {
    for (const m of [58, 127, 133, 209]) expect(lamp(m)).toEqual({ chips: [], unmappedModules: [], unmappedLabel: null });
  });

  it("reports a module in no table, and codes with no address, as gaps once each", () => {
    expect(lamp(99, 99, null, 0)).toEqual({ chips: ["engine"], unmappedModules: [99, null], unmappedLabel: null });
  });

  it("orders several chips by how many codes point at each, ties in chip order", () => {
    expect(lamp(11, 0, 61, 232).chips).toEqual(["engine", "brakes"]);
    expect(lamp(33, 11).chips).toEqual(["brakes", "electrical"]);
    expect(lamp(33, 33, 11).chips).toEqual(["electrical", "brakes"]);
  });

  it("suggests nothing for a lamp with no codes", () => {
    expect(lamp().chips).toEqual([]);
  });

  it("does not read an inherited property as a table row", () => {
    expect(suggestChips({ kind: "samsara_defect", typeLabel: "constructor" })).toEqual({ chips: [], unmappedModules: [], unmappedLabel: "constructor" });
  });
});

describe("suggestChips — DVIR defects", () => {
  it("maps a Samsara defect label by the VMRS system FleetPal gave the same defect, case- and space-blind", () => {
    expect(suggestChips({ kind: "samsara_defect", typeLabel: "Lights" }).chips).toEqual(["electrical"]);
    expect(suggestChips({ kind: "samsara_defect", typeLabel: " TIRES " }).chips).toEqual(["tire"]);
    expect(suggestChips({ kind: "samsara_defect", typeLabel: "Battery" }).chips).toEqual(["no_start"]);
    expect(suggestChips({ kind: "samsara_defect", typeLabel: "Windshield Clean" }).chips).toEqual(["body"]);
  });

  it("suggests nothing for a label marked ask, and does not call it a gap", () => {
    for (const l of ["Other", "Fluid Levels", "Steering", "Air Conditioner", "Wheels"])
      expect(suggestChips({ kind: "samsara_defect", typeLabel: l })).toEqual({ chips: [], unmappedModules: [], unmappedLabel: null });
  });

  it("reports an unseen label as a gap, and a missing label as nothing", () => {
    expect(suggestChips({ kind: "samsara_defect", typeLabel: "Fifth Wheel" }).unmappedLabel).toBe("fifth wheel");
    expect(suggestChips({ kind: "samsara_defect", typeLabel: null })).toEqual({ chips: [], unmappedModules: [], unmappedLabel: null });
  });

  it("maps a FleetPal defect through the same VMRS table the history is counted by", () => {
    expect(suggestChips({ kind: "fleetpal_defect", vmrsSystem: "017", unitKind: "trailer" }).chips).toEqual(["tire"]);
    expect(suggestChips({ kind: "fleetpal_defect", vmrsSystem: "032", unitKind: "truck" }).chips).toEqual(["no_start", "electrical"]);
    expect(suggestChips({ kind: "fleetpal_defect", vmrsSystem: "001", unitKind: "truck" }).chips).toEqual([]);
    expect(suggestChips({ kind: "fleetpal_defect", vmrsSystem: "001", unitKind: "trailer" }).chips).toEqual(["reefer"]);
    expect(suggestChips({ kind: "fleetpal_defect", vmrsSystem: "999", unitKind: "truck" }).chips).toEqual([]);
  });
});

describe("suggestChips — ATIS and the tables themselves", () => {
  it("an ATIS lamp suggests tire", () => {
    expect(suggestChips({ kind: "atis" }).chips).toEqual(["tire"]);
  });

  it("every table answer is a real chip, none or ask, and no table suggests tow or other", () => {
    for (const a of [...Object.values(LAMP_MODULE_CHIPS), ...Object.values(DVIR_DEFECT_LABEL_CHIPS)]) {
      expect(a === "none" || a === "ask" || (REPAIR_CHIPS as readonly string[]).includes(a)).toBe(true);
      expect(["tow", "other"]).not.toContain(a);
    }
  });

  it("every DVIR label key is already lower-case and trimmed, so a lookup can find it", () => {
    for (const k of Object.keys(DVIR_DEFECT_LABEL_CHIPS)) expect(k).toBe(k.trim().toLowerCase());
  });
});
