import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { PlaceRecord, StoreHistory } from "@silvicom/shared";
import { postgrestFixture, type FixtureRow } from "../../testing/postgrestFixture.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { searchRepairShops, type ShopSearchDeps, type ShopSearchInput } from "./shopSearch.js";

/**
 * The repair search's reads (RW-S1b, REPAIR-SEARCH-PLAN RS6). The order itself is `rankRepairShops`'s, pinned in
 * `packages/shared/src/roadRepair/rank.test.ts`; this proves what the reader feeds it: one org's shops and claims
 * only, the radius ladder in at most two rounds, history asked once per store, and an honest answer when Overture
 * has not loaded. Anonymised: invented names, 555-01xx phones, an invented origin.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-08T18:00:00Z");
const ORIGIN = { lat: 40, lng: -90 };
const north = (miles: number) => ORIGIN.lat + miles / 69.05;

let n = 0;
function shopRow(o: Record<string, unknown> & { miles: number }): FixtureRow {
  n++;
  const { miles, ...rest } = o;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, org_id: ORG, display_name: `Shop ${n}`, kind: "shop",
    phone_e164: `+1217555${String(1000 + n).slice(-4)}`, street: null, city: "Springfield", region: "IL", zip: "62701",
    lat: north(miles), lng: ORIGIN.lng, location_precision: "exact", location_source: "census_exact", located_at: "2026-11-30T00:00:00Z",
    fleetpal_location_id: `fp-${n}`, overture_id: null, preferred: false, blocked: false, fleetpal_archived_at: null,
    updated_at: "2026-11-30T00:00:00Z", ...rest,
  };
}

function world(shops: FixtureRow[], claims: FixtureRow[] = []) {
  return createSupabaseRecorder({ tables: { repair_shops: postgrestFixture(shops), repair_shop_claims: postgrestFixture(claims) } });
}

function deps(o: { places?: PlaceRecord[]; history?: StoreHistory[]; release?: boolean } = {}) {
  const asked: string[][] = [];
  const boxes: number[] = [];
  const d: ShopSearchDeps = {
    readOvertureRelease: async () => (o.release === false ? null : { release: "2026-11-18.0", asOf: "2026-11-18T00:00:00.000Z" }),
    readPlacesNear: async (_r, box) => {
      boxes.push(box.maxLat - ORIGIN.lat);
      return (o.places ?? []).filter((p) => p.lat >= box.minLat && p.lat <= box.maxLat && p.lng >= box.minLng && p.lng <= box.maxLng);
    },
    readUsedBefore: async (_org, ids) => {
      asked.push([...ids]);
      return { stores: (o.history ?? []).filter((h) => ids.includes(h.vendorLocationId)), codesUnavailable: false };
    },
  };
  return { d, asked, boxes };
}

const input = (o: Partial<ShopSearchInput> = {}): ShopSearchInput => ({
  unit: { kind: "truck", id: "33333333-3333-4333-8333-333333333333" },
  position: { ...ORIGIN, at: "2026-12-08T17:58:00Z", source: "samsara_stored" },
  chip: "brakes", canMove: true, load: null, now: NOW, ...o,
});

describe("searchRepairShops — one org, two rounds at most", () => {
  it("reads only this org's shops and claims, and every query says so", async () => {
    const mine = shopRow({ miles: 3, kind: "chain_store", display_name: "Mine" });
    const theirs = shopRow({ miles: 2, kind: "chain_store", org_id: OTHER, display_name: "Theirs" });
    const rec = world([mine, theirs], [{ org_id: OTHER, shop_id: mine.id, claim: "closed", chip: null, value: true, source: "call", observed_at: "2026-12-08T10:00:00Z", expires_at: null }]);
    const r = await searchRepairShops(rec.client, ORG, input(), deps().d);
    expect(r.candidates.map((c) => c.name)).toEqual(["Mine"]); // and another org's "closed" claim did not close it
    expectOrgScoped(rec, ORG);
  });

  it("enough within 25 miles: one round, no wider box", async () => {
    const used = shopRow({ miles: 10 });
    const rec = world([used]);
    const { d, boxes, asked } = deps({ history: [{ vendorLocationId: used.fleetpal_location_id as string, repairs: 2, lastAt: "2026-10-01T00:00:00Z", systems: [{ system: "013", repairs: 2, lastAt: "2026-10-01T00:00:00Z", medianAmount: 500, comebacks: 0 }] }] });
    const r = await searchRepairShops(rec.client, ORG, input(), d);
    expect(r.radiusMiles).toBe(25);
    expect(r.candidates[0]).toMatchObject({ group: "used_before", rank: 1 });
    expect(boxes).toHaveLength(1);
    expect(rec.queries.filter((q) => q.table === "repair_shops")).toHaveLength(1);
    expect(asked).toEqual([[used.fleetpal_location_id]]);
  });

  it("not enough: ONE 150-mile read, cut at the first ladder step that is enough, history asked once per store", async () => {
    const near = shopRow({ miles: 10, kind: "chain_store" });
    const shops = [near, ...[40, 42, 44, 46].map((m) => shopRow({ miles: m, kind: "chain_store" })), shopRow({ miles: 90, kind: "chain_store" })];
    const rec = world(shops);
    const { d, boxes, asked } = deps();
    const r = await searchRepairShops(rec.client, ORG, input(), d);
    expect(r.radiusMiles).toBe(50);
    expect(r.widest).toBe(false);
    expect(r.candidates).toHaveLength(5); // the 90-mile shop is in the box read but outside the step
    expect(boxes.map(Math.round)).toEqual([0, 2]); // degrees of latitude: the 25- and the 150-mile box, nothing between
    expect(asked[0]).toEqual([near.fleetpal_location_id]);
    expect(asked[1]).not.toContain(near.fleetpal_location_id);
  });

  it("nothing anywhere: the widest step, said so, and no invented candidate", async () => {
    const r = await searchRepairShops(world([]).client, ORG, input(), deps().d);
    expect(r).toMatchObject({ radiusMiles: 150, widest: true, candidates: [] });
  });
});

describe("searchRepairShops — honest about what it does not know", () => {
  it("no Overture release loaded: answers from our shops alone and says no open-map data was read", async () => {
    let called = false;
    const { d } = deps({ release: false });
    const r = await searchRepairShops(world([shopRow({ miles: 3, kind: "chain_store" })]).client, ORG, input(), { ...d, readPlacesNear: async () => { called = true; return []; } });
    expect(called).toBe(false);
    expect(r.candidates).toHaveLength(1);
    expect(r.sources).toEqual({ overtureRelease: null, overtureAsOf: null, overtureUnavailable: false, repairCodesUnavailable: false });
  });

  it("Overture unreadable: the release or the places read failing answers from our shops and says the open map was missed", async () => {
    const shops = [shopRow({ miles: 3, kind: "chain_store", display_name: "Ours" })];
    const near = { overtureId: "ov-x", category: "truck_repair", name: "Open map", phoneDigits: null, street: null, city: null, region: null, zip: null, lat: north(2), lng: ORIGIN.lng, confidence: 0.9, operatingStatus: "open" } satisfies PlaceRecord;
    const { d } = deps({ places: [near] });
    const releaseDown = await searchRepairShops(world(shops).client, ORG, input(), { ...d, readOvertureRelease: async () => { throw new Error("db blip"); } });
    expect(releaseDown.candidates.map((c) => c.name)).toEqual(["Ours"]);
    expect(releaseDown.sources).toMatchObject({ overtureRelease: null, overtureUnavailable: true });
    const placesDown = await searchRepairShops(world(shops).client, ORG, input(), { ...d, readPlacesNear: async () => { throw new Error("db blip"); } });
    expect(placesDown.candidates.map((c) => c.name)).toEqual(["Ours"]);
    expect(placesDown.sources).toMatchObject({ overtureRelease: "2026-11-18.0", overtureUnavailable: true });
    const fine = await searchRepairShops(world(shops).client, ORG, input(), d);
    expect(fine.candidates.map((c) => c.name)).toEqual(["Ours", "Open map"]); // a chain outranks an "other" place
    expect(fine.sources.overtureUnavailable).toBe(false);
  });

  it("our own shops unreadable: the search fails rather than answering with nothing", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_shops: () => ({ data: null, error: { message: "db down" } }) } });
    await expect(searchRepairShops(rec.client, ORG, input(), deps().d)).rejects.toThrow();
  });

  it("FleetPal's codes unavailable: a used-before shop no longer reads as used-before, and the answer says why", async () => {
    const used = shopRow({ miles: 10, display_name: "Used" });
    const unresolved: StoreHistory = { vendorLocationId: used.fleetpal_location_id as string, repairs: 2, lastAt: "2026-10-01T00:00:00Z", systems: [{ system: "unknown", repairs: 2, lastAt: "2026-10-01T00:00:00Z", medianAmount: 500, comebacks: 0 }] };
    const { d } = deps();
    const r = await searchRepairShops(world([used]).client, ORG, input(), { ...d, readUsedBefore: async () => ({ stores: [unresolved], codesUnavailable: true }) });
    expect(r.sources.repairCodesUnavailable).toBe(true);
    expect(r.candidates[0]).toMatchObject({ name: "Used", group: "call_first" });
    expect(r.candidates[0]!.reasons.map((x) => x.text)).toContain("Used for other repairs ×2 — call first");
  });

  it("the questions nobody answered are asked, and an unknown hazmat ranks as hazmat", async () => {
    const rec = world([shopRow({ miles: 3, kind: "chain_store" })]);
    const r = await searchRepairShops(rec.client, ORG, input({ canMove: null, load: { hazmat: null, reeferRunning: true } }), deps().d);
    expect(r.questions).toEqual(["can_move", "hazmat", "reefer_running"]);
    expect(r.candidates[0]!.group).toBe("call_first");
    expect(r.candidates[0]!.reasons.map((x) => x.text)).toContain("Ask: hazmat");
    const known = await searchRepairShops(rec.client, ORG, input({ load: { hazmat: false, reeferRunning: false } }), deps().d);
    expect(known.questions).toEqual([]);
    expect(known.candidates[0]!.group).toBe("chain");
  });

  it("an old position is flagged stale past 15 minutes (OFFLINE_BOUND_SECONDS), with its age", async () => {
    const rec = world([]);
    const fresh = await searchRepairShops(rec.client, ORG, input(), deps().d);
    expect(fresh.origin).toMatchObject({ ageMinutes: 2, stale: false });
    const old = await searchRepairShops(rec.client, ORG, input({ position: { ...ORIGIN, at: "2026-12-08T17:20:00Z", source: "samsara_stored" } }), deps().d);
    expect(old.origin).toMatchObject({ ageMinutes: 40, stale: true });
  });
});

describe("licence (D-IRS4, D-IRS5): nothing licensed can reach the order", () => {
  it("the search, its ranking and its wiring import no HERE, Google, TruckDown or Brave reader", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const files = [
      join(here, "shopSearch.ts"),
      join(here, "../../orchestration/repairShopSearch.ts"),
      join(here, "../overture/placeReads.ts"),
      join(here, "../../../../../packages/shared/src/roadRepair/rank.ts"),
      join(here, "../../../../../packages/shared/src/roadRepair/rankModel.ts"),
    ];
    for (const f of files) {
      const imports = [...readFileSync(f, "utf8").matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
      expect(imports.filter((i) => /here|google|truckdown|brave|places/i.test(i)), f).toEqual([]);
    }
  });
});
