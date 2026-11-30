import type { SupabaseClient } from "@supabase/supabase-js";
import {
  addressKey,
  chainStoreOf,
  fetchAllPaged,
  normalisePhone,
  placeShop,
  shopKindOf,
  type CensusCandidate,
  type Placement,
} from "@silvicom/shared";
import type { CensusAddress, CensusMatch } from "../../lib/censusGeocoder.js";

/** One FleetPal repair store, as `fleetpal`'s `readRepairVendorLocations` gives it (wired in orchestration). */
export interface RepairStoreInput {
  fleetpalId: string;
  vendorName: string | null;
  name: string | null;
  phone: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  archivedAt: string | null;
}

/** One chain store, as `fuel`'s `readChainStations` gives it. */
export interface ChainStationInput {
  id: string;
  lat: number;
  lng: number;
  exact: boolean;
}

/**
 * Builds `repair_shops` from FleetPal's repair stores (REPAIR-SEARCH-PLAN.md RS2b, D-IRS3, D-IRS11).
 *
 * One pass per org: read the stores (through `fleetpal`'s export), place each on the location ladder
 * (`@silvicom/shared` `placeShop`), and write ONLY the rows that changed through 0673's
 * `sync_repair_shops_from_fleetpal`. Writing every row every run would touch ~2,740 rows a run for
 * nothing and move each `updated_at`; the diff is what keeps a re-run free.
 *
 * ── THE GEOCODER IS ASKED ONCE PER ADDRESS ────────────────────────────────────────────────────────
 * A store not placed by its chain number goes to the Census geocoder — but only when its address
 * differs from `geocoded_address`, the memo of what was last sent. Spike S3: 32 % of our repair
 * addresses do not match, and without the memo every run would re-send them. A failed CALL (timeout,
 * 503) records nothing, so those addresses are tried again next run; only an ANSWER moves the memo.
 *
 * ── WHAT IT NEVER TOUCHES ─────────────────────────────────────────────────────────────────────────
 * A staff pin (the database keeps it, 0673), `preferred`, `blocked`, and any shop staff added by hand
 * (no FleetPal id). A store that disappears from FleetPal keeps its row: claims and breakdowns point at
 * it, and FleetPal archives rather than deletes.
 *
 * Its collaborators are handed in (`ShopBuilderDeps`) — `orchestration/repairShops.ts` wires `fleetpal`'s and
 * `fuel`'s exported readers to it — so this module imports no other module and is testable without a network.
 */

export interface ShopBuilderDeps {
  readLocations: (orgId: string) => Promise<RepairStoreInput[]>;
  readChainStations: () => Promise<Map<string, ChainStationInput>>;
  geocode: (addresses: CensusAddress[]) => Promise<Map<string, CensusMatch>>;
}

export interface ShopBuildResult {
  stores: number;
  written: number;
  geocodeSent: number;
  geocodeMatched: number;
  /** Set when the geocoder failed; the run still wrote what it could place without it. */
  geocodeError: string | null;
  placed: Record<Placement["source"] | "none", number>;
}

interface ExistingShop {
  fleetpal_location_id: string;
  display_name: string;
  kind: string;
  phone_e164: string | null;
  street: string | null;
  city: string | null;
  region: string | null;
  zip: string | null;
  lat: number | null;
  lng: number | null;
  location_precision: string | null;
  location_source: string | null;
  geocoded_address: string | null;
  fuel_station_id: string | null;
  fleetpal_archived_at: string | null;
}

export interface ShopRow {
  fleetpal_location_id: string;
  display_name: string;
  kind: string;
  phone_e164: string | null;
  street: string | null;
  city: string | null;
  region: string | null;
  zip: string | null;
  lat: number | null;
  lng: number | null;
  location_precision: string | null;
  location_source: string | null;
  geocoded_address: string | null;
  fuel_station_id: string | null;
  overture_id: null;
  fleetpal_archived_at: string | null;
}

/** Rows per call — 0349's measured lesson that one call per walk times out (`ingest/run.ts`). */
const WRITE_BATCH = 1_000;

const blank = (v: string | null) => (v && v.trim() ? v.trim() : null);

/** The fields the diff compares — everything the sync function writes. */
const SAME_FIELDS = [
  "display_name", "kind", "phone_e164", "street", "city", "region", "zip", "lat", "lng",
  "location_precision", "location_source", "geocoded_address", "fuel_station_id", "fleetpal_archived_at",
] as const;

function unchanged(row: ShopRow, held: ExistingShop | undefined): boolean {
  if (!held) return false;
  // A staff pin's coordinates are the database's to keep; compare everything but the location then.
  const fields = held.location_source === "staff"
    ? SAME_FIELDS.filter((f) => !["lat", "lng", "location_precision", "location_source"].includes(f))
    : SAME_FIELDS;
  return fields.every((f) => {
    const a = row[f];
    const b = held[f];
    if (f === "fleetpal_archived_at") return (a ? Date.parse(a as string) : null) === (b ? Date.parse(b as string) : null);
    return (a ?? null) === (b ?? null);
  });
}

export async function buildRepairShops(admin: SupabaseClient, orgId: string, deps: ShopBuilderDeps): Promise<ShopBuildResult> {
  const [locations, stations, existing] = await Promise.all([
    deps.readLocations(orgId),
    deps.readChainStations(),
    fetchAllPaged<ExistingShop>((from, to) =>
      admin
        .from("repair_shops")
        .select("fleetpal_location_id, display_name, kind, phone_e164, street, city, region, zip, lat, lng, location_precision, location_source, geocoded_address, fuel_station_id, fleetpal_archived_at")
        .eq("org_id", orgId)
        .not("fleetpal_location_id", "is", null)
        .order("fleetpal_location_id")
        .range(from, to),
    ),
  ]);
  const held = new Map(existing.map((e) => [e.fleetpal_location_id, e]));

  // Pass 1: chain stores by number; everything else is a geocoding candidate if its address is new.
  const plans = locations.map((loc) => {
    const chain = chainStoreOf(loc.vendorName, loc.name);
    const station = chain ? stations.get(`${chain.brand}:${chain.storeNumber}`) ?? null : null;
    const key = addressKey(loc.street, loc.city, loc.state, loc.zip);
    return { loc, chain, station, key };
  });
  const toGeocode = plans.filter((p) => {
    if (p.station || !p.key) return false;
    const h = held.get(p.loc.fleetpalId);
    return h?.geocoded_address !== p.key;
  });

  let geocodeError: string | null = null;
  let answers = new Map<string, CensusMatch>();
  if (toGeocode.length > 0) {
    try {
      answers = await deps.geocode(
        toGeocode.map((p) => ({ id: p.loc.fleetpalId, street: p.loc.street ?? "", city: p.loc.city ?? "", state: p.loc.state ?? "", zip: (p.loc.zip ?? "").slice(0, 5) })),
      );
    } catch (e) {
      geocodeError = e instanceof Error ? e.message : String(e);
    }
  }
  const sentIds = new Set(geocodeError ? [] : toGeocode.map((p) => p.loc.fleetpalId));

  const placed: ShopBuildResult["placed"] = { fuel_station: 0, overture_phone: 0, census_exact: 0, census_non_exact: 0, city_centre: 0, staff: 0, none: 0 };
  const rows: ShopRow[] = plans.map(({ loc, chain, station, key }) => {
    const h = held.get(loc.fleetpalId);
    // The Census answer this run, or — for an address already tried — the placement it gave last time.
    let census: CensusCandidate | null = null;
    if (sentIds.has(loc.fleetpalId)) census = answers.get(loc.fleetpalId) ?? null;
    else if (h && h.geocoded_address === key && h.lat != null && h.lng != null && h.location_source?.startsWith("census")) {
      census = { lat: h.lat, lng: h.lng, exact: h.location_source === "census_exact" };
    }
    const where = placeShop({ station: station ? { lat: station.lat, lng: station.lng, exact: station.exact } : null, census });
    placed[where?.source ?? "none"]++;
    return {
      fleetpal_location_id: loc.fleetpalId,
      display_name: blank(loc.name) ?? blank(loc.vendorName) ?? "Unnamed shop",
      kind: shopKindOf(loc.vendorName, loc.name, chain),
      phone_e164: normalisePhone(loc.phone),
      street: blank(loc.street),
      city: blank(loc.city),
      region: blank(loc.state),
      zip: blank(loc.zip),
      lat: where?.lat ?? null,
      lng: where?.lng ?? null,
      location_precision: where?.precision ?? null,
      location_source: where?.source ?? null,
      // The memo moves only when the geocoder ANSWERED for this address (a failed call leaves it).
      geocoded_address: sentIds.has(loc.fleetpalId) ? key : (h?.geocoded_address ?? null),
      fuel_station_id: station?.id ?? null,
      overture_id: null,
      fleetpal_archived_at: loc.archivedAt,
    };
  });

  const changed = rows.filter((r) => !unchanged(r, held.get(r.fleetpal_location_id)));
  let written = 0;
  for (let i = 0; i < changed.length; i += WRITE_BATCH) {
    const { data, error } = await admin.rpc("sync_repair_shops_from_fleetpal", { p_org: orgId, p_rows: changed.slice(i, i + WRITE_BATCH) });
    if (error) throw new Error(`sync_repair_shops_from_fleetpal: ${error.message}`);
    written += typeof data === "number" ? data : Math.min(WRITE_BATCH, changed.length - i);
  }

  return {
    stores: locations.length,
    written,
    geocodeSent: sentIds.size,
    geocodeMatched: [...sentIds].filter((id) => answers.has(id)).length,
    geocodeError,
    placed,
  };
}
