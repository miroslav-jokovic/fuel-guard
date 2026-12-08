import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPaged, type MapBox, type OvertureCategory, type PlaceRecord } from "@silvicom/shared";
import { releaseDate } from "./releases.js";

/**
 * The serving Overture release's places inside a map box (RW-S1b = REPAIR-SEARCH-PLAN RS6, §6.6). The repair
 * search asks here rather than reading `overture_places` itself (docs/ARCHITECTURE.md D-ARC3).
 *
 * ── GLOBAL, SO NO ORG FILTER ─────────────────────────────────────────────────────────────────────────────
 * 0739's tables hold Overture's open data for everyone and no tenant's rows (RLS on, service role only). The
 * reader therefore filters by release and box, never by org — the one exemption a caller's `expectOrgScoped`
 * names.
 *
 * ── ONLY THE SERVING RELEASE ─────────────────────────────────────────────────────────────────────────────
 * A loading release is half a table and the previous one is kept only to compare against (0739 §4). The box
 * query is served by `idx_overture_places_box (release, lat, lng)`.
 */

export interface OvertureRelease {
  release: string;
  /** The day Overture cut the release, ISO — the age every Overture fact is shown with (D-IRS7). */
  asOf: string;
}

/** The release search reads, or null when none has loaded yet (then the search answers from our shops alone, §8.1). */
export async function readCurrentOvertureRelease(admin: SupabaseClient): Promise<OvertureRelease | null> {
  const { data, error } = await admin.from("overture_releases").select("release").eq("state", "current").maybeSingle();
  if (error) throw new Error(`overture_releases: ${error.message}`);
  const release = (data as { release: string } | null)?.release;
  if (!release) return null;
  const day = releaseDate(release);
  if (!day) throw new Error(`overture_releases: unreadable release name ${release}`);
  return { release, asOf: day.toISOString() };
}

interface PlaceRow {
  overture_id: string;
  category: OvertureCategory;
  name: string;
  phone_digits: string | null;
  street: string | null;
  city: string | null;
  region: string | null;
  zip: string | null;
  lat: number;
  lng: number;
  confidence: number | null;
  operating_status: PlaceRecord["operatingStatus"];
}

export async function readOverturePlacesNear(
  admin: SupabaseClient,
  release: string,
  box: MapBox,
  categories: readonly OvertureCategory[],
): Promise<PlaceRecord[]> {
  if (categories.length === 0) return [];
  // Paged: a 150-mile box around a city holds more than PostgREST's 1,000-row page.
  const rows = await fetchAllPaged<PlaceRow>((from, to) =>
    admin
      .from("overture_places")
      .select("overture_id, category, name, phone_digits, street, city, region, zip, lat, lng, confidence, operating_status")
      .eq("release", release)
      .gte("lat", box.minLat)
      .lte("lat", box.maxLat)
      .gte("lng", box.minLng)
      .lte("lng", box.maxLng)
      .in("category", [...categories])
      .order("overture_id")
      .range(from, to),
  );
  return rows.map((r) => ({
    overtureId: r.overture_id,
    category: r.category,
    name: r.name,
    phoneDigits: r.phone_digits,
    street: r.street,
    city: r.city,
    region: r.region,
    zip: r.zip,
    lat: r.lat,
    lng: r.lng,
    confidence: r.confidence,
    operatingStatus: r.operating_status,
  }));
}
