import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { LOCALITY_COLUMNS, PLACE_COLUMNS, parseManifest, runOvertureLoad, toPlaceRow } from "./load.js";
import { assetNames, compareReleaseNames, newestTaggedRelease, pickAssets, releaseDate } from "./releases.js";

// Invented places only — the repository is public (no real business, phone or address).
const PLACES_CSV =
  `${PLACE_COLUMNS.join(",")}\n` +
  `p1,truck_repair,"Fixture Truck, Trailer & Tire",15550100001,1 Fixture Rd,Springfield,IL,62701,39.78,-89.65,0.91,open,meta|Overture\n` +
  `p2,towing_service,Fixture Tow,,,Springfield,IL,,39.8,-89.6,,,Overture\n` +
  `p3,tire_dealer_and_repair,"Fixture ""Big"" Tires",15550100003,2 Fixture Rd,Decatur,IL,62521,39.84,-88.95,0.5,permanently_closed,\n`;
const LOCALITIES_CSV = `${LOCALITY_COLUMNS.join(",")}\nl1,Springfield,IL,39.8,-89.6\nl2,Decatur,IL,39.84,-88.95\n`;
const REL = "2026-11-18.0";
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function fakeGitHub(opts: { tags?: string[]; manifest?: object; placesGz?: Buffer; omitAsset?: string } = {}) {
  const placesGz = opts.placesGz ?? gzipSync(PLACES_CSV);
  const localitiesGz = gzipSync(LOCALITIES_CSV);
  const names = assetNames(REL);
  const manifest = opts.manifest ?? {
    release: REL,
    places: { file: names.places, rows: 3, sha256: sha(gzipSync(PLACES_CSV)) },
    localities: { file: names.localities, rows: 2, sha256: sha(localitiesGz) },
  };
  const assets = Object.values(names)
    .filter((n) => n !== opts.omitAsset)
    .map((n) => ({ name: n, browser_download_url: `https://dl.test/${n}` }));
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(url);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.endsWith("/git/matching-refs/tags/overture-"))
      return json((opts.tags ?? [`overture-${REL}`, "overture-2026-10-21.0"]).map((t) => ({ ref: `refs/tags/${t}` })));
    if (url.includes("/releases/tags/")) return json({ tag_name: `overture-${REL}`, assets });
    if (url.endsWith(names.manifest)) return json(manifest);
    if (url.endsWith(names.places)) return new Response(new Uint8Array(placesGz));
    if (url.endsWith(names.localities)) return new Response(new Uint8Array(localitiesGz));
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function fakeDb(current: string | null, failOn?: string) {
  const rpcs: { fn: string; args: Record<string, unknown> }[] = [];
  const admin = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: current ? { release: current } : null, error: null }) }) }),
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === failOn) return { data: null, error: { message: `${fn} refused` } };
      if (fn === "overture_finish_release") return { data: { release: REL, places: 3, localities: 2, dropped: null }, error: null };
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
  return { admin, rpcs };
}

describe("release names and assets (pure)", () => {
  it("orders by date, then revision", () => {
    expect(["2026-11-18.1", "2026-10-21.0", "2026-11-18.0"].sort(compareReleaseNames)).toEqual(["2026-10-21.0", "2026-11-18.0", "2026-11-18.1"]);
  });
  it("finds the newest overture tag and ignores the release train's and malformed ones", () => {
    expect(newestTaggedRelease([{ ref: "refs/tags/overture-2026-10-21.0" }, { ref: "refs/tags/overture-2026-11-18.0" }, { ref: "refs/tags/overture-latest" }])).toBe("2026-11-18.0");
    expect(newestTaggedRelease([])).toBeNull();
  });
  it("reads the release day from its name", () => {
    expect(releaseDate("2026-11-18.0")?.toISOString()).toBe("2026-11-18T00:00:00.000Z");
    expect(releaseDate("nope")).toBeNull();
  });
  it("names the missing asset when a release is incomplete", () => {
    expect(pickAssets(REL, { assets: [] })).toEqual({ missing: Object.values(assetNames(REL)) });
  });
  it("refuses a manifest for another release or with a bad hash", () => {
    expect(() => parseManifest(REL, { release: "2026-10-21.0" })).toThrow(/expected 2026-11-18.0/);
    expect(() => parseManifest(REL, { release: REL, places: { file: "x", rows: 1, sha256: "abc" }, localities: {} })).toThrow(/places entry/);
  });
  it("maps a place record, splitting sources and reading numbers", () => {
    const r = toPlaceRow(["p", "truck_repair", "N", null, null, null, null, null, "39.5", "-89.1", null, null, "meta|Overture"]);
    expect(r).toMatchObject({ lat: 39.5, lng: -89.1, confidence: null, sources: ["meta", "Overture"], phone_digits: null });
  });
});

describe("runOvertureLoad", () => {
  it("loads a newer release: begin with the manifest's counts, stage every row, then flip", async () => {
    const gh = fakeGitHub();
    const db = fakeDb("2026-10-21.0");
    const r = await runOvertureLoad(db.admin, gh.impl);
    expect(r).toEqual({ outcome: "loaded", release: REL, previous: "2026-10-21.0", places: 3, localities: 2, dropped: null });
    expect(db.rpcs.map((c) => c.fn)).toEqual(["overture_begin_release", "overture_stage_places", "overture_stage_localities", "overture_finish_release"]);
    expect(db.rpcs[0]!.args).toEqual({ p_release: REL, p_places: 3, p_localities: 2 });
    const places = db.rpcs[1]!.args.p_rows as Record<string, unknown>[];
    expect(places.map((p) => p.overture_id)).toEqual(["p1", "p2", "p3"]);
    expect(places[0]).toMatchObject({ name: "Fixture Truck, Trailer & Tire", sources: ["meta", "Overture"], lat: 39.78 });
    expect(places[2]).toMatchObject({ name: 'Fixture "Big" Tires', sources: [], operating_status: "permanently_closed" });
    expect(places[1]).toMatchObject({ phone_digits: null, street: null, confidence: null });
  });

  it("does nothing when the serving release is already the newest", async () => {
    const db = fakeDb(REL);
    expect(await runOvertureLoad(db.admin, fakeGitHub().impl)).toEqual({ outcome: "up_to_date", current: REL });
    expect(db.rpcs).toEqual([]);
  });

  it("does nothing when no extract is published yet", async () => {
    const db = fakeDb(null);
    expect(await runOvertureLoad(db.admin, fakeGitHub({ tags: [] }).impl)).toEqual({ outcome: "nothing_published" });
    expect(db.rpcs).toEqual([]);
  });

  it("⚠ refuses a download whose SHA-256 differs from the manifest, before writing anything", async () => {
    const db = fakeDb(null);
    const r = await runOvertureLoad(db.admin, fakeGitHub({ placesGz: gzipSync(PLACES_CSV.slice(0, -40)) }).impl);
    expect(r).toMatchObject({ outcome: "failed", release: REL });
    expect((r as { error: string }).error).toMatch(/SHA-256/);
    expect(db.rpcs).toEqual([]);
  });

  it("⚠ refuses a CSV whose header changed, and never flips", async () => {
    const changed = gzipSync(PLACES_CSV.replace("phone_digits", "phone"));
    const names = assetNames(REL);
    const manifest = {
      release: REL,
      places: { file: names.places, rows: 3, sha256: sha(changed) },
      localities: { file: names.localities, rows: 2, sha256: sha(gzipSync(LOCALITIES_CSV)) },
    };
    const db = fakeDb(null);
    const r = await runOvertureLoad(db.admin, fakeGitHub({ placesGz: changed, manifest }).impl);
    expect((r as { error: string }).error).toMatch(/header/);
    expect(db.rpcs.map((c) => c.fn)).toEqual(["overture_begin_release"]);
  });

  it("⚠ a refused flip (OV003) is a failure — the serving release stays", async () => {
    const db = fakeDb("2026-10-21.0", "overture_finish_release");
    const r = await runOvertureLoad(db.admin, fakeGitHub().impl);
    expect(r).toMatchObject({ outcome: "failed", release: REL });
    expect((r as { error: string }).error).toMatch(/overture_finish_release refused/);
  });

  it("⚠ a release missing an asset is a failure, not 'nothing new'", async () => {
    const r = await runOvertureLoad(fakeDb(null).admin, fakeGitHub({ omitAsset: assetNames(REL).localities }).impl);
    expect(r).toMatchObject({ outcome: "failed" });
    expect((r as { error: string }).error).toMatch(/missing assets/);
  });

  it("⚠ GitHub unreadable is a failure, not 'nothing published'", async () => {
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    expect(await runOvertureLoad(fakeDb(null).admin, down)).toMatchObject({ outcome: "failed", release: null });
  });
});
