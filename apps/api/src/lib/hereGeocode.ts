/**
 * Forward/reverse geocoding + POI discovery via HERE (reuses HERE_API_KEY — same provider as routing, no
 * extra billing). Used to place Pilot sites, which arrive as city+state only in the daily price report.
 *
 * Bulk geocoding hits HERE's per-second rate limit, which returns HTTP 429; every helper here retries 429/5xx
 * with exponential backoff so a burst self-paces instead of dropping sites. Best-effort: null after retries.
 */
import type { Env } from "../env.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET a HERE JSON endpoint with retry on 429 / 5xx. Returns parsed JSON, or null on a hard failure. */
async function hereGet(url: string, attempts = 5): Promise<unknown | null> {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (res.status === 429 || res.status >= 500) {
        await sleep(Math.min(8000, 400 * 2 ** i)); // 400,800,1600,3200,6400ms
        continue;
      }
      if (!res.ok) return null;
      return await res.json();
    } catch {
      await sleep(Math.min(8000, 400 * 2 ** i));
    }
  }
  return null;
}

export async function hereGeocode(env: Env, query: string): Promise<{ lat: number; lng: number } | null> {
  if (!env.HERE_API_KEY) return null;
  const q = query.trim();
  if (!q) return null;
  const url =
    `https://geocode.search.hereapi.com/v1/geocode?q=${encodeURIComponent(q)}` +
    `&in=countryCode:USA,CAN&limit=1&apiKey=${encodeURIComponent(env.HERE_API_KEY)}`;
  const body = (await hereGet(url)) as { items?: Array<{ position?: { lat?: number; lng?: number } }> } | null;
  const pos = body?.items?.[0]?.position;
  return pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lng) ? { lat: pos.lat!, lng: pos.lng! } : null;
}

/** POI search near a focus point — finds a named place (a Pilot Travel Center) that /geocode can't resolve. */
export async function hereDiscover(env: Env, q: string, at: { lat: number; lng: number }, radiusM = 25000): Promise<{ lat: number; lng: number } | null> {
  if (!env.HERE_API_KEY) return null;
  const url =
    `https://discover.search.hereapi.com/v1/discover?q=${encodeURIComponent(q)}` +
    `&in=circle:${at.lat},${at.lng};r=${radiusM}&limit=1&apiKey=${encodeURIComponent(env.HERE_API_KEY)}`;
  const body = (await hereGet(url)) as { items?: Array<{ position?: { lat?: number; lng?: number } }> } | null;
  const pos = body?.items?.[0]?.position;
  return pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lng) ? { lat: pos.lat!, lng: pos.lng! } : null;
}

/** One place HERE's /discover answers, with what the Med-Stop site details read (contacts, opening hours). */
export interface HerePlace {
  title: string;
  resultType: string | null;
  position: { lat: number; lng: number } | null;
  houseNumber: string | null;
  postalCode: string | null;
  phone: string | null;
  hours: string[];
}

/** Up to `limit` places for a free-text query ranked around `at`. Best-effort: [] on failure or without a key. */
export async function hereDiscoverPlaces(env: Env, q: string, at: { lat: number; lng: number }, limit = 5): Promise<HerePlace[]> {
  if (!env.HERE_API_KEY) return [];
  const url =
    `https://discover.search.hereapi.com/v1/discover?q=${encodeURIComponent(q)}` +
    `&at=${at.lat},${at.lng}&limit=${limit}&apiKey=${encodeURIComponent(env.HERE_API_KEY)}`;
  type Item = {
    title?: string; resultType?: string; position?: { lat?: number; lng?: number };
    address?: { houseNumber?: string; postalCode?: string };
    contacts?: Array<{ phone?: Array<{ value?: string }> }>;
    openingHours?: Array<{ text?: string[] }>;
  };
  const body = (await hereGet(url)) as { items?: Item[] } | null;
  return (body?.items ?? []).map((i) => ({
    title: i.title ?? "",
    resultType: i.resultType ?? null,
    position: Number.isFinite(i.position?.lat) && Number.isFinite(i.position?.lng) ? { lat: i.position!.lat!, lng: i.position!.lng! } : null,
    houseNumber: i.address?.houseNumber ?? null,
    postalCode: i.address?.postalCode ?? null,
    phone: i.contacts?.flatMap((c) => c.phone ?? []).map((p) => p.value).find((v): v is string => Boolean(v)) ?? null,
    hours: i.openingHours?.[0]?.text?.filter(Boolean) ?? [],
  }));
}

/** Reverse-geocode a coordinate to a human address label via HERE. Best-effort. */
export async function hereReverseGeocode(env: Env, lat: number, lng: number): Promise<string | null> {
  if (!env.HERE_API_KEY) return null;
  const url = `https://revgeocode.search.hereapi.com/v1/revgeocode?at=${lat},${lng}&limit=1&apiKey=${encodeURIComponent(env.HERE_API_KEY)}`;
  const body = (await hereGet(url)) as { items?: Array<{ address?: { label?: string }; title?: string }> } | null;
  return body?.items?.[0]?.address?.label ?? body?.items?.[0]?.title ?? null;
}

/**
 * Reverse-geocode a coordinate to its US/CA state code (e.g. "CA"). Best-effort → null on failure.
 * Used to locate where a route crosses into an avoided state (California-border top-off).
 */
export async function hereReverseGeocodeState(env: Env, lat: number, lng: number): Promise<string | null> {
  if (!env.HERE_API_KEY) return null;
  const url = `https://revgeocode.search.hereapi.com/v1/revgeocode?at=${lat},${lng}&limit=1&apiKey=${encodeURIComponent(env.HERE_API_KEY)}`;
  const body = (await hereGet(url)) as { items?: Array<{ address?: { stateCode?: string } }> } | null;
  const code = body?.items?.[0]?.address?.stateCode;
  return code ? code.toUpperCase() : null;
}
