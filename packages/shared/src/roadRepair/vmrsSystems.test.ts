import { describe, expect, it } from "vitest";
import { DVIR_DEFECT_LABEL_CHIPS, LAMP_MODULE_CHIPS } from "./chipSignals.js";
import { chipsOfVmrsSystem } from "./chips.js";
import { DVIR_DEFECT_LABEL_SYSTEMS, LAMP_MODULE_SYSTEMS, repeatLink, signalVmrsSystems } from "./vmrsSystems.js";

// D-RW81: the one signal → VMRS system table, and the repeat rule it feeds.
describe("the signal → VMRS system table (D-RW81)", () => {
  it("has exactly the DVIR chip table's labels, and each label's chip there is a chip of its system here", () => {
    expect(Object.keys(DVIR_DEFECT_LABEL_SYSTEMS).sort()).toEqual(Object.keys(DVIR_DEFECT_LABEL_CHIPS).sort());
    for (const [label, chip] of Object.entries(DVIR_DEFECT_LABEL_CHIPS)) {
      if (chip === "none" || chip === "ask") continue;
      expect([label, chipsOfVmrsSystem(DVIR_DEFECT_LABEL_SYSTEMS[label as keyof typeof DVIR_DEFECT_LABEL_SYSTEMS], "truck")]).toEqual([label, expect.arrayContaining([chip])]);
    }
  });

  it("maps a lamp controller only where the chip table agrees (engine, brakes, tire)", () => {
    for (const [module, system] of Object.entries(LAMP_MODULE_SYSTEMS)) {
      const chip = LAMP_MODULE_CHIPS[Number(module)];
      expect(chipsOfVmrsSystem(system, "truck")).toContain(chip);
    }
  });

  it("reads each signal's systems; an unmapped one names none", () => {
    expect(signalVmrsSystems({ kind: "tire" })).toEqual(["017"]);
    expect(signalVmrsSystems({ kind: "dvir", typeLabel: " Brakes " })).toEqual(["013"]);
    expect(signalVmrsSystems({ kind: "dvir", typeLabel: "Other" })).toEqual([]);
    expect(signalVmrsSystems({ kind: "dvir", typeLabel: "a label nobody has seen" })).toEqual([]);
    expect(signalVmrsSystems({ kind: "lamp", codes: [{ module: 0 }, { module: 1 }, { module: 51 }, { module: 3 }, { module: null }] })).toEqual(["017", "045"]);
  });
});

describe("repeatLink (D-RW81)", () => {
  it("links on a shared system; on the unit alone when either side names none; not at all on two different problems", () => {
    expect(repeatLink(["013"], ["013", "045"])).toEqual({ link: true, system: "013" });
    expect(repeatLink([], ["013"])).toEqual({ link: true, system: null });
    expect(repeatLink(["013"], [])).toEqual({ link: true, system: null });
    expect(repeatLink(["017"], ["013"])).toEqual({ link: false });
  });
});
