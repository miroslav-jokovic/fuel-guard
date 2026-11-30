import type { SupabaseClient } from "@supabase/supabase-js";
import { CHAIN_STATION_BRANDS, fetchAllPaged, type ChainBrand } from "@silvicom/shared";

/**
 * Truck-stop chain stores with coordinates, keyed by chain and store number (REPAIR-SEARCH-PLAN RS2b,
 * the location ladder's first rung). `fuel_stations` is this module's GLOBAL reference table (read
 * unscoped, as `fuelStationResolve.ts` reads it), so the breakdown search asks here rather than reading
 * it (D-ARC3).
 *
 * `exact` is true only when the coordinates came from the chain's own export. Measured 2026-11-30: every
 * Love's, Flying J and One9 row is `exact_export`; 58 Pilot rows came from the emailed price list and
 * were geocoded from their town (`geocoded_city`), and a pin there would put a shop at a town centre
 * while claiming to be on its lot.
 */
export interface ChainStation {
  id: string;
  lat: number;
  lng: number;
  exact: boolean;
}

/** `${brand}:${storeNumber}` → station. Store numbers without leading zeros, as `chainStoreOf` gives them. */
export async function readChainStations(admin: SupabaseClient): Promise<Map<string, ChainStation>> {
  const brands = Object.values(CHAIN_STATION_BRANDS).flat();
  const rows = await fetchAllPaged<{ id: string; brand: string; store_number: string | null; lat: number | null; lng: number | null; coord_source: string | null }>(
    (from, to) =>
      admin
        .from("fuel_stations")
        .select("id, brand, store_number, lat, lng, coord_source")
        .in("brand", brands)
        .order("id")
        .range(from, to),
  );
  const chainOf = new Map<string, ChainBrand>();
  for (const [chain, members] of Object.entries(CHAIN_STATION_BRANDS) as [ChainBrand, readonly string[]][]) {
    for (const b of members) chainOf.set(b, chain);
  }
  const out = new Map<string, ChainStation>();
  for (const r of rows) {
    const chain = chainOf.get(r.brand);
    if (!chain || !r.store_number || !/^\d+$/.test(r.store_number) || r.lat == null || r.lng == null) continue;
    const key = `${chain}:${Number(r.store_number)}`;
    const candidate = { id: r.id, lat: r.lat, lng: r.lng, exact: r.coord_source === "exact_export" };
    // Two rows for one store number (a Pilot and a Flying J sharing the space): keep the exact one.
    const held = out.get(key);
    if (!held || (!held.exact && candidate.exact)) out.set(key, candidate);
  }
  return out;
}
