import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { buildRepairShops, type ChainStationInput, type RepairStoreInput } from "./shopBuilder.js";

/**
 * The shop builder (REPAIR-SEARCH-PLAN RS2b). 0673's matrix proves the database keeps a staff pin and
 * refuses a coordinate without its precision; this proves what the builder decides before it writes:
 * which rung places each store, that an address goes to the geocoder ONCE, that a geocoder outage is
 * not recorded as "no match", and that an unchanged shop is not written at all.
 */

const ORG = "11111111-1111-1111-1111-111111111111";

const store = (over: Partial<RepairStoreInput> = {}): RepairStoreInput => ({
  fleetpalId: "KniMelr1", vendorName: "KNI Truck Repair", name: "KNI Truck Repair", phone: "(708) 555-0101",
  street: "2101 W Lake St", city: "Melrose Park", state: "IL", zip: "60160", archivedAt: null, ...over,
});
const loves = store({ fleetpalId: "LovGulf1", vendorName: "Love's", name: "Love's 0595 Gulfport", phone: "228-555-0100", street: "9351 Canal Rd", city: "Gulfport", state: "MS", zip: "39503" });
const stations = new Map<string, ChainStationInput>([["loves:595", { id: "st-595", lat: 30.43, lng: -89.09, exact: true }]]);

function recorder(existing: Record<string, unknown>[] = []) {
  return createSupabaseRecorder({
    tables: { repair_shops: () => ({ data: existing, error: null }) },
    rpc: (_fn: string, args: unknown) => ({ data: (args as { p_rows: unknown[] }).p_rows.length, error: null }),
  });
}
const written = (rec: ReturnType<typeof recorder>) =>
  rec.rpcs().filter((c) => c.fn === "sync_repair_shops_from_fleetpal").flatMap((c) => (c.args as { p_rows: Record<string, unknown>[] }).p_rows);

describe("placing each store on the ladder", () => {
  it("a Love's store is placed exactly by its number and never goes to the geocoder", async () => {
    const sent: string[] = [];
    const rec = recorder();
    const r = await buildRepairShops(rec.client, ORG, {
      readLocations: async () => [loves],
      readChainStations: async () => stations,
      geocode: async (a) => { sent.push(...a.map((x) => x.id)); return new Map(); },
    });
    expect(sent).toEqual([]);
    expect(written(rec)[0]).toMatchObject({
      fleetpal_location_id: "LovGulf1", kind: "chain_store", lat: 30.43, lng: -89.09,
      location_precision: "exact", location_source: "fuel_station", fuel_station_id: "st-595", phone_e164: "+12285550100",
    });
    expect(r.placed.fuel_station).toBe(1);
  });

  it("an independent shop goes to the geocoder; an EXACT match is approximate (S3)", async () => {
    const rec = recorder();
    await buildRepairShops(rec.client, ORG, {
      readLocations: async () => [store()],
      readChainStations: async () => stations,
      geocode: async () => new Map([["KniMelr1", { lat: 41.886, lng: -87.851, exact: true }]]),
    });
    expect(written(rec)[0]).toMatchObject({
      location_precision: "approximate", location_source: "census_exact", geocoded_address: "2101 w lake st|melrose park|il|60160", kind: "shop",
    });
  });

  it("no match → no coordinates, but the memo moves so the address is not sent again", async () => {
    const rec = recorder();
    const r = await buildRepairShops(rec.client, ORG, {
      readLocations: async () => [store()],
      readChainStations: async () => stations,
      geocode: async () => new Map(),
    });
    expect(written(rec)[0]).toMatchObject({ lat: null, lng: null, location_precision: null, geocoded_address: "2101 w lake st|melrose park|il|60160" });
    expect(r.placed.none).toBe(1);
  });
});

describe("the geocoder memo", () => {
  const held = {
    fleetpal_location_id: "KniMelr1", display_name: "KNI Truck Repair", kind: "shop", phone_e164: "+17085550101",
    street: "2101 W Lake St", city: "Melrose Park", region: "IL", zip: "60160", lat: 41.886, lng: -87.851,
    location_precision: "approximate", location_source: "census_exact", geocoded_address: "2101 w lake st|melrose park|il|60160",
    fuel_station_id: null, fleetpal_archived_at: null,
  };

  it("⚠ an address already sent is never sent again — and an unchanged shop is not written at all", async () => {
    const sent: string[] = [];
    const rec = recorder([held]);
    const r = await buildRepairShops(rec.client, ORG, {
      readLocations: async () => [store()],
      readChainStations: async () => stations,
      geocode: async (a) => { sent.push(...a.map((x) => x.id)); return new Map(); },
    });
    expect(sent).toEqual([]);
    expect(r.written).toBe(0);
    expect(written(rec)).toEqual([]);
  });

  it("a changed address is sent again", async () => {
    const sent: string[] = [];
    const rec = recorder([held]);
    await buildRepairShops(rec.client, ORG, {
      readLocations: async () => [store({ street: "2105 W Lake St" })],
      readChainStations: async () => stations,
      geocode: async (a) => { sent.push(...a.map((x) => x.id)); return new Map(); },
    });
    expect(sent).toEqual(["KniMelr1"]);
  });

  it("⚠ a geocoder OUTAGE moves no memo and is reported — the address is tried again next run", async () => {
    const rec = recorder();
    const r = await buildRepairShops(rec.client, ORG, {
      readLocations: async () => [store()],
      readChainStations: async () => stations,
      geocode: async () => { throw new Error("census geocoder answered 503"); },
    });
    expect(r.geocodeError).toContain("503");
    expect(written(rec)[0]).toMatchObject({ geocoded_address: null, lat: null });
  });

  it("a renamed shop is written even though its location did not change", async () => {
    const rec = recorder([held]);
    await buildRepairShops(rec.client, ORG, {
      readLocations: async () => [store({ name: "KNI Truck & Trailer Repair" })],
      readChainStations: async () => stations,
      geocode: async () => new Map(),
    });
    expect(written(rec)).toHaveLength(1);
    expect(written(rec)[0]).toMatchObject({ display_name: "KNI Truck & Trailer Repair", location_source: "census_exact", lat: 41.886 });
  });

  it("a staff-pinned shop whose FleetPal record did not change is not rewritten", async () => {
    const rec = recorder([{ ...held, lat: 41.8861, lng: -87.8512, location_precision: "exact", location_source: "staff" }]);
    await buildRepairShops(rec.client, ORG, {
      readLocations: async () => [store()],
      readChainStations: async () => stations,
      geocode: async () => new Map(),
    });
    expect(written(rec)).toEqual([]);
  });
});

it("reads and writes for the org it was given — the service role bypasses RLS", async () => {
  const rec = recorder();
  await buildRepairShops(rec.client, ORG, {
    readLocations: async () => [store(), loves],
    readChainStations: async () => stations,
    geocode: async () => new Map(),
  });
  expectOrgScoped(rec, ORG);
  expect(rec.rpcs().every((c) => (c.args as { p_org: string }).p_org === ORG)).toBe(true);
});
