import { describe, expect, it } from "vitest";
import type { BreakdownDetail } from "@silvicom/shared";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import type { ShopSearchInput, ShopSearchResult } from "../../../modules/roadrepair/index.js";
import { componentQueries, gatherRepairsFacts, repairsGatherReaders, type RepairsGatherDeps } from "./gather.js";

// RW-R2 (D-RW12): one case's research facts, read from the owners' existing readers. What this pins: a truck's
// facts come from its own readers, a trailer's truck-bound facts are its HAULING truck's (McLeod's load, D-RW57) or
// say "not known" when it is on none, a reader that throws is that tool's "not known" and never the turn's failure, and every query the
// real readers make is the org's own. Synthetic ids only.

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const CASE = "33333333-4444-4555-8666-777777777777";
const TRUCK = "22222222-3333-4444-8555-666666666666";
const TRAILER = "44444444-5555-4666-8777-888888888888";
const NOW = new Date("2026-12-08T18:00:00.000Z");
const code = { module: 0, moduleName: "Engine #1", spn: 520192, fmi: 31, description: null, fmiDescription: null, makerSpecific: true };

const theCase = (over: Partial<BreakdownDetail> = {}): BreakdownDetail => ({
  id: CASE, unitKind: "truck", vehicleId: TRUCK, trailerId: null, status: "open", openedFrom: "stop_lamp", openedByPolicy: "policy:repairs",
  problemChips: [], problemNote: null, canMove: null, loaded: null, hazmat: null, reeferRunning: null, origin: null, chosenShopId: null,
  fleetpalWorkOrderId: null, closeReason: null, closedAt: null, version: 1, createdAt: "2026-12-08T17:00:00.000Z", updatedAt: "2026-12-08T17:30:00.000Z",
  events: [
    { id: "e1", kind: "opened", fromStatus: null, toStatus: "open", actorId: null, policy: "policy:repairs", at: "2026-12-08T17:00:00.000Z",
      payload: { opened_from: "stop_lamp", signal: { source_kind: "samsara_warning", source_id: "w-1", at: "2026-12-08T16:58:00.000Z", facts: { codes: [code] } } } },
    { id: "e2", kind: "signal", fromStatus: "open", toStatus: "open", actorId: null, policy: "policy:repairs", at: "2026-12-08T17:30:00.000Z",
      payload: { opened_from: "dvir", signal: { source_kind: "samsara_warning", source_id: "w-2", facts: {} } } },
  ],
  ...over,
});

// RW-R4: repair search's answer, as `findRepairShops` gives it, for whatever the gather asked.
const searchResult = (input: ShopSearchInput): ShopSearchResult => ({
  chip: input.chip, unit: input.unit, origin: { ...input.position, ageMinutes: 0, stale: false }, radiusMiles: 25, widest: false,
  candidates: [{ rank: 1, group: "used_before", earnedGroup: "used_before", shopId: "shop-1", overtureId: null, fleetpalLocationId: "fp-1", name: "Loves", kinds: ["shop"],
    phoneE164: null, address: { street: null, city: null, region: null, zip: null }, lat: 0, lng: 0, precision: "exact", distanceMiles: 3.14159,
    reasons: [{ code: "used", text: "Used before" }, { code: "a", text: "A" }, { code: "b", text: "B" }, { code: "c", text: "C" }], facts: [] }],
  questions: [], excluded: { blocked: 0, closed: 0, cannotDo: 0, cannotReach: 0, unsupported: 0 },
  sources: { overtureRelease: null, overtureAsOf: null, overtureUnavailable: false, repairCodesUnavailable: false },
});

function fake(over: Partial<RepairsGatherDeps> = {}): RepairsGatherDeps {
  return {
    readCase: async () => theCase(),
    searchComponents: async () => [],
    searchShops: async (_o, input) => searchResult(input),
    readShopPlace: async (_o, shopId) => ({ shopId, name: "Loves", where: "Loves, 100 Main St, Joliet, IL 60431", phoneE164: null }),
    readHaulingTruck: async () => null,
    readTruck: async () => ({ unitNumber: "101", driver: { id: "drv-1", name: "A. Driver" }, odometerMiles: 412000 }),
    readPosition: async () => ({ lat: 41.5, lng: -88.1, place: "Joliet, IL", speedMph: 0, engine: "Off", sampledAt: "2026-12-08T17:59:30.000Z" }),
    readHos: async () => ({ linked: true, hos: { status: "onDuty", driveRemainingMs: 18_000_000, shiftRemainingMs: 25_200_000, cycleRemainingMs: null, breakRemainingMs: null, fetchedAt: "2026-12-08T17:55:00.000Z" } }),
    readLoad: async () => ({ ref: "L-1", reefer: true, hazmat: false, leftFirstStopAt: "2026-12-08T09:00:00.000Z", nextStop: null }),
    readShop: async () => ({ openWorkOrders: [], openDefects: [], pm: [], odometerMiles: 412000 }),
    readRepairs: async () => ({ orders: [], codesKnown: true }),
    ...over,
  };
}

describe("repairs research gather (RW-R2)", () => {
  it("a truck's case: its codes from the signals that carried them, and each source from its own reader", async () => {
    const f = (await gatherRepairsFacts(fake(), ORG, CASE, NOW))!;
    expect(f.unit).toEqual({ kind: "truck", id: TRUCK, unitNumber: "101", driverId: "drv-1", haulingTruck: null });
    expect(f.codes).toEqual([{ at: "2026-12-08T16:58:00.000Z", codes: [code], codesOmitted: 0 }]);
    expect(f.hos).toMatchObject({ driverName: "A. Driver", driveLeftMin: 300, shiftLeftMin: 420, cycleLeftMin: null });
    expect(f.load).toMatchObject({ ref: "L-1", reefer: true });
    expect(f.gatheredAt).toBe(NOW.toISOString());
  });

  it("⚠ a trailer's position, driver, hours and load are its HAULING truck's — McLeod's load, never a GPS pairing", async () => {
    const asked: string[] = [];
    const d = fake({
      readCase: async () => theCase({ unitKind: "trailer", vehicleId: null, trailerId: TRAILER }),
      readHaulingTruck: async (_o, trailerId) => (asked.push(`hauler:${trailerId}`), TRUCK),
      readTruck: async (_o, v) => (asked.push(`truck:${v}`), { unitNumber: "101", driver: { id: "drv-1", name: "A. Driver" }, odometerMiles: 412000 }),
      readPosition: async (_o, v) => (asked.push(`position:${v}`), { lat: 41.5, lng: -88.1, place: null, speedMph: 0, engine: "Off", sampledAt: "2026-12-08T17:59:30.000Z" }),
    });
    const f = (await gatherRepairsFacts(d, ORG, CASE, NOW))!;
    expect(f.unit).toEqual({ kind: "trailer", id: TRAILER, unitNumber: null, driverId: "drv-1", haulingTruck: { id: TRUCK, unitNumber: "101" } });
    expect(asked).toEqual(expect.arrayContaining([`hauler:${TRAILER}`, `truck:${TRUCK}`, `position:${TRUCK}`]));
    expect(f.position).toMatchObject({ lat: 41.5 });
    expect(f.hos).toMatchObject({ driverName: "A. Driver" });
    expect(f.load).toMatchObject({ ref: "L-1" });
  });

  it("⚠ a trailer on no load a truck is hauling: position, hours and load say so, no truck reader is asked, no driver", async () => {
    const asked: string[] = [];
    const d = fake({
      readCase: async () => theCase({ unitKind: "trailer", vehicleId: null, trailerId: TRAILER }),
      readTruck: async () => { asked.push("truck"); return null; },
      readPosition: async () => { asked.push("position"); return null; },
      readHos: async () => { asked.push("hos"); return { linked: false, hos: null }; },
      readLoad: async () => { asked.push("load"); return null; },
    });
    const f = (await gatherRepairsFacts(d, ORG, CASE, NOW))!;
    for (const k of ["position", "hos", "load"] as const) expect(f[k]).toMatchObject({ unknownWhy: expect.stringContaining("on no load a truck is hauling") });
    expect(asked).toEqual([]);
    expect(f.unit).toEqual({ kind: "trailer", id: TRAILER, unitNumber: null, driverId: null, haulingTruck: null });
    const failed = (await gatherRepairsFacts(fake({ readCase: d.readCase, readHaulingTruck: async () => { throw new Error("timeout"); } }), ORG, CASE, NOW))!;
    expect(failed.position).toEqual({ unknownWhy: "the truck hauling the trailer could not be read just now (timeout)" });
  });

  it("each missing source names why: no driver, a driver with no Samsara id, no position, no load", async () => {
    expect((await gatherRepairsFacts(fake({ readTruck: async () => ({ unitNumber: "101", driver: null, odometerMiles: null }) }), ORG, CASE, NOW))!.hos)
      .toEqual({ unknownWhy: "no driver is assigned to the truck on the roster" });
    expect((await gatherRepairsFacts(fake({ readHos: async () => ({ linked: false, hos: null }) }), ORG, CASE, NOW))!.hos)
      .toEqual({ unknownWhy: "the assigned driver has no Samsara id, so there is no hours clock" });
    expect((await gatherRepairsFacts(fake({ readPosition: async () => null }), ORG, CASE, NOW))!.position).toEqual({ unknownWhy: "the truck has no position on record" });
    expect((await gatherRepairsFacts(fake({ readLoad: async () => null }), ORG, CASE, NOW))!.load).toEqual({ unknownWhy: "the truck is on no load in McLeod" });
  });

  it("⚠ a reader that throws is that tool's 'not known', and the rest of the turn's facts still arrive", async () => {
    const f = (await gatherRepairsFacts(fake({ readShop: async () => { throw new Error("statement timeout"); } }), ORG, CASE, NOW))!;
    expect(f.shop).toEqual({ unknownWhy: "the shop record could not be read just now (statement timeout)" });
    expect(f.position).toMatchObject({ lat: 41.5 });
  });

  it("a case that is not this org's gathers nothing", async () => {
    expect(await gatherRepairsFacts(fake({ readCase: async () => null }), ORG, CASE, NOW)).toBeNull();
  });

  it("the real readers: every query is the org's own, and an unmatched FleetPal unit says so", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        breakdowns: [{ id: CASE, org_id: ORG, unit_kind: "truck", vehicle_id: TRUCK, trailer_id: null, status: "open", opened_from: "stop_lamp", opened_by_policy: "policy:repairs",
          problem_chips: [], problem_note: null, can_move: null, loaded: null, hazmat: null, reefer_running: null, origin_lat: null, origin_lng: null, origin_source: null, origin_at: null,
          chosen_shop_id: null, fleetpal_work_order_id: null, close_reason: null, closed_at: null, version: 1, created_at: "2026-12-08T17:00:00Z", updated_at: "2026-12-08T17:00:00Z" }],
        breakdown_events: [{ id: "e1", org_id: ORG, breakdown_id: CASE, kind: "opened", from_status: null, to_status: "open", actor_id: null, policy: "policy:repairs",
          payload: { opened_from: "stop_lamp", signal: { source_kind: "samsara_warning", source_id: "w-1", facts: { codes: [code] } } }, created_at: "2026-12-08T17:00:00Z" }],
      },
      rpc: {},
    });
    const deps = repairsGatherReaders(rec.client, loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
    const f = (await gatherRepairsFacts(deps, ORG, CASE, NOW))!;
    expect(f.codes).toHaveLength(1);
    // Each real reader ran and answered empty — none threw into "could not be read", which would hide a broken read.
    expect(f.position).toEqual({ unknownWhy: "the truck has no position on record" });
    expect(f.hos).toEqual({ unknownWhy: "no driver is assigned to the truck on the roster" });
    expect(f.load).toEqual({ unknownWhy: "the truck is on no load in McLeod" });
    expect(f.shop).toEqual({ unknownWhy: "FleetPal holds no unit matched to this one" });
    expect(f.repairs).toEqual({ unknownWhy: "FleetPal holds no unit matched to this one" });
    // `organizations` is read by its own id (the org), not `org_id`.
    expectOrgScoped(rec, ORG, { exempt: ["organizations"] });
  });

  it("RW-R3b: FleetPal's components are searched with the case's OWN words, merged by id; no key or no words say so", async () => {
    const asked: string[] = [];
    const dvirCase = () => ({ ...theCase(), events: [{ id: "e1", kind: "opened", fromStatus: null, toStatus: "open", actorId: null, policy: "policy:repairs", at: "2026-12-08T17:00:00.000Z",
      payload: { opened_from: "dvir", signal: { facts: { defect: "  Air   leak at gladhands " } } } }] }) as never;
    const f = (await gatherRepairsFacts(fake({ readCase: async () => dvirCase(), searchComponents: async (_o, q) => { asked.push(q); return [{ id: "c-1", code: "013", description: "Air brake hose" }]; } }), ORG, CASE, NOW))!;
    expect(asked).toEqual(["Air leak at gladhands"]);
    expect(f.components).toEqual({ searched: ["Air leak at gladhands"], choices: [{ id: "c-1", code: "013", description: "Air brake hose" }] });
    const noKey = (await gatherRepairsFacts(fake({ readCase: async () => dvirCase(), searchComponents: async () => null }), ORG, CASE, NOW))!;
    expect(noKey.components).toMatchObject({ unknownWhy: expect.stringContaining("no FleetPal key") });
    const down = (await gatherRepairsFacts(fake({ readCase: async () => dvirCase(), searchComponents: async () => { throw new Error("503"); } }), ORG, CASE, NOW))!;
    expect(down.components).toMatchObject({ unknownWhy: expect.stringContaining("could not be read just now (503)") });
    expect(componentQueries({ ...theCase(), events: [] } as never)).toEqual([]);
  });

  it("RW-R4: shops are searched at this turn's position for the case's problem; the list keeps what a pick needs", async () => {
    const asked: ShopSearchInput[] = [];
    const f = (await gatherRepairsFacts(fake({ readCase: async () => theCase({ problemChips: ["tire"], canMove: false }), searchShops: async (_o, i) => (asked.push(i), searchResult(i)) }), ORG, CASE, NOW))!;
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ chip: "tire", canMove: false, unit: { kind: "truck", id: TRUCK } });
    expect(f.shops).toMatchObject({ chip: "tire", chipFrom: "case", candidates: [{ shopId: "shop-1", fleetpalLocationId: "fp-1", reasons: ["Used before", "A", "B"] }] });
  });

  it("RW-R4: no position and no located case searches nothing and says so; a failed search is not known, never the turn's failure", async () => {
    let calls = 0;
    const none = (await gatherRepairsFacts(fake({ readPosition: async () => null, searchShops: async (_o, i) => (calls++, searchResult(i)) }), ORG, CASE, NOW))!;
    expect(calls).toBe(0);
    expect(none.shops).toMatchObject({ unknownWhy: expect.stringContaining("where the unit is is not known") });
    const down = (await gatherRepairsFacts(fake({ searchShops: async () => { throw new Error("timeout"); } }), ORG, CASE, NOW))!;
    expect(down.shops).toMatchObject({ unknownWhy: expect.stringContaining("shop search could not be read just now (timeout)") });
  });

  it("RW-R4 (D-RW78): a chosen shop's case reads the chosen shop for the driver, and searches neither components nor shops", async () => {
    let searches = 0;
    const counted = { searchShops: async (_o: string, i: ShopSearchInput) => (searches++, searchResult(i)), searchComponents: async () => (searches++, []) };
    const f = (await gatherRepairsFacts(fake({ ...counted, readCase: async () => theCase({ status: "shop_chosen", chosenShopId: "shop-1" }) }), ORG, CASE, NOW))!;
    expect(searches).toBe(0);
    expect(f.chosenShop).toEqual({ shopId: "shop-1", name: "Loves", where: "Loves, 100 Main St, Joliet, IL 60431", phoneE164: null });
    expect(f.shops).toBeUndefined();
    const gone = (await gatherRepairsFacts(fake({ readShopPlace: async () => null, readCase: async () => theCase({ status: "shop_chosen", chosenShopId: "shop-9" }) }), ORG, CASE, NOW))!;
    expect(gone.chosenShop).toMatchObject({ unknownWhy: expect.stringContaining("not on this company's list") });
  });
});
