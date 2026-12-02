import { describe, expect, it } from "vitest";
import {
  equipmentItemInputSchema,
  itemForImei,
  pieceDefaultsFromItem,
  tacOf,
  warrantyEndFrom,
} from "./equipmentItemContract.js";

describe("warrantyEndFrom", () => {
  it("adds months to the purchase date", () => {
    expect(warrantyEndFrom("2026-10-27", 12)).toBe("2027-10-27");
  });
  it("clamps to the month's last day, as Postgres does (Jan 31 + 1 month = Feb 28)", () => {
    expect(warrantyEndFrom("2026-01-31", 1)).toBe("2026-02-28");
    expect(warrantyEndFrom("2027-12-31", 2)).toBe("2028-02-29");
  });
  it("crosses years", () => {
    expect(warrantyEndFrom("2026-11-15", 26)).toBe("2029-01-15");
  });
  it("is null without a date or months, and for a malformed date", () => {
    expect(warrantyEndFrom(null, 12)).toBeNull();
    expect(warrantyEndFrom("2026-10-27", null)).toBeNull();
    expect(warrantyEndFrom("10/27/2026", 12)).toBeNull();
  });
  it("zero months is the purchase day itself", () => {
    expect(warrantyEndFrom("2026-10-27", 0)).toBe("2026-10-27");
  });
});

describe("pieceDefaultsFromItem", () => {
  const item = { assetTypeId: "t1", manufacturer: "TCL", model: "TCL8189R", defaultCost: 1, warrantyMonths: 12 };
  it("copies type, maker, model, cost and derives the warranty date", () => {
    expect(pieceDefaultsFromItem(item, "2026-12-01")).toEqual({
      assetTypeId: "t1",
      manufacturer: "TCL",
      model: "TCL8189R",
      purchaseCost: 1,
      warrantyExpiresAt: "2027-12-01",
    });
  });
  it("leaves the warranty empty until a purchase date is known", () => {
    expect(pieceDefaultsFromItem(item, "").warrantyExpiresAt).toBeNull();
  });
});

describe("IMEI model code", () => {
  const items = [
    { id: "a", tac: "01679000", archived: false },
    { id: "b", tac: "35332211", archived: true },
  ];
  it("is the first 8 digits of a 15-digit IMEI", () => {
    expect(tacOf("016790000000017")).toBe("01679000");
    expect(tacOf("0167900")).toBeNull();
  });
  it("picks the live item carrying it", () => {
    expect(itemForImei(items, "016790001234567")?.id).toBe("a");
  });
  it("never picks an archived item", () => {
    expect(itemForImei(items, "353322110000000")).toBeNull();
  });
});

describe("equipmentItemInputSchema", () => {
  const base = { assetTypeId: "6f1c3b9e-4a8d-4b8e-9c1a-2d3e4f5a6b7c", name: "TCL 8189R Tablet (AT&T)" };
  it("accepts a minimal item", () => {
    expect(equipmentItemInputSchema.safeParse(base).success).toBe(true);
  });
  it("refuses a blank name with a sentence", () => {
    const r = equipmentItemInputSchema.safeParse({ ...base, name: "  " });
    expect(r.success).toBe(false);
  });
  it("refuses a model code that is not 8 digits", () => {
    expect(equipmentItemInputSchema.safeParse({ ...base, tac: "0167900" }).success).toBe(false);
  });
  it("refuses more than ten years of warranty", () => {
    expect(equipmentItemInputSchema.safeParse({ ...base, warrantyMonths: 121 }).success).toBe(false);
  });
});
