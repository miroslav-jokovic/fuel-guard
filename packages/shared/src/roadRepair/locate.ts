/**
 * Where a repair shop is, and how sure we are of it (REPAIR-SEARCH-PLAN.md §5.2, D-IRS11).
 *
 * The LOCATION LADDER: each rung is a source we may keep, tried in order, and the first that answers
 * wins. Every answer carries its precision so the map, the search radius and the wording can tell a
 * store on its own lot from a pin on a street range or a town centre. Measured 2026-11-30 on the 748
 * FleetPal stores used for repairs: rung 1 places 243 exactly, rung 2/3 (Overture, joining with RS4)
 * 188 more, and the rest fall to the Census geocoder or the town.
 *
 *   1. A truck-stop chain's own store, by the store number in its FleetPal name, against our
 *      `fuel_stations` — exact only where the station's own coordinates came from the chain's export.
 *   2. (RS4) An Overture place with the same phone and ZIP — exact.
 *   3. (RS4) An Overture place with the same phone, when exactly one place carries it — exact.
 *   4. The US Census geocoder. Spike S3 (1,541 of our addresses against their known exact point): an
 *      EXACT match is a median 124 m off and 484 m at p90, so `approximate`; a NON-EXACT match is 2.3 km
 *      off at p90, so only `city`.
 *   5. (RS4) The town centre — `city`.
 *   6. A person's pin — the database keeps it whatever the ladder says (0673).
 *
 * Pure: no clock, no I/O. The builder (`apps/api/src/modules/roadrepair/shopBuilder.ts`) gathers the
 * candidates and hands them here.
 */

export type LocationPrecision = "exact" | "approximate" | "city";
/** What the ladder above can place a shop by. */
export type LadderSource =
  | "fuel_station"
  | "overture_phone"
  | "census_exact"
  | "census_non_exact"
  | "city_centre"
  | "staff";
/**
 * Every `repair_shops.location_source` (0673's CHECK): the ladder's, plus an Overture place an org adopted (0763),
 * whose point is the open map's own, copied once as `exact` by the database — never something the ladder chooses.
 */
export type LocationSource = LadderSource | "overture_place";

export interface Placement {
  lat: number;
  lng: number;
  precision: LocationPrecision;
  source: LadderSource;
}

/** The chains whose service centres are placed by store number, as `fuel_stations.brand` spells them. */
export type ChainBrand = "loves" | "pilot";

export interface ChainStore {
  brand: ChainBrand;
  /** Without leading zeros — "0595" and "595" are one store. */
  storeNumber: string;
}

/**
 * A FleetPal location that is a chain's own store, read from its vendor's name and its own name.
 *
 * Measured 2026-11-30: Love's names its locations "Love's 0595 Gulfport", "Love's #335" or "Love's 368"
 * (708 of 713 carry a number); Pilot, Flying J and One9 share one store-number space (774 of 830 matched
 * `fuel_stations` by number with the state agreeing every time). The vendor's name decides the chain,
 * not the location's: a parts counter called "MARK - GLOVES" under Love's is still not a numbered store
 * unless it carries a number. TA Petro is deliberately absent — we hold no TA stations (TA's site terms
 * forbid copying its locator, research §3), so its stores are placed by the other rungs.
 */
export function chainStoreOf(vendorName: string | null, locationName: string | null): ChainStore | null {
  const vendor = (vendorName ?? "").toLowerCase();
  const brand: ChainBrand | null = /love'?s/.test(vendor) ? "loves" : /pilot|flying j/.test(vendor) ? "pilot" : null;
  if (!brand) return null;
  const m = /(?:^|[\s#])0*(\d{2,5})\b/.exec(locationName ?? "");
  if (!m) return null;
  return { brand, storeNumber: String(Number(m[1])) };
}

/** The `fuel_stations` brands that belong to each chain's store-number space. */
export const CHAIN_STATION_BRANDS: Record<ChainBrand, readonly string[]> = {
  loves: ["loves"],
  pilot: ["pilot", "flying_j", "one9"],
};

export type ShopKind = "shop" | "mobile" | "tow" | "chain_store";

/**
 * A hint for the search's "can it move?" filter, from names only — never proof of what a shop can do
 * (that is a claim, D-IRS7). Chain first: a Love's store is a chain store whatever its name says.
 */
export function shopKindOf(vendorName: string | null, locationName: string | null, chain: ChainStore | null): ShopKind {
  if (chain) return "chain_store";
  const text = `${vendorName ?? ""} ${locationName ?? ""}`.toLowerCase();
  if (/\btow(ing)?\b|wreck(er|ing)|\brecovery\b/.test(text)) return "tow";
  if (/\bmobile\b|road\s*service|roadside/.test(text)) return "mobile";
  return "shop";
}

/**
 * The address as the geocoder memo compares it: lower case, single spaces, five-digit ZIP. Two spellings
 * of one address ("9351 Canal Rd " / "9351 canal rd") are one key, so a cosmetic edit in FleetPal does not
 * re-geocode; a changed street or ZIP does. Null when there is no street — the Census geocoder needs one.
 */
export function addressKey(street: string | null, city: string | null, state: string | null, zip: string | null): string | null {
  const norm = (v: string | null) => (v ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const s = norm(street);
  if (!s) return null;
  return [s, norm(city), norm(state), norm(zip).slice(0, 5)].join("|");
}

export interface StationCandidate {
  lat: number;
  lng: number;
  /** True only when the station's coordinates came from the chain's own export (`coord_source = 'exact_export'`). */
  exact: boolean;
}

export interface CensusCandidate {
  lat: number;
  lng: number;
  /** Census's own match type: "Exact" or "Non_Exact". */
  exact: boolean;
}

export interface LadderInput {
  station?: StationCandidate | null;
  census?: CensusCandidate | null;
}

/** The first rung that answers, or null — a shop with no placement is listed, not mapped. */
export function placeShop(input: LadderInput): Placement | null {
  const { station, census } = input;
  if (station) return { lat: station.lat, lng: station.lng, precision: station.exact ? "exact" : "city", source: "fuel_station" };
  if (census) {
    return census.exact
      ? { lat: census.lat, lng: census.lng, precision: "approximate", source: "census_exact" }
      : { lat: census.lat, lng: census.lng, precision: "city", source: "census_non_exact" };
  }
  return null;
}
