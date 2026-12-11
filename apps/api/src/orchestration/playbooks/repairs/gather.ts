// The road worker's research gather (REPAIR-WORKER-PLAN RW-R2, D-RW12): one breakdown case's `RepairsFacts`, read
// once per turn from the modules that own each table — EXISTING readers only, no table named here (D-ARC3):
//   the case and its signals       roadrepair `readBreakdown`
//   unit number, driver, odometer  roster `readFleetIdentities`
//   position                       samsara `readVehiclePositions`
//   hours left                     samsara `readDriverHosClock` (the truck's assigned driver)
//   the load                       loads `readTruckLoadPlans` (ref, next stop) + `readLoadForRoute` (hazmat, reefer,
//                                  left the pickup)
//   the shop's record              fleetpal `readUnitShopRecord` (open orders, open defects, PM)
//   repairs in 90 days             fleetpal `readWorkOrdersOnUnits` + `readComponentCodes` (VMRS)
//   shops near the unit            repair search `findRepairShops` (RS6, RW-R4; `shopsGather.ts`)
// Every reader is org-scoped (the API reads with the service role, which bypasses RLS); the recorder test proves it.
//
// ── WHAT IT CANNOT READ, NAMED (D-RW12, the brief's "assumption-free") ────────────────────────────────────────────
// • A TRAILER's position, driver, hours and load are its hauling truck's: the truck on the load McLeod puts the
//   trailer on (`readTrailersOnLoads`, the pairing TRAILER-LINK D-TL2 trusts; exported under D-RW57). A trailer on no
//   load a truck is hauling has no truck, and those tools say so — never a guess from the GPS pairing, which was
//   stale on 11 of 88 trailers on 2026-12-04.
// • FleetPal's VMRS codes are read live (`readComponentCodes`, the org's key); an outage or no connection leaves the
//   orders with `codesKnown: false`, and the tool says so.
// • A source that throws is that tool's "not known", never the turn's failure: one dead feed must not blind the rest.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { BreakdownDetail, DispatchBoardHos, RepairsChosenShopFact, RepairsCodeFact, RepairsFacts, RepairsShopsFact } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { readComponentCodes, readComponentSearch, readUnitShopRecord, readWorkOrdersOnUnits } from "../../../modules/fleetpal/index.js";
import { readLoadForRoute, readTrailersOnLoads, readTruckLoadPlans } from "../../../modules/loads/index.js";
import { readBreakdown, readRepairShopPlace, type ShopSearchInput, type ShopSearchResult } from "../../../modules/roadrepair/index.js";
import { readFleetIdentities } from "../../../modules/roster/index.js";
import { readDriverHosClock, readVehiclePositions } from "../../../modules/samsara/index.js";
import { findRepairShops } from "../../repairShopSearch.js";
import { shopSearchInputOf, shopsFactOf } from "./shopsGather.js";

/** How far back the repair history is read: the longest window the tool counts (`REPAIRS_HISTORY_DAYS`). */
const HISTORY_MS = 90 * 86_400_000;
const NO_HAULING_TRUCK = "the trailer is on no load a truck is hauling in McLeod, so there is no truck whose position, driver, hours and load are the trailer's";

export interface RepairsGatherDeps {
  readCase(orgId: string, breakdownId: string): Promise<BreakdownDetail | null>;
  /** The truck hauling the trailer now (McLeod's load), or null when it is on none. */
  readHaulingTruck(orgId: string, trailerId: string): Promise<string | null>;
  readTruck(orgId: string, vehicleId: string): Promise<{ unitNumber: string; driver: { id: string; name: string } | null; odometerMiles: number | null } | null>;
  readPosition(orgId: string, vehicleId: string): Promise<{ lat: number; lng: number; place: string | null; speedMph: number | null; engine: string | null; sampledAt: string } | null>;
  readHos(orgId: string, driverId: string): Promise<{ linked: boolean; hos: DispatchBoardHos | null }>;
  readLoad(orgId: string, vehicleId: string): Promise<Extract<RepairsFacts["load"], { ref: string | null }> | null>;
  readShop(orgId: string, unit: RepairsFacts["unit"], odometerMiles: number | null, now: Date): Promise<RepairsFacts["shop"]>;
  readRepairs(orgId: string, unit: RepairsFacts["unit"], now: Date): Promise<RepairsFacts["repairs"]>;
  /** RW-R3b: FleetPal's components matching `text`, live (lane F's `readComponentSearch`); null = no FleetPal key. */
  searchComponents(orgId: string, text: string): Promise<Array<{ id: string; code: string; description: string }> | null>;
  /** RW-R4: repair search's ranked shops (RS6, `orchestration/repairShopSearch.ts`), asked per `shopsGather.ts`. */
  searchShops(orgId: string, input: ShopSearchInput): Promise<ShopSearchResult>;
  /** RW-R4 (D-RW78): the chosen shop as the driver is told it (`readRepairShopPlace`); null = not this org's shop. */
  readShopPlace(orgId: string, shopId: string): Promise<{ shopId: string; name: string; where: string; phoneE164: string | null } | null>;
}

/** How many of the case's own phrases are searched, and how many components are offered in all (FleetPal pages 25). */
const COMPONENT_QUERIES_MAX = 3;
const COMPONENT_CHOICES_MAX = 25;
const COMPONENT_QUERY_MAX_CHARS = 80;

/**
 * RW-R3b: what FleetPal's component search is asked with — the case's OWN words, never the model's: each DVIR
 * defect's text, each standard fault code's description (a maker-specific code has none to search with), and "tire"
 * for a tire hand-off. Newest signal first, at most three phrases.
 */
export function componentQueries(c: BreakdownDetail): string[] {
  const out: string[] = [];
  for (const e of [...c.events].reverse()) {
    if (e.kind !== "opened" && e.kind !== "signal") continue;
    const facts = (e.payload as { signal?: { facts?: Record<string, unknown> } }).signal?.facts ?? {};
    if (typeof facts.defect === "string") out.push(facts.defect);
    for (const code of Array.isArray(facts.codes) ? (facts.codes as RepairsCodeFact[]) : []) if (!code.makerSpecific && code.description) out.push(code.description);
    if (typeof facts.kind === "string" && facts.kind.includes("tire")) out.push("tire");
  }
  const clean = out.map((q) => q.trim().replace(/\s+/g, " ").slice(0, COMPONENT_QUERY_MAX_CHARS)).filter((q) => q.length >= 2);
  return [...new Set(clean)].slice(0, COMPONENT_QUERIES_MAX);
}

async function readComponents(d: RepairsGatherDeps, orgId: string, c: BreakdownDetail): Promise<NonNullable<RepairsFacts["components"]>> {
  const searched = componentQueries(c);
  if (searched.length === 0) return { unknownWhy: "the case carries no words to search FleetPal's components with (a maker-specific code needs a scan first)" };
  const choices = new Map<string, { id: string; code: string; description: string }>();
  for (const q of searched) {
    const found = await d.searchComponents(orgId, q);
    if (found === null) return { unknownWhy: "this company has no FleetPal key switched on, so FleetPal's components cannot be searched" };
    for (const x of found) if (choices.size < COMPONENT_CHOICES_MAX && !choices.has(x.id)) choices.set(x.id, { id: x.id, code: x.code, description: x.description });
  }
  return { searched, choices: [...choices.values()] };
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
async function orUnknown<T>(what: string, run: () => Promise<T | { unknownWhy: string }>): Promise<T | { unknownWhy: string }> {
  try {
    return await run();
  } catch (e) {
    return { unknownWhy: `the ${what} could not be read just now (${why(e)})` };
  }
}

/** The fault codes each `opened`/`signal` event carried (repairsSignals' `facts.codes`), newest first. */
function codesOf(c: BreakdownDetail): RepairsFacts["codes"] {
  const out: RepairsFacts["codes"] = [];
  for (const e of [...c.events].reverse()) {
    if (e.kind !== "opened" && e.kind !== "signal") continue;
    const signal = (e.payload as { signal?: { at?: string; facts?: { codes?: RepairsCodeFact[]; codesOmitted?: number } } }).signal;
    const codes = signal?.facts?.codes;
    if (!Array.isArray(codes) || codes.length === 0) continue;
    out.push({ at: signal?.at ?? e.at, codes, codesOmitted: signal?.facts?.codesOmitted ?? 0 });
  }
  return out;
}

const minutes = (ms: number | null): number | null => (ms === null ? null : Math.floor(ms / 60_000));

/** The case's facts, or null when the case is not this org's. */
export async function gatherRepairsFacts(d: RepairsGatherDeps, orgId: string, breakdownId: string, now: Date): Promise<RepairsFacts | null> {
  const c = await d.readCase(orgId, breakdownId);
  if (!c) return null;
  const unitId = c.unitKind === "truck" ? c.vehicleId : c.trailerId;
  if (!unitId) return null;
  // The truck whose position, driver, hours and load these are: the unit itself, or the trailer's hauling truck.
  let truckId: string | null = unitId;
  let noTruck = NO_HAULING_TRUCK;
  if (c.unitKind === "trailer") {
    truckId = await d.readHaulingTruck(orgId, unitId).catch((e: unknown) => ((noTruck = `the truck hauling the trailer could not be read just now (${why(e)})`), null));
  }
  const truck = truckId ? await d.readTruck(orgId, truckId).catch(() => null) : null;
  const unit: RepairsFacts["unit"] = {
    kind: c.unitKind, id: unitId, unitNumber: c.unitKind === "truck" ? (truck?.unitNumber ?? null) : null, driverId: truck?.driver?.id ?? null,
    haulingTruck: c.unitKind === "trailer" && truckId ? { id: truckId, unitNumber: truck?.unitNumber ?? null } : null,
  };

  const onTruck = async <T>(what: string, run: (vehicleId: string) => Promise<T | { unknownWhy: string }>): Promise<T | { unknownWhy: string }> =>
    truckId ? orUnknown(what, () => run(truckId)) : { unknownWhy: noTruck };

  const [position, hos, load, shop, repairs] = await Promise.all([
    onTruck("position", async (v) => (await d.readPosition(orgId, v)) ?? { unknownWhy: "the truck has no position on record" }),
    onTruck("driver's hours", async () => {
      if (!truck?.driver) return { unknownWhy: "no driver is assigned to the truck on the roster" };
      const r = await d.readHos(orgId, truck.driver.id);
      if (!r.linked) return { unknownWhy: "the assigned driver has no Samsara id, so there is no hours clock" };
      if (!r.hos) return { unknownWhy: "the assigned driver has no hours clock on record" };
      return {
        driverName: truck.driver.name, status: r.hos.status, driveLeftMin: minutes(r.hos.driveRemainingMs),
        shiftLeftMin: minutes(r.hos.shiftRemainingMs), cycleLeftMin: minutes(r.hos.cycleRemainingMs), fetchedAt: r.hos.fetchedAt,
      };
    }),
    onTruck("load", async (v) => (await d.readLoad(orgId, v)) ?? { unknownWhy: "the truck is on no load in McLeod" }),
    orUnknown("shop record", () => d.readShop(orgId, unit, truck?.odometerMiles ?? null, now)),
    orUnknown("repair history", () => d.readRepairs(orgId, unit, now)),
  ]);
  // RW-R4 (D-RW78): on a chosen shop the turn tells the driver where to go — the chosen shop is read, and neither the
  // component search nor the shop search runs again (their answer was acted on; a second search costs and says nothing).
  if (c.status === "shop_chosen") {
    const chosenShop: RepairsChosenShopFact = c.chosenShopId
      ? await orUnknown("chosen shop", async () => (await d.readShopPlace(orgId, c.chosenShopId!)) ?? { unknownWhy: "the chosen shop is not on this company's list" })
      : { unknownWhy: "no shop is chosen on this case" };
    return { gatheredAt: now.toISOString(), unit, codes: codesOf(c), position, hos, load, shop, repairs, chosenShop };
  }
  const components = await orUnknown("FleetPal component search", () => readComponents(d, orgId, c));
  // After the reads above: the search needs this turn's position and load (`shopsGather.ts`).
  const asked = shopSearchInputOf(c, unit, position, load, now);
  const shops: RepairsShopsFact =
    "unknownWhy" in asked ? asked : await orUnknown("shop search", async () => shopsFactOf(await d.searchShops(orgId, asked.input), asked.chipFrom));
  return { gatheredAt: now.toISOString(), unit, codes: codesOf(c), position, hos, load, shop, repairs, components, shops };
}

/** The real readers. `env` is for FleetPal's live VMRS codes (`readComponentCodes`). */
export function repairsGatherReaders(admin: SupabaseClient, env: Env): RepairsGatherDeps {
  return {
    readCase: (orgId, id) => readBreakdown(admin, orgId, id),
    // Fleet-wide, as the dispatch board reads it; one trailer per truck, the map's rule (`readTrailersOnLoads`).
    readHaulingTruck: async (orgId, trailerId) => (await readTrailersOnLoads(admin, orgId)).find((t) => t.trailerId === trailerId)?.vehicleId ?? null,
    readTruck: async (orgId, vehicleId) => {
      const t = (await readFleetIdentities(admin, orgId)).byVehicleId.get(vehicleId);
      return t ? { unitNumber: t.unitNumber, driver: t.driver, odometerMiles: t.odometerMiles } : null;
    },
    readPosition: async (orgId, vehicleId) => {
      const p = (await readVehiclePositions(admin, orgId)).rows.find((r) => r.vehicle_id === vehicleId);
      return p ? { lat: p.lat, lng: p.lng, place: p.formatted_location, speedMph: p.speed_mph, engine: p.engine_state, sampledAt: p.sampled_at } : null;
    },
    readHos: (orgId, driverId) => readDriverHosClock(admin, orgId, driverId),
    readLoad: async (orgId, vehicleId) => {
      const current = (await readTruckLoadPlans(admin, orgId)).byVehicleId.get(vehicleId)?.current;
      if (!current) return null;
      const route = await readLoadForRoute(admin, orgId, current.loadId);
      if (!route) return null;
      const n = current.nextStop;
      return {
        ref: current.ref, reefer: route.trailerIsReefer, hazmat: route.hazmat, leftFirstStopAt: route.departedAt,
        nextStop: n ? { name: n.name, city: n.city, state: n.state, appointmentStart: n.appointmentStart, appointmentEnd: n.appointmentEnd } : null,
      };
    },
    readShop: async (orgId, unit, odometerMiles, now) => {
      const r = await readUnitShopRecord(admin, orgId, unit.kind === "truck" ? "tractor" : "trailer", unit.id, odometerMiles, now);
      if (r.fleetpal.unitIds.length === 0) return { unknownWhy: "FleetPal holds no unit matched to this one" };
      return {
        openWorkOrders: r.openWorkOrders.map((o) => ({ reference: o.referenceNumber, description: o.description, priority: o.priority, openedAt: o.openedAt })),
        openDefects: r.openDefects.map((x) => ({ name: x.name, description: x.description, driverComment: x.driverComment, detectedAt: x.detectedAt })),
        pm: r.pm.schedules.map((s) => ({ name: s.name, verdict: s.verdict, lastDone: s.lastDone })),
        odometerMiles: r.pm.odometerMiles,
      };
    },
    // RW-R3b: lane F's live search with the org's own key, one attempt on a short deadline (never stored, D-FP8).
    searchComponents: (orgId, text) => readComponentSearch(admin, env, orgId, text),
    searchShops: (orgId, input) => findRepairShops(admin, env, orgId, input),
    readShopPlace: (orgId, shopId) => readRepairShopPlace(admin, orgId, shopId),
    readRepairs: async (orgId, unit, now) => {
      const ids = unit.kind === "truck" ? { vehicleIds: [unit.id], trailerIds: [] } : { vehicleIds: [], trailerIds: [unit.id] };
      const wo = await readWorkOrdersOnUnits(admin, orgId, ids, new Date(now.getTime() - HISTORY_MS).toISOString(), now.toISOString());
      const inFleetpal = unit.kind === "truck" ? wo.vehiclesInFleetpal.has(unit.id) : wo.trailersInFleetpal.has(unit.id);
      if (!inFleetpal) return { unknownWhy: "FleetPal holds no unit matched to this one" };
      let codes: Map<string, string | null> | null = null;
      try {
        codes = await readComponentCodes(admin, env, orgId, [...new Set(wo.orders.flatMap((o) => o.jobComponents))]);
      } catch {
        codes = null;
      }
      return {
        codesKnown: codes !== null,
        orders: wo.orders.map((o) => ({
          openedAt: o.openedAt, completedAt: o.completedAt, jobNames: o.jobs,
          vmrs: o.jobComponents.map((id) => codes?.get(id) ?? null),
        })),
      };
    },
  };
}
