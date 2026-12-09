/**
 * Smart-fueling orchestrator (Phase 5): dispatcher route → HERE truck route → corridor stations + prices →
 * live truck fuel/HOS state → the pure solver → an enriched, read-only plan. Degrades EXPLICITLY at every
 * missing dependency (no HERE key, no stations, no live telematics) rather than fabricating a plan.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  resolveRouteFuelConfig, effectiveTruckProfile, buildTruckFuelState, planFuelStops, stationsAlongRoute,
  milesFromMeters, resolveEffectivePrice, median, DEFAULT_PRICE_LOOKBACK_HOURS, findFirstBorderCrossingMile, stripStepDistance,
  planPricing,
  type SolverStation, type LatLng, type HazmatClass, type TunnelCategory, type TruckFuelState,
  type PostedQuote, type DiscountRule, type PlanFlag,
} from "@silvicom/shared";
import { stopView, pointAtMile, type PlanStopView, type StationRow } from "./planStopView.js";
export type { PlanStopView } from "./planStopView.js";
import type { Env } from "../../env.js";
import { getOrComputeRoute, type RouteGeometry } from "./routeGeometry.js";
import { breakFuelAdvice } from "@silvicom/shared";
import { HereUnavailableError, NoHereKeyError } from "../../lib/here.js";
import { geocodeAddress } from "./geocode.js";
import { fetchAllPagedIn } from "../../lib/paging.js";
import { loadSamsaraToken } from "../samsara/lib/samsaraToken.js";
import { makeSamsaraFetcher, makeSamsaraHosFetcher } from "../samsara/lib/samsara.js";
import { hereReverseGeocodeState } from "../../lib/hereGeocode.js";
import { readTruckLoadTrailer } from "../loads/index.js";

export interface PlanPoint { lat?: number | null; lng?: number | null; text?: string | null }
export interface PlanRequest {
  vehicleId: string;
  origin: PlanPoint;
  destination: PlanPoint;
  waypoints?: PlanPoint[];
  loadGrossLb?: number | null;
  /** Carrier's trailer/equipment for this load; 'reefer' turns on reefer-fuel modeling. */
  equipmentType?: string | null;
  hazmat?: HazmatClass[];
  tunnelCategory?: TunnelCategory | null;
  /** Route around ALL tunnels (safety for hazmat/oversized loads) — passed straight to HERE. */
  avoidTunnels?: boolean | null;
  /** Readable origin/destination labels (from the form) — stored on the saved plan for the history list. */
  originLabel?: string | null;
  destinationLabel?: string | null;
  /** Manual fuel level (0-100), used only when live telematics is unavailable for the truck. */
  manualFuelPct?: number | null;
  /** Optional manual HOS clocks (hours), used with manualFuelPct when telematics is unavailable. */
  manualHos?: { driveHours?: number | null; breakHours?: number | null; shiftHours?: number | null; cycleHours?: number | null } | null;
}

/** Why live telematics could not drive the plan (drives the UI message + manual-entry fallback). */
export type TelematicsReason = "not_linked" | "not_connected" | "unavailable" | "no_fuel_reading";

/**
 * Locate the route mile at which the truck first crosses INTO an avoided state (e.g. California), so the solver
 * can top the tank off just before the line. Only the "origin outside → destination inside" case qualifies:
 * a route that starts and ends in a border state, or never enters one, gets no border top-off.
 *
 * `borderStates` is the union of avoid-states (California — enter full to dodge pricey fuel) and fuel-before
 * states (Massachusetts — enter full because there's essentially one truck stop). Detection is identical for
 * both: 2 HERE reverse-geocodes to classify the endpoints, then a bounded binary search (~10 calls) to find the
 * crossing — and ONLY when the destination is inside a border state, so ordinary routes pay just the 2-call
 * check. The crossing itself is found by the pure, unit-tested `findFirstBorderCrossingMile` (coarse-scan +
 * refine, no single-crossing assumption, unknown lookups bias the border earlier = safe). Best-effort: any HERE
 * failure degrades to null and the plan proceeds without a pre-border top-off.
 */
async function findBorderTopOffMile(
  env: Env, borderStates: string[], poly: LatLng[], distanceMiles: number, origin: LatLng, destination: LatLng,
): Promise<{ mile: number; state: string } | null> {
  if (borderStates.length === 0 || poly.length < 2 || distanceMiles <= 0) return null;
  const set = new Set(borderStates.map((s) => s.toUpperCase()));
  const inSet = (s: string | null) => s != null && set.has(s.toUpperCase());
  const [originState, destState] = await Promise.all([
    hereReverseGeocodeState(env, origin.lat, origin.lng),
    hereReverseGeocodeState(env, destination.lat, destination.lng),
  ]);
  if (!inSet(destState) || inSet(originState)) return null; // not an outside→inside crossing
  const state = destState!.toUpperCase(); // the border state we're entering (the destination's)

  const classifyAtMile = async (mile: number): Promise<string | null> => {
    const pt = pointAtMile(poly, mile);
    return pt ? hereReverseGeocodeState(env, pt.lat, pt.lng) : null;
  };
  const mile = await findFirstBorderCrossingMile(distanceMiles, inSet, classifyAtMile);
  return mile != null ? { mile, state } : null;
}

export type PlanResultStatus = "ok" | "emergency_used" | "infeasible" | "routing_unavailable" | "no_stations" | "telematics_unavailable" | "error";

export interface PlanResult {
  status: PlanResultStatus;
  message?: string;
  plan?: {
    stops: PlanStopView[];
    totalGallons: number;
    totalCost: number | null;
    /** The same gallons at the posted pump prices, and the contract discount between the two (D-FP5). */
    totalCostAtPump: number | null;
    discountSavings: number | null;
    arrivalFuelPct: number | null;
    reachesDestination: boolean;
    flags: PlanFlag[];
  };
  route?: { distanceMiles: number; durationHours: number; polyline: LatLng[]; directions: { instruction: string; miles: number }[] };
  truck?: ReturnType<typeof truckStateView>;
  breakAdvice?: { breakDueMiles: number | null; breakDueHours: number | null; coincidesStopIndex: number | null; savesMinutes: number };
  /** Set on telematics_unavailable: why, so the UI can prompt for manual fuel entry. */
  telematicsReason?: TelematicsReason;
  /** True when the plan was built from a manually-entered fuel level (no live telematics). */
  manualFuelUsed?: boolean;
  origin?: LatLng;
  destination?: LatLng;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

async function resolvePoint(env: Env, p: PlanPoint): Promise<LatLng | null> {
  if (p.lat != null && p.lng != null) return { lat: p.lat, lng: p.lng };
  if (p.text) return geocodeAddress(env, p.text);
  return null;
}

export async function planFuelRoute(admin: SupabaseClient, env: Env, orgId: string, req: PlanRequest): Promise<PlanResult> {
  // The truck's current load says what it pulls (D-TL2); a truck on no load falls back to its GPS pairing.
  const onLoad = await readTruckLoadTrailer(admin, orgId, req.vehicleId);
  const truck = await loadPlanningTruck(admin, orgId, req.vehicleId, req.equipmentType ?? null, onLoad?.trailerIsReefer);
  if (!truck) return { status: "error", message: "Vehicle not found" };
  const { veh, cfg } = truck;

  const origin = await resolvePoint(env, req.origin);
  const destination = await resolvePoint(env, req.destination);
  if (!origin || !destination) return { status: "error", message: "Could not resolve the origin or destination address" };
  const via: LatLng[] = [];
  for (const w of req.waypoints ?? []) { const pt = await resolvePoint(env, w); if (pt) via.push(pt); }

  const profile = effectiveTruckProfile(
    { heightIn: veh.height_in, lengthIn: veh.length_in, widthIn: veh.width_in, axleCount: veh.axle_count, grossWeightLb: req.loadGrossLb ?? null },
    cfg,
  );

  let route;
  try {
    route = await getOrComputeRoute(admin, env, { origin, via, destination, profile, hazmat: req.hazmat, tunnelCategory: req.tunnelCategory ?? null, avoidTunnels: req.avoidTunnels ?? false });
  } catch (e) {
    if (e instanceof NoHereKeyError) return { status: "routing_unavailable", message: "Route planning needs a HERE routing key — configure HERE_API_KEY to enable it.", origin, destination };
    // Not `routing_unavailable`: the planner's banner titles that "Routing not configured", and HERE being
    // down is not a setting anyone should go looking for.
    if (e instanceof HereUnavailableError) return { status: "error", message: "The routing service is not answering right now. Try again in a few minutes.", origin, destination };
    return { status: "error", message: e instanceof Error ? e.message : "Routing failed", origin, destination };
  }
  return solveOnRoute(admin, env, orgId, {
    ...truck, route, origin, destination,
    loadGrossLb: req.loadGrossLb ?? null, manualFuelPct: req.manualFuelPct ?? null, manualHos: req.manualHos ?? null,
  });
}

/** The vehicle row the planner reads: identity, tank, MPG, and the per-truck exceptions to the fleet's size. */
export type PlanningVehicle = VehState & { id: string; height_in: number | null; length_in: number | null; width_in: number | null; axle_count: number | null };

/**
 * The org's planning settings, the truck, and whether it pulls a reefer — everything both callers need
 * before there is a line (TRUCK-CARD-ROUTE-PLAN D-TC6). Null when the truck is not this org's.
 *
 * ── WHOSE TRAILER (TRAILER-LINK-PLAN D-TL2) ───────────────────────────────────────────────────────
 * Both callers pass `loadTrailerIsReefer`, read off the trailer McLeod put on a load: the live map's route
 * from its own load, the fuel planner from the load the truck is hauling now (`readTruckLoadTrailer`,
 * TL3). That is the trailer dispatch planned, current to the last McLeod sync. Only a truck on no load
 * falls back to its GPS pairing (TL3: when there is no load, nothing else says what it pulls).
 */
export async function loadPlanningTruck(
  admin: SupabaseClient, orgId: string, vehicleId: string, equipmentType: string | null, loadTrailerIsReefer?: boolean,
): Promise<{ cfg: ReturnType<typeof resolveRouteFuelConfig>; veh: PlanningVehicle; isReefer: boolean } | null> {
  const { data: settingsRow } = await admin.from("route_fuel_settings").select("*").eq("org_id", orgId).maybeSingle();
  const cfg = resolveRouteFuelConfig(settingsRow);

  const { data: veh } = await admin
    .from("vehicles")
    .select("id, samsara_vehicle_id, tank_capacity_gal, observed_max_fill_gal, baseline_mpg, height_in, length_in, width_in, axle_count")
    .eq("id", vehicleId).eq("org_id", orgId).maybeSingle();
  if (!veh) return null;

  if (loadTrailerIsReefer !== undefined) return { cfg, veh: veh as PlanningVehicle, isReefer: loadTrailerIsReefer || equipmentType === "reefer" };
  const { data: reeferTrailers } = await admin.from("trailers").select("id").eq("org_id", orgId).eq("assigned_vehicle_id", vehicleId).eq("is_reefer", true).limit(1);
  const isReefer = ((reeferTrailers ?? []) as unknown[]).length > 0 || equipmentType === "reefer";
  return { cfg, veh: veh as PlanningVehicle, isReefer };
}

/** A line to plan on, in the shape `getOrComputeRoute` returns; `steps` may be empty for a slice of one. */
export type PlanningLine = Pick<RouteGeometry, "polyline" | "distanceMeters" | "durationSeconds" | "steps">;

export interface SolveOnRouteInput {
  cfg: ReturnType<typeof resolveRouteFuelConfig>;
  veh: PlanningVehicle;
  isReefer: boolean;
  /** The line the truck will drive from `origin`: a whole HERE route, or the part of one still ahead. */
  route: PlanningLine;
  origin: LatLng;
  destination: LatLng;
  loadGrossLb: number | null;
  manualFuelPct: number | null;
  manualHos: PlanRequest["manualHos"];
}

/**
 * Plan fuel stops ON a given line (D-TC6): live fuel and HOS, the corridor's stations and prices, the
 * solver. Split out of `planFuelRoute` 2026-10-09 so the live map can plan on the remaining slice of a
 * load's cached route — the same solver, so the map's fuel stops lie on the line it draws. The Fuel
 * planning page's answer is pinned unchanged by "plans fuel stops on a fixed line from a manual fuel
 * level, every read scoped to the org" (fuelPlanning.test.ts).
 */
export async function solveOnRoute(admin: SupabaseClient, env: Env, orgId: string, input: SolveOnRouteInput): Promise<PlanResult> {
  const { cfg, veh, isReefer, route, origin, destination } = input;
  const distanceMiles = milesFromMeters(route.distanceMeters);
  // Derive avg speed from the RAW route seconds (not the 1-decimal-rounded hours) so rounding error does not
  // bleed into every mile/break estimate downstream. ONE speed (D-FP8): the truck state's "Reachable now" and
  // the solver's walk both use it — until 2026-09-10 the tile used a 55 mph constant and the walk the route's.
  const avgSpeedMph = route.durationSeconds > 0 ? distanceMiles / (route.durationSeconds / 3600) : 55;
  // Instruction text has HERE's own km/m distance baked in ("… Go for 8 km."); strip it and show miles
  // ourselves (from lengthMeters) so the turn-by-turn reads in miles only. Applied on read, so cached
  // routes with the old km text are cleaned too — no cache invalidation needed.
  const directions = route.steps.map((st) => ({ instruction: stripStepDistance(st.instruction), miles: r1(milesFromMeters(st.lengthMeters)) }));
  const routeView = { distanceMiles: r1(distanceMiles), durationHours: r1(route.durationSeconds / 3600), polyline: route.polyline, directions };

  const tele = await fetchTruckFuelState(admin, env, orgId, veh, isReefer, cfg, input.loadGrossLb, avgSpeedMph);
  let truck: TruckFuelState;
  let hos: HosClocks;
  let manualFuelUsed = false;
  if (tele.ok && tele.state.gallonsOnHand != null) {
    // Live telematics with a real fuel reading — always preferred.
    truck = tele.state;
    hos = tele.hos;
  } else if (input.manualFuelPct != null) {
    // Fallback: dispatcher-entered fuel level (uses live HOS when present, else typed / none).
    const m = buildManualTruckState(veh, input.manualFuelPct, input.manualHos ?? null, tele.ok ? tele.hos : NULL_HOS, isReefer, cfg, input.loadGrossLb, avgSpeedMph);
    truck = m.state;
    hos = m.hos;
    manualFuelUsed = true;
  } else {
    // Cannot plan without a fuel level — tell the dispatcher exactly why and prompt for manual entry.
    const reason: TelematicsReason = tele.ok ? "no_fuel_reading" : tele.reason;
    return { status: "telematics_unavailable", telematicsReason: reason, message: TELEMATICS_MESSAGE[reason], route: routeView, origin, destination };
  }
  const truckView = truckStateView(truck, hos);
  const breakDue = breakFuelAdvice({ timeUntilBreakMs: hos.timeUntilBreakMs, avgSpeedMph, stopsMilesAhead: [] });

  // Single-pass bbox — a spread of Math.min(...polyline) overflows the call stack on a long route.
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const pt of route.polyline) {
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
    if (pt.lng < minLng) minLng = pt.lng;
    if (pt.lng > maxLng) maxLng = pt.lng;
  }
  const pad = 0.1;
  // Hard registry filter: only networks this org has turned ON participate at all (solver policy —
  // preferred/avoid/emergency — then ranks within them).
  const { data: stationRows } = await admin
    .from("fuel_stations")
    .select("id, brand, store_number, name, lat, lng, state, exit, has_diesel")
    .eq("status", "active")
    .in("brand", cfg.enabledBrands)
    // NOTE: intentionally NOT filtering on has_diesel. Every enabled brand is a diesel truck-stop network by
    // definition, and the has_diesel flag is populated unreliably (Pilot locations derive it from an amenities
    // string; Love's from whether a diesel PRICE was present) — filtering on it dropped real diesel stops and
    // stranded routes. The brand filter already guarantees diesel.
    .gte("lat", minLat - pad).lte("lat", maxLat + pad)
    .gte("lng", minLng - pad).lte("lng", maxLng + pad);
  const stations = (stationRows ?? []) as StationRow[];
  if (stations.length === 0) return { status: "no_stations", message: "No fuel stations are loaded for this corridor yet.", route: routeView, truck: truckView, breakAdvice: breakDue, manualFuelUsed, origin, destination };

  // Narrow to the on-route corridor FIRST, then pull price history only for those stations (fewer rows).
  const candidates = stationsAlongRoute(route.polyline, stations.map((s) => ({ id: s.id, lat: Number(s.lat), lng: Number(s.lng) })), origin, { corridorMiles: cfg.corridorMiles, oppositeSideAccessMiles: cfg.oppositeSideAccessMiles });
  const stationById = new Map(stations.map((s) => [s.id, s]));
  const candidateIds = candidates.map((c) => c.station.id);

  // Price history within the learning lookback, for estimating stations whose fresh quote is missing/stale.
  const now0 = Date.now();
  const lookbackHours = DEFAULT_PRICE_LOOKBACK_HOURS;
  const cutoffIso = new Date(now0 - lookbackHours * 3_600_000).toISOString();
  const historyByStation = new Map<string, { net: number | null; posted: number | null; observedAtMs: number }[]>();
  const latestByStation = new Map<string, { net: number | null; at: string }>();
  // Paged per chunk of stations: 200 stations × 21 days of KEPT daily reports (0245) is ~4,000 rows, and
  // PostgREST returns 1,000, so the unpaged read silently kept only the newest ~5 days of each chunk's
  // history (2026-12-09; the Truck Stops listing lost its prices outright to the same ceiling —
  // `stationPriceReads.ts`). `id` breaks the observed_at ties a daily report is made of (every row of one
  // report shares its Effective Date), so a page boundary never skips or repeats a row. Within a chunk the
  // rows stay observed_at DESC, and a station lives in one chunk, so its first row is still its latest.
  const priceRows = await fetchAllPagedIn<{ station_id: string; net_price: number | string | null; posted_price: number | string | null; observed_at: string }>(
    candidateIds,
    (part) => (from, to) =>
      admin
        .from("fuel_prices").select("station_id, net_price, posted_price, observed_at").eq("org_id", orgId).eq("product", "diesel")
        .in("station_id", part).gte("observed_at", cutoffIso)
        .order("observed_at", { ascending: false }).order("id")
        .range(from, to),
  );
  for (const pr of priceRows) {
    const net = pr.net_price != null ? Number(pr.net_price) : null;
    const posted = pr.posted_price != null ? Number(pr.posted_price) : null;
    (historyByStation.get(pr.station_id) ?? historyByStation.set(pr.station_id, []).get(pr.station_id)!).push({ net, posted, observedAtMs: Date.parse(pr.observed_at) });
    if (!latestByStation.has(pr.station_id)) latestByStation.set(pr.station_id, { net, at: pr.observed_at }); // rows are observed_at DESC
  }

  // GLOBAL posted layer: latest posted diesel quote per corridor station (currency/unit carried so the
  // resolver can reject non-USD/gal rows), plus the org's per-brand discount rules to derive net from it.
  const postedByStation = new Map<string, PostedQuote>();
  for (let i = 0; i < candidateIds.length; i += 200) {
    const part = candidateIds.slice(i, i + 200);
    const { data: postedRows } = await admin
      .from("fuel_prices_posted").select("station_id, price, currency, unit, observed_at").eq("product", "diesel")
      .in("station_id", part).gte("observed_at", cutoffIso).order("observed_at", { ascending: false });
    for (const pr of (postedRows ?? []) as Array<{ station_id: string; price: number | string; currency: string; unit: string; observed_at: string }>) {
      if (!postedByStation.has(pr.station_id))
        postedByStation.set(pr.station_id, { price: Number(pr.price), currency: pr.currency, unit: pr.unit, observedAtMs: Date.parse(pr.observed_at) });
    }
  }
  const { data: ruleRows } = await admin.from("fuel_discount_rules").select("brand, type, cents_off").eq("org_id", orgId);
  const ruleByBrand = new Map<string, DiscountRule>(
    ((ruleRows ?? []) as Array<{ brand: string; type: DiscountRule["type"]; cents_off: number | string }>).map((r) => [
      r.brand, { brand: r.brand, type: r.type, centsOff: Number(r.cents_off) },
    ]),
  );

  // Corridor brand medians (from FRESH quotes only) — the fallback when a station has no usable history of its own.
  const freshByBrand = new Map<string, number[]>();
  for (const c of candidates) {
    const s = stationById.get(c.station.id)!;
    const latest = latestByStation.get(c.station.id);
    if (latest?.net != null && (now0 - Date.parse(latest.at)) / 3_600_000 <= cfg.priceTtlHours)
      (freshByBrand.get(s.brand) ?? freshByBrand.set(s.brand, []).get(s.brand)!).push(latest.net);
  }
  const brandMedian = (brand: string): number | null => median(freshByBrand.get(brand) ?? []);

  // Plannable price per corridor station: fresh tenant net → fresh posted−rule → history → brand → none.
  const estByStation = new Map<string, ReturnType<typeof resolveEffectivePrice>>();
  const solverStations: SolverStation[] = candidates.map((c) => {
    const s = stationById.get(c.station.id)!;
    const est = resolveEffectivePrice({
      tenantSamples: historyByStation.get(c.station.id) ?? [],
      posted: postedByStation.get(c.station.id) ?? null,
      discountRule: ruleByBrand.get(s.brand) ?? null,
      brandMedian: brandMedian(s.brand),
      nowMs: now0,
      ttlHours: cfg.priceTtlHours,
      lookbackHours,
    });
    estByStation.set(c.station.id, est);
    return { id: c.station.id, brand: s.brand, state: s.state, milesAhead: c.alongTrackMiles, detourMiles: c.detourMiles, netPrice: est.net, priceEstimated: est.estimated };
  });

  // Border top-off: entering a state we must fuel up before (California — pricey fuel; Massachusetts — one truck
  // stop) tops the tank off before the line unless it'd cross above `border_top_off_pct` (0335; was a constant).
  const border = await findBorderTopOffMile(env, [...cfg.avoidStates, ...cfg.fuelBeforeStates], route.polyline, distanceMiles, origin, destination);

  const plan = planFuelStops({
    distanceToGoMiles: distanceMiles,
    stations: solverStations,
    truck,
    settings: cfg,
    avgSpeedMph,
    avoidedBorderMiles: border?.mile ?? undefined,
    borderTopOffPct: cfg.borderTopOffPct,
    hos: {
      driveRemainingMs: hos.driveRemainingMs,
      shiftRemainingMs: hos.shiftRemainingMs,
      cycleRemainingMs: hos.cycleRemainingMs,
      breakRemainingMs: hos.timeUntilBreakMs,
    },
  });
  const stopCtx = { stationById, latestByStation, postedByStation, estByStation, polyline: route.polyline, border, nowMs: Date.now() };
  const stops: PlanStopView[] = plan.stops.map((st) => stopView(st, stopCtx));
  const pricing = planPricing(stops.map((st) => ({ gallons: st.gallons, netPrice: st.netPrice, postedPrice: st.postedPrice })));

  const breakAdvice = breakFuelAdvice({ timeUntilBreakMs: hos.timeUntilBreakMs, avgSpeedMph, stopsMilesAhead: plan.stops.filter((st) => st.kind === "fuel").map((st) => st.milesAhead) });
  // Overweight safeguard: with no load weight entered, fills aren't capped for legal gross weight. Only warn when
  // it actually matters — a large single fill (~700+ lb of diesel) that could push a heavy truck over gross.
  const uncappedBigFill = truck.flags.includes("load_weight_unknown") && plan.stops.some((st) => st.kind === "fuel" && st.fillGal >= 100);
  const planFlags: PlanFlag[] = manualFuelUsed ? [...plan.flags, "manual_fuel_entry"] : [...plan.flags];
  if (uncappedBigFill && !planFlags.includes("fills_uncapped_no_load_weight")) planFlags.push("fills_uncapped_no_load_weight");
  const planMessage = describePlan(plan.status, planFlags);
  return {
    status: plan.status,
    message: planMessage,
    plan: { stops, totalGallons: r1(plan.totalGallons), totalCost: plan.totalCost, totalCostAtPump: pricing.totalCostAtPump, discountSavings: pricing.discountSavings, arrivalFuelPct: plan.arrivalFuelPct, reachesDestination: plan.reachesDestination, flags: planFlags },
    route: routeView, truck: truckView, breakAdvice, manualFuelUsed, origin, destination,
  };
}

/** Human, actionable explanation for the plan banner — especially why an infeasible/emergency plan happened. */
function describePlan(status: string, flags: string[]): string | undefined {
  if (status === "infeasible") {
    if (flags.includes("no_fuel_reading_cannot_plan"))
      return "No live fuel level for this truck, so a safe plan can't be built. Check the truck's Samsara fuel sensor or pick a truck with a current reading.";
    return "The truck can't reach a fuel stop on this route without dropping below its safety reserve. Load stations along this corridor (or widen the corridor buffer in Settings), or the driver must refuel before continuing.";
  }
  if (flags.includes("off_network_stop_used"))
    return "A stop had to be placed at an off-network station (no Pilot/Flying J was reachable in that stretch). Load a preferred station along that corridor to remove it.";
  if (status === "emergency_used") {
    if (flags.includes("avoided_state_fill_used"))
      return "Planned to fuel before the avoided state (e.g. California); a capped emergency splash inside it was still needed to reach the destination safely.";
    return "An emergency stop was needed — no preferred station was reachable in one gap. Buying only enough to reach the next preferred stop.";
  }
  return undefined;
}

/** Read the truck's live fuel samples (last ~3h) + current HOS clocks and compose the TruckFuelState. */
type VehState = { samsara_vehicle_id: string | null; tank_capacity_gal: number | string; observed_max_fill_gal: number | string | null; baseline_mpg: number | string | null };
type TeleResult =
  | { ok: true; state: TruckFuelState; hos: HosClocks }
  | { ok: false; reason: Exclude<TelematicsReason, "no_fuel_reading"> };

const NULL_HOS: HosClocks = { driveRemainingMs: null, shiftRemainingMs: null, cycleRemainingMs: null, timeUntilBreakMs: null };

/** Read live fuel + HOS for the truck, distinguishing WHY it's unavailable so the UI can guide the dispatcher. */
async function fetchTruckFuelState(
  admin: SupabaseClient, env: Env, orgId: string, veh: VehState,
  isReefer: boolean, cfg: ReturnType<typeof resolveRouteFuelConfig>, loadGrossLb: number | null, avgSpeedMph: number,
): Promise<TeleResult> {
  if (!veh.samsara_vehicle_id) return { ok: false, reason: "not_linked" };
  const token = await loadSamsaraToken(admin, env, orgId);
  if (!token) return { ok: false, reason: "not_connected" };
  const now = Date.now();
  let fuelSamples: { time: string; value: number }[];
  try {
    const res = (await makeSamsaraFetcher(env, token)(String(veh.samsara_vehicle_id), new Date(now - 3 * 3_600_000).toISOString(), new Date(now).toISOString())) as { data: Array<{ id?: string | number; fuelPercents?: Array<{ time: string; value: number | string }> }> };
    const v = res.data.find((x) => String(x.id) === String(veh.samsara_vehicle_id)) ?? res.data[0];
    fuelSamples = (v?.fuelPercents ?? []).map((fp) => ({ time: fp.time, value: Number(fp.value) })).filter((fp) => Number.isFinite(fp.value));
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  let hos = { ...NULL_HOS };
  try {
    const h = (await makeSamsaraHosFetcher(env, token)()).get(String(veh.samsara_vehicle_id));
    if (h) hos = h;
  } catch { /* HOS best-effort; solver flags no_hos */ }

  const state = composeTruckState(veh, fuelSamples, hos, isReefer, cfg, loadGrossLb, now, avgSpeedMph);
  return { ok: true, state, hos };
}

/** Build a TruckFuelState from raw inputs (shared by live + manual paths). */
function composeTruckState(veh: VehState, fuelSamples: { time: string; value: number }[], hos: HosClocks, isReefer: boolean, cfg: ReturnType<typeof resolveRouteFuelConfig>, loadGrossLb: number | null, nowMs: number, avgSpeedMph: number): TruckFuelState {
  return buildTruckFuelState(
    {
      fuelSamples, tankCapacityGal: Number(veh.tank_capacity_gal), observedMaxFillGal: veh.observed_max_fill_gal != null ? Number(veh.observed_max_fill_gal) : null,
      baselineMpg: veh.baseline_mpg != null ? Number(veh.baseline_mpg) : null, hos, isReefer, loadGrossLb, lastFillTimeMs: null, nowMs,
    },
    { reservePct: cfg.reservePct, mpgSafetyFactor: cfg.mpgSafetyFactor, fillTargetPct: cfg.fillTargetPct, avgSpeedMph },
  );
}

/** Manual fallback: build the truck state from a dispatcher-entered fuel % (+ optional HOS) when telematics is out. */
function buildManualTruckState(veh: VehState, fuelPct: number, manualHos: PlanRequest["manualHos"], liveHos: HosClocks, isReefer: boolean, cfg: ReturnType<typeof resolveRouteFuelConfig>, loadGrossLb: number | null, avgSpeedMph: number): { state: TruckFuelState; hos: HosClocks } {
  const now = Date.now();
  const clamped = Math.max(0, Math.min(100, fuelPct));
  const asMs = (h?: number | null) => (h != null && h >= 0 ? h * 3_600_000 : null);
  const hos: HosClocks = manualHos
    ? { driveRemainingMs: asMs(manualHos.driveHours), shiftRemainingMs: asMs(manualHos.shiftHours), cycleRemainingMs: asMs(manualHos.cycleHours), timeUntilBreakMs: asMs(manualHos.breakHours) }
    : liveHos; // fall back to live HOS clocks when the driver didn't type them
  const state = composeTruckState(veh, [{ time: new Date(now).toISOString(), value: clamped }], hos, isReefer, cfg, loadGrossLb, now, avgSpeedMph);
  return { state, hos };
}

const TELEMATICS_MESSAGE: Record<TelematicsReason, string> = {
  not_linked: "This truck isn't linked to Samsara, so there's no live fuel level or hours of service. Enter the current fuel level to plan manually.",
  not_connected: "Samsara isn't connected for your organization. An admin can connect it, or enter the current fuel level to plan manually.",
  unavailable: "Samsara is temporarily unavailable. Try again in a moment, or enter the current fuel level to plan manually.",
  no_fuel_reading: "No recent fuel reading for this truck (the sensor may be offline). Enter the current fuel level to plan manually.",
};

interface HosClocks { driveRemainingMs: number | null; shiftRemainingMs: number | null; cycleRemainingMs: number | null; timeUntilBreakMs: number | null; }

/** Compact truck telematics view for the Route panel: fuel level + all four HOS clocks (hours). */
function truckStateView(state: TruckFuelState, hos: HosClocks) {
  const hrs = (ms: number | null) => (ms != null ? Math.round((ms / 3_600_000) * 10) / 10 : null);
  const fuelPct = state.gallonsOnHand != null && state.effectiveTankCapacityGal > 0
    ? Math.round((state.gallonsOnHand / state.effectiveTankCapacityGal) * 100)
    : null;
  return {
    fuelPct,
    gallonsOnHand: state.gallonsOnHand != null ? r1(state.gallonsOnHand) : null,
    tankCapacityGal: r1(state.effectiveTankCapacityGal),
    driveRemainingHours: hrs(hos.driveRemainingMs),
    breakInHours: hrs(hos.timeUntilBreakMs),
    shiftRemainingHours: hrs(hos.shiftRemainingMs),
    cycleRemainingHours: hrs(hos.cycleRemainingMs),
    reachableMiles: state.reachableMiles != null ? r1(state.reachableMiles) : null,
    fuelRangeMiles: state.fuelRangeMiles != null ? r1(state.fuelRangeMiles) : null,
  };
}
