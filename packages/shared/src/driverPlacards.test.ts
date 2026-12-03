import { describe, expect, it } from "vitest";
import { driverPlacardView, placardLabel } from "./driverPlacards.js";

const verdict = {
  placards: {
    required: [{ placard: "FLAMMABLE", positions: "each_side_and_each_end", because: [] }, { placard: "EXPLOSIVES_1_4", positions: "each_side_and_each_end", because: [] }],
    idDisplays: [{ idNumber: "1203", format: "on_placard" }, { idNumber: "1993", format: "orange_panel" }],
    marks: [{ mark: "MARINE_POLLUTANT", positions: "", because: [] }],
  },
};

describe("driverPlacardView — what the driver is told (W6d, D-LW7)", () => {
  it("shows placards only once a person approved the record", () => {
    expect(driverPlacardView("cleared", verdict)).toEqual({
      kind: "approved",
      placards: [{ label: "FLAMMABLE" }, { label: "EXPLOSIVES 1.4" }],
      idNumbers: [{ idNumber: "1203", where: "across the placard" }, { idNumber: "1993", where: "on an orange panel" }],
      marks: ["Marine pollutant"],
    });
  });

  it("never shows an unchecked proposal's placards — waiting, analyzing and sent back say so instead", () => {
    expect(driverPlacardView("needs_review", verdict)).toEqual({ kind: "waiting_approval" });
    expect(driverPlacardView("submitted", verdict)).toEqual({ kind: "analyzing" });
    expect(driverPlacardView("rejected", verdict)).toEqual({ kind: "sent_back" });
    expect(driverPlacardView("superseded", verdict)).toEqual({ kind: "closed" });
  });

  it("reads a verdict with no placards as none required, and a broken verdict without throwing", () => {
    expect(driverPlacardView("cleared", { placards: { required: [] } })).toEqual({ kind: "approved", placards: [], idNumbers: [], marks: [] });
    expect(driverPlacardView("cleared", null)).toEqual({ kind: "approved", placards: [], idNumbers: [], marks: [] });
  });

  it("prints placard names as the placard does", () => {
    expect(placardLabel("POISON_INHALATION_HAZARD")).toBe("POISON INHALATION HAZARD");
    expect(placardLabel("CLASS_9")).toBe("CLASS 9");
    expect(placardLabel("EXPLOSIVES_1_1")).toBe("EXPLOSIVES 1.1");
  });
});
