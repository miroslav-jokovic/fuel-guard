import { describe, expect, it } from "vitest";
import { repairPlaceLabel, repairSourceLabel, repairUnitLabel } from "./repairWorkOrderWords";

describe("repair work order words (RW-W2)", () => {
  it("names the unit by its kind and number, and says when the roster no longer has it", () => {
    expect(repairUnitLabel({ unit: { kind: "truck", id: "t", number: "702" } })).toBe("Truck 702");
    expect(repairUnitLabel({ unit: { kind: "trailer", id: "t", number: null } })).toBe("Trailer (not on the roster)");
  });

  it("names the place: our shop, a store with its town, a store gone from the list, or nothing chosen", () => {
    const store = { fleetpalId: "s", name: "Interstate Tire 14", vendorName: "Interstate Tire", city: "Joliet", state: "IL" };
    expect(repairPlaceLabel({ workPlace: "own_shop", vendorPlace: null, fleetpalVendorLocationId: null })).toBe("Our shop");
    expect(repairPlaceLabel({ workPlace: "vendor", vendorPlace: store, fleetpalVendorLocationId: "s" })).toBe("Interstate Tire 14 · Joliet, IL");
    expect(repairPlaceLabel({ workPlace: "vendor", vendorPlace: null, fleetpalVendorLocationId: "s" })).toBe("A FleetPal shop no longer on the list");
    expect(repairPlaceLabel({ workPlace: null, vendorPlace: null, fleetpalVendorLocationId: null })).toBe("Not chosen yet");
  });

  it("says where the draft came from and who drafted it", () => {
    expect(repairSourceLabel({ source: "bill", draftedBy: { kind: "run", name: null } })).toBe("A repair bill · drafted automatically");
    expect(repairSourceLabel({ source: "person", draftedBy: { kind: "user", name: "Morgan Shop" } })).toBe("Entered by hand · Morgan Shop");
  });
});
