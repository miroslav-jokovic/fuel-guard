// src/orchestration/ — the sanctioned home of cross-module chains (program step P1.8). This one builds the
// breakdown search's shop list (REPAIR-SEARCH-PLAN RS2b): FleetPal's repair stores (fleetpal), placed by
// chain store number (fuel) or by the US Census geocoder (lib), written by roadrepair. Composed from each
// owner's exported interface; no table is named here.
import type { SupabaseClient } from "@supabase/supabase-js";
import { readRepairVendorLocations } from "../modules/fleetpal/index.js";
import { readChainStations } from "../modules/fuel/index.js";
import { buildRepairShops, type ShopBuildResult } from "../modules/roadrepair/index.js";
import { CENSUS_BATCH_MAX, censusGeocodeBatch, type CensusAddress, type CensusMatch } from "../lib/censusGeocoder.js";

/** Up to one file per call; more than 10,000 new addresses at once is split rather than refused. */
async function geocodeAll(addresses: CensusAddress[]): Promise<Map<string, CensusMatch>> {
  const out = new Map<string, CensusMatch>();
  for (let i = 0; i < addresses.length; i += CENSUS_BATCH_MAX) {
    for (const [id, m] of await censusGeocodeBatch(addresses.slice(i, i + CENSUS_BATCH_MAX))) out.set(id, m);
  }
  return out;
}

/** One org's shop list, rebuilt from what the FleetPal sweep just staged. */
export function rebuildRepairShops(admin: SupabaseClient, orgId: string): Promise<ShopBuildResult> {
  return buildRepairShops(admin, orgId, {
    readLocations: (org) => readRepairVendorLocations(admin, org),
    readChainStations: () => readChainStations(admin),
    geocode: geocodeAll,
  });
}
