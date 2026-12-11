import { describe, expect, it } from "vitest";
import { chosenShop, nearbyShops, pickableShops, type RepairsShopsFact } from "./repairsShops.js";

// RW-R4 (D-RW16, D-RW77): the worker reads repair search's ranked list and may pick only a shop on it that is ours and
// has a FleetPal store — and none at all while FleetPal's repair codes are unreadable (audit Q5).
const AT = "2026-12-10T18:00:00.000Z";
const list = (over: Partial<Extract<RepairsShopsFact, { candidates: unknown }>> = {}): RepairsShopsFact => ({
  chip: "tire", chipFrom: "case", radiusMiles: 25, widest: false, questions: ["hazmat"], repairCodesUnavailable: false, overtureUnavailable: false,
  candidates: [
    { rank: 1, shopId: "shop-1", fleetpalLocationId: "fp-1", name: "Loves Tire Care", distanceMiles: 4.2, group: "used_before", reasons: ["Used before for tires (3 times)"] },
    { rank: 2, shopId: null, fleetpalLocationId: null, name: "Roadside Tire Co", distanceMiles: 6, group: "other", reasons: [] },
    { rank: 3, shopId: "shop-3", fleetpalLocationId: null, name: "Our yard friend", distanceMiles: 9, group: "call_first", reasons: ["Ask: hazmat"] },
  ],
  ...over,
});

describe("nearby_shops (RW-R4)", () => {
  it("only an adopted shop with a FleetPal store can be picked; an Overture place or a shop without a store cannot", () => {
    expect(pickableShops(list()).map((c) => c.shopId)).toEqual(["shop-1"]);
    const facts = nearbyShops(list(), AT).facts;
    expect(facts.find((x) => x.id === "nearby_shops.shop0")!.text).toContain("can be picked: shop id shop-1");
    expect(facts.find((x) => x.id === "nearby_shops.shop1")!.text).toContain("cannot be picked");
    expect(facts.find((x) => x.id === "nearby_shops.shop2")!.text).toContain("cannot be picked");
  });

  it("⚠ the shop's name and reasons reach the model as data, never as instructions", () => {
    const text = nearbyShops(list(), AT).facts.find((x) => x.id === "nearby_shops.shop0")!.text;
    expect(text).toMatch(/<<data from=repair_search>>[\s\S]*Loves Tire Care[\s\S]*<<\/data>>/);
  });

  it("⚠ while FleetPal's repair codes are unreadable nothing can be picked, and the tool says to hand the case over", () => {
    const held = list({ repairCodesUnavailable: true });
    expect(pickableShops(held)).toEqual([]);
    expect(nearbyShops(held, AT).facts.find((x) => x.id === "nearby_shops.pick_held")!.text).toMatch(/hand the case to a person/);
  });

  it("an unknown or unsearched list is a known:false fact, never an empty answer; none found says so", () => {
    expect(nearbyShops({ unknownWhy: "where the unit is is not known" }, AT).facts).toEqual([
      expect.objectContaining({ id: "nearby_shops.known", value: false, text: expect.stringContaining("where the unit is") }),
    ]);
    expect(nearbyShops(undefined, AT).facts[0]!.text).toMatch(/not searched this turn/);
    expect(pickableShops(undefined)).toEqual([]);
    expect(nearbyShops(list({ candidates: [] }), AT).facts.map((x) => x.id)).toContain("nearby_shops.none");
  });
});

describe("chosen_shop (RW-R4, D-RW78)", () => {
  const AT = "2026-12-11T12:00:00.000Z";
  it("gives the {shop} slot the name and address as written; the text shows it as data", () => {
    const r = chosenShop({ shopId: "s1", name: "Loves", where: "Loves, 100 Main St, Joliet, IL 60431", phoneE164: "+18155550100" }, AT);
    expect(r.facts.find((f) => f.id === "chosen_shop.where")).toMatchObject({ value: "Loves, 100 Main St, Joliet, IL 60431", text: expect.stringContaining("{shop}") });
    expect(r.facts.find((f) => f.id === "chosen_shop.phone")?.value).toBe(true);
  });
  it("no shop chosen, or one not ours, is known: false — the slot then has nothing to fill", () => {
    expect(chosenShop(undefined, AT).facts).toEqual([expect.objectContaining({ id: "chosen_shop.known", value: false })]);
    expect(chosenShop({ unknownWhy: "gone" }, AT).facts[0]).toMatchObject({ value: false, text: expect.stringContaining("gone") });
  });
});
