import { emptyRepairBill, type RepairBill } from "@silvicom/shared";
import { describe, expect, it } from "vitest";
import {
  matchBill, matchStore, matchUnit, normalBillNumber, phoneE164, printedUnitNumber,
  type BillMatchSources, type MatchStore, type MatchUnit, type OpenPaperwork,
} from "./matchBill.js";

// Invented fleet: textbook VINs (49 CFR 565's worked example and the all-ones and all-twos VINs, which hold by construction), 555-01xx phones (reserved
// for fiction), streets that exist nowhere. The repository is public.
const VIN_A = "1M8GDM9AXKP042788";
const VIN_B = "11111111111111111";

const units: MatchUnit[] = [
  { fleetpalId: "u-694", number: "694", vin: VIN_A },
  { fleetpalId: "u-r532", number: "R532309", vin: null },
  { fleetpalId: "u-532", number: "532309", vin: null },
  { fleetpalId: "u-twin-1", number: "800", vin: VIN_B },
  { fleetpalId: "u-twin-2", number: "0800", vin: VIN_B },
];

const stores: MatchStore[] = [
  { fleetpalId: "s-loves-169", vendorName: "Love's", name: "Love's 169", phone: "+15555550101", street: "1 Example Way", zip: "00001" },
  { fleetpalId: "s-boss-169", vendorName: "Boss Shop", name: "Boss Shop 169", phone: "+15555550102", street: "2 Example Way", zip: "00002" },
  { fleetpalId: "s-indie", vendorName: "Main St Diesel", name: "Main St Diesel", phone: "+15555550103", street: "3 Sample Rd.", zip: "00003" },
  { fleetpalId: "s-shared-1", vendorName: "Twin", name: "Twin A", phone: "+15555550104", street: null, zip: null },
  { fleetpalId: "s-shared-2", vendorName: "Twin", name: "Twin B", phone: "+15555550104", street: null, zip: null },
];

function bill(over: Partial<RepairBill> = {}): RepairBill {
  return {
    ...emptyRepairBill(),
    invoiceNumber: "INV-100",
    vendor: { name: "Main St Diesel", storeNumber: null, street: null, city: null, state: null, zip: null, phone: "(555) 555-0103" },
    references: { purchaseOrderNumber: null, workOrderNumber: null },
    unit: { unitNumber: "694", vin: null, odometer: null },
    ...over,
  };
}

const paper = (wo: string, po: string, woNumber: string | null = null): OpenPaperwork => ({
  workOrderFleetpalId: wo, workOrderNumber: woNumber, workOrderReference: null,
  purchaseOrderFleetpalId: po, purchaseOrderNumber: null, purchaseOrderReference: null,
});

function sources(over: Partial<BillMatchSources> = {}): BillMatchSources {
  return {
    alreadySettled: false,
    units,
    stores,
    invoiceNumbersAtStore: async () => [],
    openPaperwork: async () => [],
    ourNumbers: async () => new Set(),
    ...over,
  };
}

describe("normal forms", () => {
  it("writes a printed phone as FleetPal stores it, and refuses what is not a North American number", () => {
    expect(phoneE164("(555) 555-0103")).toBe("+15555550103");
    expect(phoneE164("1-555-555-0103")).toBe("+15555550103");
    expect(phoneE164("555-0103")).toBeNull();
    expect(phoneE164(null)).toBeNull();
  });

  it("drops the words a shop prints before a unit number, never a letter that is part of it", () => {
    expect(printedUnitNumber("Truck #694")).toBe("694");
    expect(printedUnitNumber("UNIT 0694")).toBe("694");
    expect(printedUnitNumber("Trl. 4102")).toBe("4102");
    expect(printedUnitNumber("R532309")).toBe("R532309");
  });

  it("compares bill numbers without case, spaces, # or dashes", () => {
    expect(normalBillNumber("inv # 100-2")).toBe("INV1002");
  });
});

describe("matchStore (rung 3)", () => {
  it("takes a chain store by its number only under the chain's own name", () => {
    expect(matchStore({ ...bill().vendor!, name: "Love's Travel Stop", storeNumber: "Store #0169", phone: null }, stores))
      .toEqual({ kind: "store", storeFleetpalId: "s-loves-169", rung: "store_number" });
    expect(matchStore({ ...bill().vendor!, name: "Some Other Chain", storeNumber: "169", phone: null }, stores))
      .toEqual({ kind: "hand_off", reason: "no_store" });
  });

  it("falls back to the phone, then to street + ZIP", () => {
    expect(matchStore(bill().vendor, stores)).toEqual({ kind: "store", storeFleetpalId: "s-indie", rung: "phone" });
    expect(matchStore({ ...bill().vendor!, phone: null, street: "3 SAMPLE RD", zip: "00003-1234" }, stores))
      .toEqual({ kind: "store", storeFleetpalId: "s-indie", rung: "street_zip" });
  });

  it("hands off when two rungs name two stores, instead of letting the first rung win", () => {
    expect(matchStore({ ...bill().vendor!, name: "Love's", storeNumber: "169", phone: "555-555-0103" }, stores))
      .toEqual({ kind: "hand_off", reason: "store_conflict", candidates: ["s-loves-169", "s-indie"] });
  });

  it("hands off a phone two stores share, with both", () => {
    expect(matchStore({ ...bill().vendor!, phone: "555 555 0104" }, stores))
      .toEqual({ kind: "hand_off", reason: "two_stores", candidates: ["s-shared-1", "s-shared-2"] });
  });
});

describe("matchUnit (rung 2)", () => {
  it("lets a VIN whose check digit holds decide, whatever number is printed", () => {
    expect(matchUnit({ unitNumber: "747", vin: VIN_A, odometer: null }, units)).toEqual({ kind: "unit", unitFleetpalId: "u-694", rung: "vin" });
  });

  it("hands off a valid VIN that is not ours rather than trusting the printed number", () => {
    expect(matchUnit({ unitNumber: "694", vin: "22222222222222222", odometer: null }, units)).toEqual({ kind: "hand_off", reason: "vin_not_in_fleet" });
  });

  it("sets aside a misread VIN and matches the printed number", () => {
    expect(matchUnit({ unitNumber: "Truck #694", vin: "1M8GDM9AXKP042789", odometer: null }, units))
      .toEqual({ kind: "unit", unitFleetpalId: "u-694", rung: "unit_number" });
  });

  it("never merges a trailer's number with a tractor's", () => {
    expect(matchUnit({ unitNumber: "532309", vin: null, odometer: null }, units)).toEqual({ kind: "unit", unitFleetpalId: "u-532", rung: "unit_number" });
  });

  it("hands off two FleetPal units on one VIN or one number, with both", () => {
    expect(matchUnit({ unitNumber: null, vin: VIN_B, odometer: null }, units))
      .toEqual({ kind: "hand_off", reason: "two_units", candidates: ["u-twin-1", "u-twin-2"] });
    expect(matchUnit({ unitNumber: "800", vin: null, odometer: null }, units))
      .toEqual({ kind: "hand_off", reason: "two_units", candidates: ["u-twin-1", "u-twin-2"] });
  });

  it("hands off a bill with no unit on it", () => {
    expect(matchUnit(null, units)).toEqual({ kind: "hand_off", reason: "no_unit" });
  });
});

describe("matchBill (the ladder)", () => {
  it("settles a file already settled before reading anything else", async () => {
    expect(await matchBill(bill(), sources({ alreadySettled: true }))).toEqual({ outcome: "duplicate", why: "same_file" });
  });

  it("settles a bill whose number is already on an invoice at that store", async () => {
    const m = await matchBill(bill(), sources({ invoiceNumbersAtStore: async () => ["INV100"] }));
    expect(m).toMatchObject({ outcome: "duplicate", why: "number_at_store", storeFleetpalId: "s-indie", billNumber: "INV100" });
  });

  it("attaches to the one open work order on the unit with a PO at the store", async () => {
    const m = await matchBill(bill(), sources({ openPaperwork: async () => [paper("wo-1", "po-1")] }));
    expect(m).toEqual({
      outcome: "attach", workOrderFleetpalId: "wo-1", purchaseOrderFleetpalId: "po-1",
      storeFleetpalId: "s-indie", storeRung: "phone", unitFleetpalId: "u-694", unitRung: "unit_number", billNumber: "INV100", numberFrom: "invoice",
    });
  });

  it("hands off a bill with nothing open on its unit at its store, with the unit and store it found", async () => {
    expect(await matchBill(bill(), sources()))
      .toMatchObject({ outcome: "hand_off", reason: "nothing_open", unitFleetpalId: "u-694", storeFleetpalId: "s-indie", billNumber: "INV100" });
  });

  it("hands off two open work orders unless our printed number names one", async () => {
    const two = async () => [paper("wo-1", "po-1", "5228"), paper("wo-2", "po-2", "5300")];
    expect(await matchBill(bill(), sources({ openPaperwork: two })))
      .toMatchObject({ outcome: "hand_off", reason: "two_open_work_orders", candidates: ["wo-1", "wo-2"] });
    // "WO 5300" is not in our normal form ("5300"), so it is not recognised as ours and names nothing.
    const prefixed = bill({ references: { purchaseOrderNumber: null, workOrderNumber: "WO 5300" } });
    expect(await matchBill(prefixed, sources({ openPaperwork: two })))
      .toMatchObject({ outcome: "hand_off", reason: "two_open_work_orders" });
    const plain = bill({ references: { purchaseOrderNumber: "5300", workOrderNumber: null } });
    expect(await matchBill(plain, sources({ openPaperwork: two, ourNumbers: async () => new Set(["5300"]) })))
      .toMatchObject({ outcome: "attach", workOrderFleetpalId: "wo-2" });
  });

  it("hands off when our printed number names paperwork that is not open on this unit at this store", async () => {
    const b = bill({ references: { purchaseOrderNumber: "5999", workOrderNumber: null } });
    const m = await matchBill(b, sources({ openPaperwork: async () => [paper("wo-1", "po-1", "5228")], ourNumbers: async () => new Set(["5999"]) }));
    expect(m).toMatchObject({ outcome: "hand_off", reason: "printed_number_elsewhere", candidates: ["wo-1"] });
  });

  it("uses the shop's work order number as the bill's number when no invoice number is printed and it is not ours", async () => {
    const b = bill({ invoiceNumber: null, references: { purchaseOrderNumber: null, workOrderNumber: "4011423699" } });
    expect(await matchBill(b, sources())).toMatchObject({ billNumber: "4011423699", numberFrom: "shop_work_order" });
    expect(await matchBill(b, sources({ ourNumbers: async () => new Set(["4011423699"]) })))
      .toMatchObject({ outcome: "hand_off", reason: "no_bill_number" });
  });

  it("hands off with what it found: the store when the unit is missing", async () => {
    const m = await matchBill(bill({ unit: null }), sources());
    expect(m).toMatchObject({ outcome: "hand_off", reason: "no_unit", storeFleetpalId: "s-indie", billNumber: "INV100" });
  });
});
