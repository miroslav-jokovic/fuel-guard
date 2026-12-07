/**
 * Where a published Overture extract is found (RW-S1a, REPAIR-SEARCH-PLAN §5.3, D-IRS10).
 *
 * The monthly workflow (`.github/workflows/overture-places.yml`) publishes each extract as the GitHub release
 * `overture-<Overture release>` of this public repository, with three assets: the places CSV, the localities CSV and
 * a manifest that states each file's row count and SHA-256. Nothing here needs a key.
 *
 * ── WHY TAGS, NOT THE RELEASE LIST ───────────────────────────────────────────────────────────────────────────────
 * The repository's release list is newest-first and dominated by the nightly `v*` release train (114 releases on
 * 2026-12-07), so a monthly Overture release falls off its first page within weeks. The tag namespace is exact:
 * `git/matching-refs/tags/overture-` lists every Overture tag in one call (the same read `lib/releaseVersion.ts`
 * makes for `v`), and the newest one is then fetched by tag.
 */
import { RELEASE_REPOSITORY } from "../../lib/releaseVersion.js";

const TIMEOUT_MS = 15_000;
const TAG_PREFIX = "overture-";
/** Overture's release names: `2026-11-18.0`. The table's CHECK holds the same pattern. */
const RELEASE_NAME = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/;

export interface OvertureAsset {
  name: string;
  url: string;
}

export interface PublishedRelease {
  release: string;
  places: OvertureAsset;
  localities: OvertureAsset;
  manifest: OvertureAsset;
}

/** The asset names the workflow writes for one release. Pure. */
export function assetNames(release: string): { places: string; localities: string; manifest: string } {
  return {
    places: `overture-us-repair-${release}.csv.gz`,
    localities: `overture-us-localities-${release}.csv.gz`,
    manifest: `overture-${release}.manifest.json`,
  };
}

/** Orders release names by date, then by the `.N` revision. Pure; non-release names sort first. */
export function compareReleaseNames(a: string, b: string): number {
  const pa = RELEASE_NAME.exec(a);
  const pb = RELEASE_NAME.exec(b);
  if (!pa || !pb) return pa ? 1 : pb ? -1 : 0;
  for (let i = 1; i <= 4; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  return 0;
}

/** The newest Overture release named by a `matching-refs` answer, or null. Pure. */
export function newestTaggedRelease(refs: readonly { ref?: unknown }[]): string | null {
  const names = refs
    .map((r) => (typeof r.ref === "string" ? r.ref.replace(/^refs\/tags\//, "") : ""))
    .filter((t) => t.startsWith(TAG_PREFIX))
    .map((t) => t.slice(TAG_PREFIX.length))
    .filter((n) => RELEASE_NAME.test(n));
  return names.sort(compareReleaseNames).at(-1) ?? null;
}

/** The day an Overture release was cut, from its name (UTC midnight). Pure. */
export function releaseDate(release: string): Date | null {
  const m = RELEASE_NAME.exec(release);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
}

/** A release's three assets from GitHub's release object, or why it is not usable. Pure. */
export function pickAssets(release: string, body: unknown): PublishedRelease | { missing: string[] } {
  const want = assetNames(release);
  const assets = (body as { assets?: { name?: unknown; browser_download_url?: unknown }[] } | null)?.assets ?? [];
  const find = (name: string): OvertureAsset | null => {
    const a = assets.find((x) => x.name === name && typeof x.browser_download_url === "string");
    return a ? { name, url: a.browser_download_url as string } : null;
  };
  const places = find(want.places);
  const localities = find(want.localities);
  const manifest = find(want.manifest);
  if (!places || !localities || !manifest) {
    return { missing: Object.values(want).filter((n) => !assets.some((a) => a.name === n)) };
  }
  return { release, places, localities, manifest };
}

export type Fetch = typeof fetch;

/**
 * The newest published Overture extract. `null` when none is published yet; throws when GitHub cannot be read, so a
 * failed read is never mistaken for "nothing new".
 */
export async function findNewestPublished(
  fetchImpl: Fetch,
  repository: string = RELEASE_REPOSITORY,
): Promise<PublishedRelease | null> {
  const base = `https://api.github.com/repos/${repository}`;
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "silvicom-360-overture-loader" };
  const refsRes = await fetchImpl(`${base}/git/matching-refs/tags/${TAG_PREFIX}`, {
    headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!refsRes.ok) throw new Error(`GitHub tags read failed: HTTP ${refsRes.status}`);
  const release = newestTaggedRelease((await refsRes.json()) as { ref?: unknown }[]);
  if (!release) return null;

  const relRes = await fetchImpl(`${base}/releases/tags/${TAG_PREFIX}${release}`, {
    headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // A tag whose release is not published yet (the workflow creates the tag with the release) is "not yet".
  if (relRes.status === 404) return null;
  if (!relRes.ok) throw new Error(`GitHub release read failed: HTTP ${relRes.status}`);
  const picked = pickAssets(release, await relRes.json());
  if ("missing" in picked) throw new Error(`Overture release ${release} is missing assets: ${picked.missing.join(", ")}`);
  return picked;
}
