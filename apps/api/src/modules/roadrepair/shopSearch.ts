import type { SupabaseClient } from "@supabase/supabase-js";
import {
  OFFLINE_BOUND_SECONDS,
  RADIUS_LADDER_MILES,
  boxAround,
  fetchAllPaged,
  ladderSatisfied,
  mapChunks,
  placeCategoriesFor,
  rankRepairShops,
  type ClaimRecord,
  type MapBox,
  type OvertureCategory,
  type PlaceRecord,
  type RankResult,
  type RankedCandidate,
  type RepairChip,
  type RepairUnitKind,
  type ShopRecord,
  type StoreHistory,
} from "@silvicom/shared";

/**
 * The repair search's reads (RW-S1b = REPAIR-SEARCH-PLAN RS6; REPAIR-WORKER-PLAN D-RW16): the shops near a
 * broken-down unit, ranked by `@silvicom/shared`'s pure `rankRepairShops`. Nothing is written.
 *
 * ── ROUND TRIPS ARE THE COST (§6.6: p95 ≤ 800 ms) ─────────────────────────────────────────────────────────
 * The database work is small (a box on two lat-indexed tables); the waiting is serial calls (PLATFORM-
 * RELIABILITY §1, D-AWS3). So the search makes at most TWO rounds of reads, each two calls deep:
 *   1. the 25-mile box — our shops and Overture's places together, then their claims and history together;
 *   2. only if 25 miles is not enough (§6.4's ladder): the 150-mile box once, and the 50 / 100 / 150 steps
 *      are cut from it in memory. A step that fetched each radius would be four rounds for a rural truck.
 * The serving Overture release is asked once per search; it changes monthly.
 *
 * ── WHAT IT READS (D-IRS4) ───────────────────────────────────────────────────────────────────────────────
 * Its own `repair_shops` and `repair_shop_claims`, org-scoped (the service role bypasses RLS). Overture's
 * places and FleetPal's history arrive through `ShopSearchDeps`, wired in `orchestration/repairShopSearch.ts`
 * from each owner's export — this module imports no other module. No HERE, Google or TruckDown reader is a
 * dependency, so none of their content can reach the order or the `repairs` worker's model (D-IRS5, D-RW3).
 */

export interface ShopSearchInput {
  unit: { kind: RepairUnitKind; id: string };
  /** Where the unit is, from whom, and when (the caller's own read: Samsara, the driver, a person). */
  position: { lat: number; lng: number; at: string; source: string };
  chip: RepairChip;
  /** null = nobody said: nothing is filtered by it, and the answer asks. */
  canMove: boolean | null;
  /** null = not loaded. A loaded unit's unknowns are null, and the answer asks. */
  load: { hazmat: boolean | null; reeferRunning: boolean | null } | null;
  now?: Date;
}

export interface ShopSearchDeps {
  readOvertureRelease: () => Promise<{ release: string; asOf: string } | null>;
  readPlacesNear: (release: string, box: MapBox, categories: readonly OvertureCategory[]) => Promise<PlaceRecord[]>;
  readUsedBefore: (orgId: string, locationIds: readonly string[]) => Promise<{ stores: StoreHistory[]; codesUnavailable: boolean }>;
}

export type SearchQuestion = "can_move" | "hazmat" | "reefer_running";

export interface ShopSearchResult {
  chip: RepairChip;
  unit: ShopSearchInput["unit"];
  origin: ShopSearchInput["position"] & { ageMinutes: number; stale: boolean };
  /** The ladder step the list was cut at; `widest` when even 150 miles did not satisfy the ladder. */
  radiusMiles: number;
  widest: boolean;
  candidates: RankedCandidate[];
  /** What a person (or the call card) must still ask before sending a unit (§6.3). */
  questions: SearchQuestion[];
  excluded: RankResult["excluded"];
  sources: {
    overtureRelease: string | null;
    overtureAsOf: string | null;
    /**
     * True when Overture's release or places could not be read THIS time (a database error), as opposed to no
     * release loaded yet. Either way the list is our own shops only (§8.1); this says the open map was missed
     * (audit S#9, ruled 2026-12-09: a failed read degrades like a missing release instead of failing the search).
     */
    overtureUnavailable: boolean;
    /**
     * True when FleetPal's VMRS codes could not be resolved: repairs are still counted, but under no system, so no
     * shop reads as "used before for this chip" — the order falls back to chain / other / call first. The caller
     * says so and does not pick on its own (audit Q5, ruled 2026-12-09: lane R holds auto-pick while true).
     */
    repairCodesUnavailable: boolean;
  };
}

interface ShopRow {
  id: string; display_name: string; kind: ShopRecord["kind"]; phone_e164: string | null;
  street: string | null; city: string | null; region: string | null; zip: string | null;
  lat: number; lng: number; location_precision: ShopRecord["precision"]; location_source: ShopRecord["locationSource"]; located_at: string | null;
  fleetpal_location_id: string | null; overture_id: string | null; preferred: boolean; blocked: boolean;
  fleetpal_archived_at: string | null; updated_at: string;
}

async function readShopsIn(admin: SupabaseClient, orgId: string, box: MapBox): Promise<ShopRecord[]> {
  const rows = await fetchAllPaged<ShopRow>((from, to) =>
    admin
      .from("repair_shops")
      .select("id, display_name, kind, phone_e164, street, city, region, zip, lat, lng, location_precision, location_source, located_at, fleetpal_location_id, overture_id, preferred, blocked, fleetpal_archived_at, updated_at")
      .eq("org_id", orgId)
      .gte("lat", box.minLat)
      .lte("lat", box.maxLat)
      .gte("lng", box.minLng)
      .lte("lng", box.maxLng)
      .order("id")
      .range(from, to),
  );
  return rows.map((r) => ({
    id: r.id, displayName: r.display_name, kind: r.kind, phoneE164: r.phone_e164,
    street: r.street, city: r.city, region: r.region, zip: r.zip, lat: r.lat, lng: r.lng,
    precision: r.location_precision, locationSource: r.location_source, locatedAt: r.located_at,
    fleetpalLocationId: r.fleetpal_location_id, overtureId: r.overture_id, preferred: r.preferred, blocked: r.blocked,
    fleetpalArchivedAt: r.fleetpal_archived_at, updatedAt: r.updated_at,
  }));
}

async function readClaimsOf(admin: SupabaseClient, orgId: string, shopIds: readonly string[]): Promise<ClaimRecord[]> {
  const parts = await mapChunks(shopIds, (ids) =>
    fetchAllPaged<{ shop_id: string; claim: string; chip: string | null; value: boolean; source: ClaimRecord["source"]; observed_at: string; expires_at: string | null }>(
      (from, to) =>
        admin
          .from("repair_shop_claims")
          .select("shop_id, claim, chip, value, source, observed_at, expires_at")
          .eq("org_id", orgId)
          .in("shop_id", ids)
          .order("observed_at")
          .range(from, to),
    ),
  );
  return parts.flat().map((c) => ({
    shopId: c.shop_id, claim: c.claim, chip: c.chip, value: c.value, source: c.source, observedAt: c.observed_at, expiresAt: c.expires_at,
  }));
}

/**
 * Ranked shops for one broken-down unit — the reader lane R's `repairs` worker calls (through
 * `orchestration/repairShopSearch.ts`'s `findRepairShops`) and RS7's screen will.
 */
export async function searchRepairShops(
  admin: SupabaseClient,
  orgId: string,
  input: ShopSearchInput,
  deps: ShopSearchDeps,
): Promise<ShopSearchResult> {
  const now = input.now ?? new Date();
  const { lat, lng } = input.position;
  const categories = placeCategoriesFor(input.chip);
  const history = new Map<string, StoreHistory>();
  const asked = new Set<string>();
  let codesUnavailable = false;
  let overtureUnavailable = false;
  const overtureMissed = (e: unknown) => {
    if (!overtureUnavailable) console.warn("[shop-search] Overture read failed; answering from our shops:", e instanceof Error ? e.message : e);
    overtureUnavailable = true;
  };

  const overture = await deps.readOvertureRelease().catch((e: unknown) => {
    overtureMissed(e);
    return null;
  });
  const gather = async (miles: number) => {
    const box = boxAround(lat, lng, miles);
    const [shops, places] = await Promise.all([
      readShopsIn(admin, orgId, box),
      overture
        ? deps.readPlacesNear(overture.release, box, categories).catch((e: unknown): PlaceRecord[] => {
            overtureMissed(e);
            return [];
          })
        : Promise.resolve([]),
    ]);
    const newIds = [...new Set(shops.flatMap((s) => (s.fleetpalLocationId && !asked.has(s.fleetpalLocationId) ? [s.fleetpalLocationId] : [])))];
    newIds.forEach((id) => asked.add(id));
    const [claims, used] = await Promise.all([
      readClaimsOf(admin, orgId, shops.map((s) => s.id)),
      newIds.length ? deps.readUsedBefore(orgId, newIds) : Promise.resolve({ stores: [], codesUnavailable: false }),
    ]);
    for (const s of used.stores) history.set(s.vendorLocationId, s);
    codesUnavailable ||= used.codesUnavailable;
    return { shops, places, claims };
  };
  const rank = (facts: Awaited<ReturnType<typeof gather>>, radiusMiles: number) =>
    rankRepairShops({
      origin: { lat, lng }, chip: input.chip, unitKind: input.unit.kind, canMove: input.canMove,
      // A loaded unit whose hazmat is unknown ranks as hazmat until somebody says: the safe side of a question
      // whose wrong answer sends dangerous goods to a shop that cannot take them.
      hazmat: input.load != null && input.load.hazmat !== false, now, radiusMiles, overture, history, ...facts,
    });

  const [first, ...wider] = RADIUS_LADDER_MILES;
  let radiusMiles: number = first;
  let result = rank(await gather(first), first);
  if (!ladderSatisfied(result)) {
    const widest = await gather(RADIUS_LADDER_MILES[RADIUS_LADDER_MILES.length - 1]!);
    for (const step of wider) {
      radiusMiles = step;
      result = rank(widest, step);
      if (ladderSatisfied(result)) break;
    }
  }

  const questions: SearchQuestion[] = [];
  if (input.canMove == null) questions.push("can_move");
  if (input.load && input.load.hazmat == null) questions.push("hazmat");
  // A running reefer is a question for the call ("can you work with the unit running?"), not a filter (§6.3).
  if (input.load && input.load.reeferRunning !== false) questions.push("reefer_running");
  const ageMinutes = Math.max(0, Math.round((now.getTime() - Date.parse(input.position.at)) / 60_000));
  return {
    chip: input.chip,
    unit: input.unit,
    origin: { ...input.position, ageMinutes, stale: ageMinutes * 60 > OFFLINE_BOUND_SECONDS },
    radiusMiles,
    widest: !ladderSatisfied(result),
    candidates: result.candidates,
    questions,
    excluded: result.excluded,
    sources: {
      overtureRelease: overture?.release ?? null,
      overtureAsOf: overture?.asOf ?? null,
      overtureUnavailable,
      repairCodesUnavailable: codesUnavailable,
    },
  };
}
