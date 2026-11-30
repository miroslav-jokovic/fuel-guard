import { haversineMiles, type MedstopSite } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { hereDiscoverPlaces, hereGeocode, type HerePlace } from "../../lib/hereGeocode.js";

/**
 * A collection site's phone, opening hours and distance, which Med-Stop's site search does not send
 * (live API 5.0.1, measured 2026-11-30: the row is `id, text, pref, name, address, city, state, zip,
 * rating, requests`, and no read of one site exists). The office reads them on Med-Stop's dashboard, which
 * sees Med-Stop's own records; through the API key the only phone is on an order already placed.
 *
 * ⚠ Workaround, ruled by the owner 2026-11-30 ("we just need the phone displayed and better filtering"): the
 * phone and hours come from HERE's listing of the place at the site's address, not from Med-Stop. What it works
 * around is MEDSTOP-PLAN.md Q-MSO5; Med-Stop adding phone, hours and distance to `/Request/location` removes it.
 *
 * Matching is strict, because a wrong phone is worse than none: a HERE place counts only when its street number
 * AND ZIP equal the site's, and its phone is taken only when the place is a business (not a bare address) whose
 * name carries the site's brand — the first distinctive word of its name. Measured on the 30 sites near ZIP 60601: 19 phones, and
 * "MED-STOP O'HARE" — whose address match is the office building "O'Hare Tech Center" — rightly gets none.
 * The distance is a straight line from the search's centre, from the address match or a geocode of the address.
 */
export interface SiteDetails {
  phone: string | null;
  hours: string[];
  position: { lat: number; lng: number } | null;
}

// Words that say what a clinic IS, not which one — sharing one of these proves nothing.
const GENERIC = new Set([
  "med", "medical", "ctr", "center", "centre", "health", "hlth", "occupational", "occupation", "occ", "services", "service",
  "care", "urgent", "clinic", "clinics", "lab", "labs", "laboratory", "testing", "test", "drug", "inc", "llc", "the", "and",
  "of", "at", "ste", "suite", "corp", "company", "group", "partners", "associates",
]);
export const nameWords = (name: string): string[] =>
  name
    .toLowerCase()
    .replace(/['`’]/g, "")
    .replace(/med[\s-]?stop/g, "medstop")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !GENERIC.has(w));

const houseNumberOf = (address: string | null): string | null => address?.trim().split(/\s+/)[0]?.replace(/[^0-9a-z]/gi, "").toLowerCase() || null;

/** The place at this site's address, and — only if it is plainly the same business — its phone and hours. */
export function matchSite(site: Pick<MedstopSite, "name" | "address" | "zip">, places: HerePlace[]): SiteDetails {
  const num = houseNumberOf(site.address);
  const zip = site.zip?.slice(0, 5) ?? null;
  const atAddress = places.filter((p) => num && zip && p.houseNumber?.replace(/[^0-9a-z]/gi, "").toLowerCase() === num && p.postalCode?.slice(0, 5) === zip);
  // The BRAND — the site name's first distinctive word — must be in the listing's name. Any shared word was not
  // enough: "MED-STOP O`HARE" shares "ohare" with "O'Hare Tech Center", the building it is in (measured).
  const brand = nameWords(site.name)[0];
  const same = brand ? atAddress.find((p) => p.resultType === "place" && nameWords(p.title).includes(brand)) : undefined;
  return {
    phone: same?.phone ?? null,
    hours: same?.hours ?? [],
    position: same?.position ?? atAddress.find((p) => p.position)?.position ?? null,
  };
}

const TTL_MS = 7 * 24 * 3600_000;
const MAX_CACHED = 5000;
const cache = new Map<string, { at: number; details: SiteDetails }>();

async function detailsOf(env: Env, site: MedstopSite, origin: { lat: number; lng: number }): Promise<SiteDetails> {
  const hit = cache.get(site.id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.details;
  const where = [site.address, site.city, site.state, site.zip].filter(Boolean).join(" ");
  const details = matchSite(site, await hereDiscoverPlaces(env, `${site.name} ${where}`, origin));
  if (!details.position && where) details.position = await hereGeocode(env, where);
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
  cache.set(site.id, { at: Date.now(), details });
  return details;
}

/** The sites with phone, hours and miles from `origin` added; HERE failing leaves those empty, never the list. */
export async function withSiteDetails(env: Env, sites: MedstopSite[], origin: { lat: number; lng: number } | null): Promise<MedstopSite[]> {
  if (!origin || !env.HERE_API_KEY) return sites;
  const out: MedstopSite[] = [];
  // Six at a time: HERE's per-second limit answers 429 to a burst of 30 (hereGet retries, but slower).
  for (let i = 0; i < sites.length; i += 6) {
    const batch = sites.slice(i, i + 6);
    const found = await Promise.all(batch.map((s) => detailsOf(env, s, origin).catch(() => null)));
    batch.forEach((s, j) => {
      const d = found[j];
      const miles = d?.position ? Math.round(haversineMiles(origin.lat, origin.lng, d.position.lat, d.position.lng) * 10) / 10 : null;
      out.push({ ...s, phone: d?.phone ?? null, hours: d?.hours ?? [], miles });
    });
  }
  return out;
}

export const clearSiteDetailsCache = (): void => cache.clear();
