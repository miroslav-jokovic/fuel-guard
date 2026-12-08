/**
 * The Overture loader (RW-S1a = REPAIR-SEARCH-PLAN RS4, §5.3; migration 0739's four functions).
 *
 * One run: find the newest published extract; if it is newer than the release serving, download its three assets,
 * check each file's SHA-256 against the manifest, then stream the two CSVs into the database 1,000 rows a call and
 * flip. The search keeps reading the current release the whole time (the rows are staged under their own release
 * key), and the flip refuses a load whose counts differ from the manifest's (OV003) — so a failed run, at any step,
 * leaves the current release serving and the next run starts the load again from `begin`.
 *
 * ── WHAT IS CHECKED BEFORE A ROW IS WRITTEN ──────────────────────────────────────────────────────────────────────
 *   1. Integrity: each CSV's SHA-256 equals the manifest's. A truncated or swapped download is refused whole.
 *   2. Shape: each CSV's header is exactly the column list below. A changed extract fails loudly, never loads
 *      columns into the wrong fields.
 *   3. Completeness: the database counts the staged rows at the flip against the manifest (OV003).
 * The extract's own filters (scripts/overture/extract.sql) and the table CHECKs hold the values.
 *
 * Memory: a gzip asset is held whole to hash it (6.4 MB places, 5.7 MB localities for 2026-11-18.0); the
 * uncompressed text is streamed and never held, and at most one 1,000-row batch is in memory at a time.
 */
import { createHash } from "node:crypto";
import { createGunzip } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CsvReader } from "./csv.js";
import { findNewestPublished, compareReleaseNames, type Fetch, type OvertureAsset, type PublishedRelease } from "./releases.js";

const BATCH = 1_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export const PLACE_COLUMNS = [
  "overture_id", "category", "name", "phone_digits", "street", "city", "region", "zip",
  "lat", "lng", "confidence", "operating_status", "sources",
] as const;
export const LOCALITY_COLUMNS = ["overture_id", "name", "region", "lat", "lng"] as const;

export interface OvertureManifest {
  release: string;
  places: { file: string; rows: number; sha256: string };
  localities: { file: string; rows: number; sha256: string };
}

export type OvertureLoadResult =
  | { outcome: "nothing_published" }
  | { outcome: "up_to_date"; current: string }
  | { outcome: "loaded"; release: string; previous: string | null; places: number; localities: number; dropped: string | null }
  | { outcome: "failed"; release: string | null; error: string };

/** The manifest the workflow writes, checked field by field. Pure. */
export function parseManifest(release: string, body: unknown): OvertureManifest {
  const m = body as Partial<OvertureManifest> | null;
  const file = (f: unknown, name: string) => {
    const x = f as { file?: unknown; rows?: unknown; sha256?: unknown } | undefined;
    if (!x || typeof x.file !== "string" || !Number.isInteger(x.rows) || (x.rows as number) < 0 || typeof x.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(x.sha256)) {
      throw new Error(`manifest ${name} entry is malformed`);
    }
    return { file: x.file, rows: x.rows as number, sha256: x.sha256 };
  };
  if (!m || m.release !== release) throw new Error(`manifest names release ${String(m?.release)}, expected ${release}`);
  return { release, places: file(m.places, "places"), localities: file(m.localities, "localities") };
}

const num = (v: string | null): number | null => (v === null ? null : Number(v));

/** One CSV record of the places file → the staging function's row. Pure. */
export function toPlaceRow(v: (string | null)[]): Record<string, unknown> {
  const [overture_id, category, name, phone_digits, street, city, region, zip, lat, lng, confidence, operating_status, sources] = v;
  return {
    overture_id, category, name, phone_digits, street, city, region, zip,
    lat: num(lat ?? null), lng: num(lng ?? null), confidence: num(confidence ?? null), operating_status,
    sources: sources ? sources.split("|") : [],
  };
}

/** One CSV record of the localities file → the staging function's row. Pure. */
export function toLocalityRow(v: (string | null)[]): Record<string, unknown> {
  const [overture_id, name, region, lat, lng] = v;
  return { overture_id, name, region, lat: num(lat ?? null), lng: num(lng ?? null) };
}

async function download(fetchImpl: Fetch, asset: OvertureAsset): Promise<Buffer> {
  const res = await fetchImpl(asset.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`download of ${asset.name} failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function checkHash(buf: Buffer, want: string, name: string): void {
  const got = createHash("sha256").update(buf).digest("hex");
  if (got !== want) throw new Error(`${name}: SHA-256 ${got} does not match the manifest's ${want}`);
}

/** Streams one gzip CSV into its staging function, BATCH rows a call. Returns the rows read. */
async function stage(
  admin: SupabaseClient,
  fn: "overture_stage_places" | "overture_stage_localities",
  release: string,
  gz: Buffer,
  columns: readonly string[],
  toRow: (v: (string | null)[]) => Record<string, unknown>,
): Promise<number> {
  const reader = new CsvReader();
  let header: (string | null)[] | null = null;
  let batch: Record<string, unknown>[] = [];
  let rows = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    const { error } = await admin.rpc(fn, { p_release: release, p_rows: batch });
    if (error) throw new Error(`${fn}: ${error.message}`);
    batch = [];
  };
  const take = async (records: (string | null)[][]) => {
    for (const r of records) {
      if (!header) {
        header = r;
        if (r.join(",") !== columns.join(",")) throw new Error(`${fn}: the CSV header is ${r.join(",")}, expected ${columns.join(",")}`);
        continue;
      }
      if (r.length !== columns.length) throw new Error(`${fn}: record ${rows + 1} has ${r.length} fields, expected ${columns.length}`);
      batch.push(toRow(r));
      rows++;
      if (batch.length === BATCH) await flush();
    }
  };
  // The whole verified download is already in memory, so it is written to the gunzip stream in one piece.
  const text = createGunzip();
  text.end(gz);
  text.setEncoding("utf8");
  for await (const chunk of text) await take(reader.push(chunk as string));
  await take(reader.end());
  await flush();
  return rows;
}

async function currentRelease(admin: SupabaseClient): Promise<string | null> {
  const { data, error } = await admin.from("overture_releases").select("release").eq("state", "current").maybeSingle();
  if (error) throw new Error(`overture_releases read failed: ${error.message}`);
  return (data as { release: string } | null)?.release ?? null;
}

/** Load one published release, whatever is serving. Throws on any failure; the current release keeps serving. */
export async function loadPublishedRelease(admin: SupabaseClient, fetchImpl: Fetch, pub: PublishedRelease) {
  const manifestRes = await fetchImpl(pub.manifest.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!manifestRes.ok) throw new Error(`manifest download failed: HTTP ${manifestRes.status}`);
  const manifest = parseManifest(pub.release, await manifestRes.json());

  const placesGz = await download(fetchImpl, pub.places);
  checkHash(placesGz, manifest.places.sha256, pub.places.name);
  const localitiesGz = await download(fetchImpl, pub.localities);
  checkHash(localitiesGz, manifest.localities.sha256, pub.localities.name);

  const begin = await admin.rpc("overture_begin_release", {
    p_release: pub.release,
    p_places: manifest.places.rows,
    p_localities: manifest.localities.rows,
  });
  if (begin.error) throw new Error(`overture_begin_release: ${begin.error.message}`);
  await stage(admin, "overture_stage_places", pub.release, placesGz, PLACE_COLUMNS, toPlaceRow);
  await stage(admin, "overture_stage_localities", pub.release, localitiesGz, LOCALITY_COLUMNS, toLocalityRow);
  const fin = await admin.rpc("overture_finish_release", { p_release: pub.release });
  if (fin.error) throw new Error(`overture_finish_release: ${fin.error.message}`);
  return fin.data as { release: string; places: number; localities: number; dropped: string | null };
}

/** One scheduled run: load the newest published release when it is newer than the one serving. Never throws. */
export async function runOvertureLoad(
  admin: SupabaseClient,
  fetchImpl: Fetch = fetch,
  repository?: string,
): Promise<OvertureLoadResult> {
  let release: string | null = null;
  try {
    const pub = await findNewestPublished(fetchImpl, repository);
    if (!pub) return { outcome: "nothing_published" };
    release = pub.release;
    const current = await currentRelease(admin);
    if (current && compareReleaseNames(pub.release, current) <= 0) return { outcome: "up_to_date", current };
    const done = await loadPublishedRelease(admin, fetchImpl, pub);
    return { outcome: "loaded", release: done.release, previous: current, places: done.places, localities: done.localities, dropped: done.dropped };
  } catch (e) {
    return { outcome: "failed", release, error: e instanceof Error ? e.message : String(e) };
  }
}
