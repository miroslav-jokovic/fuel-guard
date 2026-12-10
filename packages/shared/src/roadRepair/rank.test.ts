import { describe, expect, it } from "vitest";
import { chipsOfVmrsSystem, chipSystems, CHIPS, REPAIR_CHIPS } from "./chips.js";
import { groupSameShops, haversineMetres, placePhoneE164 } from "./dedupe.js";
import { rankRepairShops } from "./rank.js";
import { ladderSatisfied, placeCategoriesFor, type ClaimRecord, type PlaceRecord, type RankInput, type ShopRecord } from "./rankModel.js";
import type { StoreHistory } from "./usedBefore.js";

// Anonymised fixtures: invented names, phones in the 555-01xx fiction range, points around an invented origin.
const ORIGIN = { lat: 40, lng: -90 };
const NOW = new Date("2026-12-08T18:00:00Z");
/** A point `miles` north of the origin (1° of latitude ≈ 69.05 mi). */
const north = (miles: number) => ({ lat: ORIGIN.lat + miles / 69.05, lng: ORIGIN.lng });

let n = 0;
function shop(o: Partial<ShopRecord> & { miles?: number } = {}): ShopRecord {
  n++;
  const at = north(o.miles ?? 5);
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    displayName: `Shop ${n}`,
    kind: "shop",
    phoneE164: `+1312555${String(100 + n).slice(-4)}`,
    street: `${n} Main St`, city: "Springfield", region: "IL", zip: "62701",
    lat: at.lat, lng: at.lng, precision: "exact", locationSource: "census_exact", locatedAt: "2026-11-30T00:00:00Z",
    fleetpalLocationId: `fp-${n}`, overtureId: null, preferred: false, blocked: false, fleetpalArchivedAt: null,
    updatedAt: "2026-11-30T00:00:00Z",
    ...o,
  };
}
function place(o: Partial<PlaceRecord> & { miles?: number } = {}): PlaceRecord {
  n++;
  const at = north(o.miles ?? 5);
  return {
    overtureId: `ov-${n}`, category: "truck_repair", name: `Place ${n}`, phoneDigits: `1217555${String(1000 + n).slice(-4)}`,
    street: null, city: "Springfield", region: "IL", zip: "62701", lat: at.lat, lng: at.lng, confidence: 0.9, operatingStatus: "open",
    ...o,
  };
}
const claim = (shopId: string, o: Partial<ClaimRecord>): ClaimRecord => ({
  shopId, claim: "exists", chip: null, value: true, source: "call", observedAt: "2026-12-08T17:46:00Z", expiresAt: null, ...o,
});
const history = (locationId: string, systems: [string, number, number?][]): [string, StoreHistory] => [
  locationId,
  {
    vendorLocationId: locationId,
    repairs: systems.reduce((a, s) => a + s[1], 0),
    lastAt: "2026-10-14T00:00:00Z",
    systems: systems.map(([system, repairs, comebacks = 0]) => ({ system, repairs, lastAt: "2026-10-14T00:00:00Z", medianAmount: 640, comebacks })),
  },
];

function run(o: Partial<RankInput>) {
  return rankRepairShops({
    origin: ORIGIN, chip: "brakes", unitKind: "truck", canMove: true, hazmat: false, now: NOW, radiusMiles: 25,
    shops: [], claims: [], places: [], overture: { release: "2026-11-18.0", asOf: "2026-11-18T00:00:00.000Z" }, history: new Map(),
    ...o,
  });
}
const names = (r: ReturnType<typeof run>) => r.candidates.map((c) => `${c.group}:${c.name}`);

describe("chips — §6.1's table, one list", () => {
  it("every chip's systems are the plan's, and 032 is both a no-start and electrical on purpose", () => {
    expect(chipsOfVmrsSystem("032", "truck")).toEqual(["no_start", "electrical"]);
    expect(chipsOfVmrsSystem("013", "truck")).toEqual(["brakes"]);
    expect(chipsOfVmrsSystem("TOW", "trailer")).toEqual(["tow"]);
    expect(chipsOfVmrsSystem("999", "truck")).toEqual([]);
    expect(REPAIR_CHIPS.every((c) => CHIPS[c].label.length > 0)).toBe(true);
  });
  it("001 is a reefer only on a trailer — on a tractor it is the cab's air", () => {
    expect(chipsOfVmrsSystem("001", "trailer")).toEqual(["reefer"]);
    expect(chipsOfVmrsSystem("001", "truck")).toEqual([]);
    expect(chipSystems("reefer", "truck")).toEqual(["082"]);
  });
  it("a tow search asks only for towing places; a tire search adds tire dealers; truck stops never support", () => {
    expect(placeCategoriesFor("tow")).toEqual(["towing_service"]);
    expect(placeCategoriesFor("tire")).toContain("tire_dealer_and_repair");
    expect(placeCategoriesFor("brakes")).not.toContain("tire_dealer_and_repair");
    expect(REPAIR_CHIPS.some((c) => placeCategoriesFor(c).includes("truck_stop"))).toBe(false);
  });
});

describe("dedupe — §6.5's deterministic keys", () => {
  const at = (m: number) => ({ lat: 40 + m / 111_195, lng: -90 });
  it("the same phone within 300 m is one shop; the same phone 1 km apart is two (a franchise line)", () => {
    const a = { key: "shop:a", phoneE164: "+13125550101", ...at(0), overtureId: null };
    const b = { key: "place:b", phoneE164: "+13125550101", ...at(250), overtureId: null };
    const c = { key: "place:c", phoneE164: "+13125550101", ...at(1_000), overtureId: null };
    expect(groupSameShops([a, b, c])).toEqual([["shop:a", "place:b"], ["place:c"]]);
    expect(haversineMetres(a.lat, a.lng, b.lat, b.lng)).toBeCloseTo(250, -1);
  });
  it("our shop naming its Overture place merges at any distance; neighbours with different phones never merge", () => {
    const a = { key: "shop:a", phoneE164: "+13125550101", ...at(0), overtureId: "x" };
    const b = { key: "place:x", phoneE164: null, ...at(5_000), overtureId: null };
    const c = { key: "place:y", phoneE164: "+13125550199", ...at(10), overtureId: null };
    expect(groupSameShops([a, b, c])).toEqual([["shop:a", "place:x"], ["place:y"]]);
  });
  it("Overture's phone digits read as E.164 in both release shapes (11 digits, and 2026-10-21.0's 10)", () => {
    expect(placePhoneE164("13125550101")).toBe("+13125550101");
    expect(placePhoneE164("3125550101")).toBe("+13125550101");
    expect(placePhoneE164(null)).toBeNull();
  });
});

describe("rankRepairShops — groups, then order inside a group (§6.4)", () => {
  it("the group decides before the distance: used-before at 20 mi outranks a chain at 2 and a shop at 1", () => {
    const used = shop({ miles: 20, displayName: "Used" });
    const chain = shop({ miles: 2, kind: "chain_store", displayName: "Chain" });
    const other = place({ miles: 1, name: "Other" });
    const unsure = place({ miles: 0.5, name: "Unsure", confidence: 0.3 });
    const r = run({ shops: [chain, used], places: [unsure, other], history: new Map([history(used.fleetpalLocationId!, [["013", 3]])]) });
    expect(names(r)).toEqual(["used_before:Used", "chain:Chain", "other:Other", "call_first:Unsure"]);
    expect(r.candidates[0]!.reasons[0]!.text).toBe("Fixed brakes and air for us ×3, last Oct 2026");
    expect(r.candidates.map((c) => c.rank)).toEqual([1, 2, 3, 4]);
  });

  it("a comeback drops a used-before shop to the end of its group, still above the chains", () => {
    const back = shop({ miles: 1, displayName: "Back" });
    const clean = shop({ miles: 9, displayName: "Clean" });
    const chain = shop({ miles: 0.5, kind: "chain_store", displayName: "Chain" });
    const r = run({
      shops: [back, clean, chain],
      history: new Map([history(back.fleetpalLocationId!, [["013", 4, 1]]), history(clean.fleetpalLocationId!, [["013", 1]])]),
    });
    expect(names(r)).toEqual(["used_before:Clean", "used_before:Back", "chain:Chain"]);
    expect(r.candidates[1]!.reasons.map((x) => x.text)).toContain("Came back once");
  });

  it("preferred lifts a shop to the top of its own group, never across groups", () => {
    const pref = shop({ miles: 15, kind: "chain_store", displayName: "Pref", preferred: true });
    const near = shop({ miles: 1, kind: "chain_store", displayName: "Near" });
    const used = shop({ miles: 20, displayName: "Used" });
    const r = run({ shops: [near, pref, used], history: new Map([history(used.fleetpalLocationId!, [["016", 1]])]) });
    expect(names(r)).toEqual(["used_before:Used", "chain:Pref", "chain:Near"]);
  });

  it("history for another chip is not this chip's history: a tire shop is call-first for brakes", () => {
    const tires = shop({ displayName: "Tires" });
    const r = run({ shops: [tires], history: new Map([history(tires.fleetpalLocationId!, [["017", 7]])]) });
    expect(names(r)).toEqual(["call_first:Tires"]);
    expect(r.candidates[0]!.reasons[0]!.text).toBe("Used for other repairs ×7 — call first");
    expect(run({ shops: [shop({ displayName: "Bare" })] }).candidates[0]!.reasons[0]!.text).toBe("In our FleetPal list — call first");
  });

  it("the same input in any order gives the same list", () => {
    const shops = [shop({ miles: 3 }), shop({ miles: 3, kind: "chain_store" }), shop({ miles: 7, kind: "chain_store" })];
    const places = [place({ miles: 4 }), place({ miles: 4, confidence: 0.95 }), place({ miles: 2 })];
    const a = run({ shops, places });
    const b = run({ shops: [...shops].reverse(), places: [...places].reverse() });
    expect(names(b)).toEqual(names(a));
    // Equal distance in "other": the more confident Overture place first.
    const others = a.candidates.filter((c) => c.group === "other" && c.distanceMiles === a.candidates.find((x) => x.name === places[1]!.name)!.distanceMiles);
    expect(others[0]!.name).toBe(places[1]!.name);
  });
});

describe("rankRepairShops — who is left out, and why", () => {
  it("a blocked shop is gone, and so is its Overture twin (same phone, same lot)", () => {
    const b = shop({ blocked: true, phoneE164: "+12175550123" });
    const twin = place({ phoneDigits: "12175550123" });
    const r = run({ shops: [b], places: [twin] });
    expect(r.candidates).toEqual([]);
    expect(r.excluded.blocked).toBe(1);
  });

  it("a closed claim excludes; a newer call saying it exists brings it back; an expired claim says nothing", () => {
    const s = shop({ kind: "chain_store" });
    expect(run({ shops: [s], claims: [claim(s.id, { claim: "closed", value: true, observedAt: "2026-12-01T00:00:00Z" })] }).excluded.closed).toBe(1);
    const reopened = run({
      shops: [s],
      claims: [claim(s.id, { claim: "closed", value: true, observedAt: "2026-12-01T00:00:00Z" }), claim(s.id, { claim: "exists", value: true, observedAt: "2026-12-05T00:00:00Z" })],
    });
    expect(reopened.candidates).toHaveLength(1);
    const expired = run({ shops: [s], claims: [claim(s.id, { claim: "closed", value: true, expiresAt: "2026-12-02T00:00:00Z" })] });
    expect(expired.candidates).toHaveLength(1);
  });

  it("\"can't do this repair\" excludes for that chip only", () => {
    const s = shop({ kind: "chain_store" });
    const said = [claim(s.id, { claim: "can_do", chip: "brakes", value: false })];
    expect(run({ shops: [s], claims: said }).excluded.cannotDo).toBe(1);
    expect(run({ shops: [s], claims: said, chip: "tire" }).candidates).toHaveLength(1);
  });

  it("a permanently closed place alone is excluded; temporarily closed is call-first", () => {
    expect(run({ places: [place({ operatingStatus: "permanently_closed" })] }).excluded.closed).toBe(1);
    const temp = run({ places: [place({ operatingStatus: "temporarily_closed" })] });
    expect(temp.candidates[0]!.group).toBe("call_first");
    expect(temp.candidates[0]!.reasons.map((x) => x.text)).toContain("Listed as temporarily closed");
  });

  it("beyond the radius is not a candidate and not an exclusion", () => {
    const r = run({ shops: [shop({ miles: 30, blocked: true }), shop({ miles: 30 })], radiusMiles: 25 });
    expect(r.candidates).toEqual([]);
    expect(r.excluded).toEqual({ blocked: 0, closed: 0, cannotDo: 0, cannotReach: 0, unsupported: 0 });
  });
});

describe("rankRepairShops — the two questions (§6.3)", () => {
  it("can't move: only mobile or tow kinds remain", () => {
    const chain = shop({ kind: "chain_store" });
    const mobile = place({ category: "roadside_assistance", name: "Road Svc" });
    const claimedMobile = shop({ kind: "chain_store", displayName: "Comes out" });
    const r = run({ shops: [chain, claimedMobile], places: [mobile], canMove: false, claims: [claim(claimedMobile.id, { claim: "mobile", value: true })] });
    expect(r.candidates.map((c) => c.name).sort()).toEqual(["Comes out", "Road Svc"]);
    expect(r.excluded.cannotReach).toBe(1);
    expect(run({ shops: [chain], canMove: null }).candidates).toHaveLength(1);
  });

  it("hazmat: without a hazmat-ok claim a shop is call-first and says ask; with one it keeps its group", () => {
    const used = shop();
    const hist = new Map([history(used.fleetpalLocationId!, [["013", 2]])]);
    const asked = run({ shops: [used], history: hist, hazmat: true });
    expect(asked.candidates[0]!.group).toBe("call_first");
    expect(asked.candidates[0]!.reasons.map((x) => x.text)).toContain("Ask: hazmat");
    const ok = run({ shops: [used], history: hist, hazmat: true, claims: [claim(used.id, { claim: "hazmat_ok", value: true })] });
    expect(ok.candidates[0]!.group).toBe("used_before");
  });

  it("a doubt asks but keeps the earned group: order inside call_first and the ladder both read it", () => {
    const used = shop({ miles: 20, displayName: "Used" });
    const chain = shop({ miles: 2, kind: "chain_store", displayName: "Chain" });
    const near = place({ miles: 1, name: "Overture near" });
    const listed = shop({ miles: 0.5, displayName: "Listed" }); // FleetPal store, no history for brakes: earned call_first
    const hist = new Map([history(used.fleetpalLocationId!, [["013", 2]])]);
    const r = run({ shops: [used, chain, listed], places: [near], history: hist, hazmat: true });
    expect(r.candidates.map((c) => [c.group, c.earnedGroup, c.name])).toEqual([
      ["call_first", "used_before", "Used"],
      ["call_first", "chain", "Chain"],
      ["call_first", "other", "Overture near"],
      ["call_first", "call_first", "Listed"],
    ]);
    expect([r.usedBefore, r.vouched]).toEqual([1, 3]);
    expect(ladderSatisfied(r)).toBe(true);
    const plain = run({ shops: [used, chain, listed], places: [near], history: hist });
    expect(plain.candidates.map((c) => c.group === c.earnedGroup)).toEqual([true, true, true, true]);
  });

  it("a doubted used-before shop with a comeback still sorts after one without", () => {
    const back = shop({ miles: 1, displayName: "Back" });
    const clean = shop({ miles: 9, displayName: "Clean" });
    const hist = new Map([history(back.fleetpalLocationId!, [["013", 2, 1]]), history(clean.fleetpalLocationId!, [["013", 1]])]);
    expect(run({ shops: [back, clean], history: hist, hazmat: true }).candidates.map((c) => c.name)).toEqual(["Clean", "Back"]);
  });
});

describe("rankRepairShops — chips with their own rules", () => {
  it("tire: a tire dealer counts only when its name says truck, and then only as call-first", () => {
    const truckTires = place({ category: "tire_dealer_and_repair", name: "Semi Tire Pros" });
    const carTires = place({ category: "tire_dealer_and_repair", name: "Corner Tire" });
    const seminole = place({ category: "tire_dealer_and_repair", name: "Seminole Tire" });
    const r = run({ chip: "tire", places: [truckTires, carTires, seminole] });
    expect(names(r)).toEqual(["call_first:Semi Tire Pros"]);
    expect(r.excluded.unsupported).toBe(2);
    expect(r.candidates[0]!.reasons[0]!.text).toBe("Name says truck tires — call first");
  });

  it("tow: a towing place is a candidate that asks about heavy tow until a call says so; a chain store is not a tow", () => {
    const tow = place({ category: "towing_service", name: "Hook" });
    const chain = shop({ kind: "chain_store" });
    const r = run({ chip: "tow", places: [tow], shops: [chain] });
    expect(names(r)).toEqual(["other:Hook"]);
    expect(r.candidates[0]!.reasons.map((x) => x.text)).toContain("Ask: heavy tow?");
    const towShop = shop({ kind: "tow", displayName: "Wrecker" });
    const heavy = run({ chip: "tow", shops: [towShop], claims: [claim(towShop.id, { claim: "tow_heavy", value: true })] });
    expect(heavy.candidates[0]!.reasons.map((x) => x.text)).not.toContain("Ask: heavy tow?");
  });

  it("reefer: 001 history counts on a trailer, not on a tractor", () => {
    const s = shop({ displayName: "Cold" });
    const hist = new Map([history(s.fleetpalLocationId!, [["001", 2]])]);
    expect(run({ chip: "reefer", unitKind: "trailer", shops: [s], history: hist }).candidates[0]!.group).toBe("used_before");
    expect(run({ chip: "reefer", unitKind: "truck", shops: [s], history: hist }).candidates[0]!.group).toBe("call_first");
  });
});

describe("rankRepairShops — reasons and facts carry their source and age (D-IRS7)", () => {
  it("a live call reads with its age; an expired 'available now' says nothing", () => {
    const s = shop({ kind: "chain_store" });
    const live = run({
      shops: [s],
      claims: [
        claim(s.id, { claim: "can_do", chip: "brakes", value: true }),
        claim(s.id, { claim: "available_now", value: true, expiresAt: "2026-12-08T19:46:00Z" }),
      ],
    });
    expect(live.candidates[0]!.reasons[0]!.text).toBe("Called 14 min ago: open, can do it");
    const stale = run({ shops: [s], claims: [claim(s.id, { claim: "available_now", value: true, expiresAt: "2026-12-08T17:50:00Z" })] });
    expect(stale.candidates[0]!.reasons.map((x) => x.text).join()).not.toMatch(/available|open/);
  });

  it("every fact names its source and when it was true", () => {
    const s = shop({ precision: "city", locationSource: "city_centre", phoneE164: "+12175550188" });
    const p = place({ phoneDigits: "12175550188" });
    const r = run({ shops: [s], places: [p], history: new Map([history(s.fleetpalLocationId!, [["013", 2]])]) });
    const c = r.candidates[0]!;
    expect(c.precision).toBe("exact"); // the Overture point of the same lot is better than the shop's town centre
    expect(c.shopId).toBe(s.id);
    expect(c.overtureId).toBe(p.overtureId);
    expect(c.facts).toEqual(expect.arrayContaining([
      { fact: "repairs:013", value: 2, source: "fleetpal_history", asOf: "2026-10-14T00:00:00Z" },
      { fact: "category", value: "truck_repair", source: "overture", asOf: "2026-11-18T00:00:00.000Z" },
      { fact: "location", value: "city", source: "city_centre", asOf: "2026-11-30T00:00:00Z" },
      { fact: "exists", value: true, source: "fleetpal", asOf: "2026-11-30T00:00:00Z" },
    ]));
    expect(c.facts.every((f) => f.source && "asOf" in f)).toBe(true);
    expect(run({ shops: [shop({ precision: "city", locationSource: "city_centre", kind: "chain_store" })] }).candidates[0]!.reasons.map((x) => x.text)).toContain("Location: city only");
  });

  it("an adopted Overture place (0763) is one row with its place, and says the open map, not staff, put it there", () => {
    const p = place({ phoneDigits: "12175550166" });
    const s = shop({ fleetpalLocationId: null, overtureId: p.overtureId, precision: "exact", locationSource: "overture_place", locatedAt: "2026-12-10T15:00:00Z", phoneE164: "+12175550166" });
    const r = run({ shops: [s], places: [p] });
    expect(r.candidates).toHaveLength(1);
    expect([r.candidates[0]!.shopId, r.candidates[0]!.overtureId]).toEqual([s.id, p.overtureId]);
    expect(r.candidates[0]!.facts).toEqual(expect.arrayContaining([
      { fact: "exists", value: true, source: "overture", asOf: s.updatedAt },
      { fact: "location", value: "exact", source: "overture_place", asOf: "2026-12-10T15:00:00Z" },
    ]));
    expect(r.candidates[0]!.facts.some((f) => f.source === "staff")).toBe(false);
  });
});

describe("rankRepairShops — where a merged shop is", () => {
  it("our exact pin beats Overture's point of the same lot on a tie (a staff pin is never second-guessed)", () => {
    const s = shop({ precision: "exact", locationSource: "staff", phoneE164: "+12175550177" });
    const p = place({ phoneDigits: "12175550177", miles: 5.1 }); // ~160 m north of the pin
    const c = run({ shops: [s], places: [p] }).candidates[0]!;
    expect([c.lat, c.lng]).toEqual([s.lat, s.lng]);
  });
  it("an unsure Overture place says so in its reason", () => {
    expect(run({ places: [place({ confidence: 0.3 })] }).candidates[0]!.reasons[0]!.text).toBe("Overture: truck repair (unsure) — call first");
    expect(run({ places: [place({ confidence: 0.8 })] }).candidates[0]!.reasons[0]!.text).toBe("Overture: truck repair");
  });
});

describe("ladderSatisfied — the radius ladder's stop rule", () => {
  it("one used-before shop, or five vouched-for ones; call-first rows never count", () => {
    expect(ladderSatisfied({ usedBefore: 1, vouched: 1 })).toBe(true);
    expect(ladderSatisfied({ usedBefore: 0, vouched: 4 })).toBe(false);
    expect(ladderSatisfied({ usedBefore: 0, vouched: 5 })).toBe(true);
    const fiveUnsure = run({ places: Array.from({ length: 5 }, () => place({ confidence: 0.2 })) });
    expect(fiveUnsure.vouched).toBe(0);
    expect(ladderSatisfied(fiveUnsure)).toBe(false);
  });
});
