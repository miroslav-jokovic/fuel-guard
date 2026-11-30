import { describe, expect, it } from "vitest";
import { addressKey, chainStoreOf, placeShop, shopKindOf } from "./locate.js";

describe("chainStoreOf — a chain's own store, by the number in its FleetPal name", () => {
  it.each([
    ["Love's", "Love's 0595 Gulfport", { brand: "loves", storeNumber: "595" }],
    ["Love's", "Love's #335", { brand: "loves", storeNumber: "335" }],
    ["Love's", "Love's 368", { brand: "loves", storeNumber: "368" }],
    ["Pilot Travel Centers LLC", "Pilot #1009 Joliet", { brand: "pilot", storeNumber: "1009" }],
    ["Flying J", "Flying J 0712", { brand: "pilot", storeNumber: "712" }],
  ])("%s / %s", (vendor, location, want) => {
    expect(chainStoreOf(vendor, location)).toEqual(want);
  });

  it("⚠ the vendor decides the chain: a location under another vendor is never a chain store", () => {
    expect(chainStoreOf("Mac Truck & Trailer Repair", "Love's Park 368")).toBeNull();
  });

  it("a chain location with no number is not placeable by number (a parts counter, measured 2026-11-30)", () => {
    expect(chainStoreOf("Love's", "MARK - GLOVES")).toBeNull();
  });

  it("TA Petro is not placed by number — we hold no TA stations (research §3)", () => {
    expect(chainStoreOf("TA Petro", "TA 0123 Gary")).toBeNull();
  });

  it("a single digit is not a store number", () => {
    expect(chainStoreOf("Love's", "Love's 7")).toBeNull();
  });
});

describe("shopKindOf — a hint from names only", () => {
  it("a chain store is a chain store whatever it is called", () => {
    expect(shopKindOf("Love's", "Love's 595 Towing desk", { brand: "loves", storeNumber: "595" })).toBe("chain_store");
  });
  it.each([
    ["Maximum Towing and Recovery", "Melrose Park", "tow"],
    ["Big Rig Wrecker Service", "", "tow"],
    ["Sam Roadside Service", "Houston", "mobile"],
    ["D and L Road Service", "Terre Haute", "mobile"],
    ["Mobile Diesel Repair", "", "mobile"],
    ["KNI Truck Repair", "Melrose Park", "shop"],
  ])("%s → %s", (vendor, location, want) => {
    expect(shopKindOf(vendor, location, null)).toBe(want);
  });
  it("'Towne' is not towing — words, not substrings", () => {
    expect(shopKindOf("Towne Truck Center", "", null)).toBe("shop");
  });
});

describe("addressKey — what the geocoding memo compares", () => {
  it("a cosmetic difference is the same key, so it does not re-geocode", () => {
    expect(addressKey(" 9351  Canal Rd ", "Gulfport", "MS", "39503-1234")).toBe(addressKey("9351 canal rd", "gulfport", "ms", "39503"));
  });
  it("a changed street is a different key", () => {
    expect(addressKey("9353 Canal Rd", "Gulfport", "MS", "39503")).not.toBe(addressKey("9351 Canal Rd", "Gulfport", "MS", "39503"));
  });
  it("no street, no key — the Census geocoder needs one", () => {
    expect(addressKey("", "Gulfport", "MS", "39503")).toBeNull();
    expect(addressKey(null, "Gulfport", "MS", "39503")).toBeNull();
  });
});

describe("placeShop — the ladder (D-IRS11)", () => {
  const station = { lat: 30.43, lng: -89.09, exact: true };
  const census = { lat: 30.44, lng: -89.1, exact: true };

  it("the chain's own coordinates win over the geocoder", () => {
    expect(placeShop({ station, census })).toEqual({ lat: 30.43, lng: -89.09, precision: "exact", source: "fuel_station" });
  });
  it("⚠ a station whose coordinates were geocoded from its town is only city precision", () => {
    expect(placeShop({ station: { ...station, exact: false } })?.precision).toBe("city");
  });
  it("a Census exact match is approximate (S3: 484 m at p90)", () => {
    expect(placeShop({ census })).toEqual({ lat: 30.44, lng: -89.1, precision: "approximate", source: "census_exact" });
  });
  it("⚠ a Census non-exact match is only city (S3: 2.3 km at p90)", () => {
    expect(placeShop({ census: { ...census, exact: false } })).toEqual({ lat: 30.44, lng: -89.1, precision: "city", source: "census_non_exact" });
  });
  it("nothing answers → no placement: the shop is listed, not mapped", () => {
    expect(placeShop({})).toBeNull();
  });
});
