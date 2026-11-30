/**
 * The US Census Bureau's batch geocoder (REPAIR-SEARCH-PLAN.md §5.2 rung 4).
 *
 * Free, no key, up to 10,000 addresses per file, and its results may be kept: the Census API terms
 * restrict re-identification and misattribution, not storage (read 2026-11-30,
 * census.gov/data/developers/about/terms-of-service.html). The terms ask apps to show "This product uses
 * the Census Bureau Data API but is not endorsed or certified by the Census Bureau" — the shop drawer
 * carries it wherever a location came from here (RS7).
 *
 * Its accuracy is what decides how we label its answer, measured (spike S3, 1,541 of our own repair
 * addresses against their known exact point): an EXACT match is a median 124 m off and 484 m at p90; a
 * NON-EXACT match is 2.3 km off at p90; 32 % do not match at all. `locate.ts` turns that into precision.
 *
 * What is sent: a shop's street, city, state and ZIP — a third party's public business address, nothing
 * about our trucks, drivers or loads (plan §8.4).
 */

const ENDPOINT = "https://geocoding.geo.census.gov/geocoder/locations/addressbatch";
/** The service's own ceiling per file. */
export const CENSUS_BATCH_MAX = 10_000;
/** A 1,500-address file answered in under a minute on 2026-11-30; three minutes is the outer bound. */
const TIMEOUT_MS = 180_000;

export interface CensusAddress {
  id: string;
  street: string;
  city: string;
  state: string;
  zip: string;
}

export interface CensusMatch {
  lat: number;
  lng: number;
  exact: boolean;
}

/** One CSV field, quoted when it must be. */
const csvField = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Parse one line of the service's CSV answer (it quotes every field; a comma may sit inside one). */
export function parseCensusLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * The answer, id → match. An id that is absent did not match (or tied) — which the caller records as
 * "tried" so it is not sent again until its address changes (0673 `geocoded_address`).
 *
 * The response rows are: id, input address, "Match" | "No_Match" | "Tie", "Exact" | "Non_Exact",
 * matched address, "lng,lat", TIGER line id, side.
 */
export function parseCensusBatch(body: string): Map<string, CensusMatch> {
  const out = new Map<string, CensusMatch>();
  for (const raw of body.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const f = parseCensusLine(raw);
    if (f[2] !== "Match" || !f[5]) continue;
    const [lngText, latText] = f[5].split(",");
    const lat = Number(latText);
    const lng = Number(lngText);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    out.set(f[0]!, { lat, lng, exact: f[3] === "Exact" });
  }
  return out;
}

/**
 * Geocode up to `CENSUS_BATCH_MAX` addresses in one request. Throws on a transport failure or a non-200
 * answer, so the builder can leave every shop's memo untouched and try again next run rather than
 * recording a failure as "no match".
 */
export async function censusGeocodeBatch(addresses: readonly CensusAddress[], fetchImpl: typeof fetch = fetch): Promise<Map<string, CensusMatch>> {
  if (addresses.length === 0) return new Map();
  if (addresses.length > CENSUS_BATCH_MAX) throw new Error(`census geocoder: ${addresses.length} addresses exceed one file's ${CENSUS_BATCH_MAX}`);
  const csv = addresses.map((a) => [a.id, a.street, a.city, a.state, a.zip].map(csvField).join(",")).join("\n");
  const form = new FormData();
  form.set("benchmark", "Public_AR_Current");
  form.set("addressFile", new Blob([csv], { type: "text/csv" }), "addresses.csv");
  const res = await fetchImpl(ENDPOINT, { method: "POST", body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`census geocoder answered ${res.status}`);
  return parseCensusBatch(await res.text());
}
