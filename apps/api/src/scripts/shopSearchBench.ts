/**
 * p95 of the repair search on a production-sized database (RW-S1b = REPAIR-SEARCH-PLAN RS6 §6.6: p95 ≤ 800 ms).
 *
 *   pnpm --filter @silvicom/api exec tsx src/scripts/shopSearchBench.ts [--searches 300] [--rtt-ms 0,20,40]
 *
 * ── WHAT IS REAL ──────────────────────────────────────────────────────────────────────────────────────────
 * Every migration in `supabase/migrations/`, applied to PGlite (the real planner and 0739's / 0673's indexes);
 * the search's own code unchanged — `searchRepairShops`, `overture`'s `readCurrentOvertureRelease` and
 * `readOverturePlacesNear`, and 0674's `fleetpal_repairs_at_locations` for "used before". A small adapter turns
 * the supabase-js calls those make into the SQL PostgREST would run, and can add a fixed delay per call
 * (`--rtt-ms`) for the API ↔ database round trip, which PGlite has none of.
 *
 * ── WHAT IS SYNTHETIC, AND WHY IT IS SHAPED LIKE PRODUCTION ─────────────────────────────────────────────────
 * The data is generated here, from a fixed seed, and never written to the repository (it is public): invented
 * names and numbers at invented points. Its SIZES are production's, measured 2026-12-08: 2,745 shops (1,363
 * exact, 437 approximate, 165 city, 780 unplaced; 1,530 chain stores, 1,029 shops, 128 tow, 58 mobile), 4,576
 * repair purchase orders across 797 used stores, and §1.4's 86,127 Overture places by category. Its SHAPE is
 * metro clusters plus a thin rural spread, with one metro holding 6 % of everything — a denser worst case than
 * any one real metro — and 30 % of shops with an Overture twin on the same lot (the dedupe path).
 *
 * ── WHAT IT DOES NOT MEASURE ───────────────────────────────────────────────────────────────────────────────
 * FleetPal's VMRS code lookup is answered from memory here; in production it is `vmrs.ts`'s one-hour cache, and a
 * cold miss is a live FleetPal call (10 s deadline) the first search near a store pays once an hour.
 */
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { COMEBACK_DAYS, REPAIR_CHIPS, summariseUsedBefore, type RepairAtLocationRow } from "@silvicom/shared";
import { readCurrentOvertureRelease, readOverturePlacesNear } from "../modules/overture/index.js";
import { searchRepairShops } from "../modules/roadrepair/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const arg = (name: string, dflt: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : dflt;
};
const SEARCHES = Number(arg("searches", "300"));
const RTTS = arg("rtt-ms", "0,20,40").split(",").map(Number);

// ── deterministic randomness ─────────────────────────────────────────────────────────────────────────────
let state = 20261208;
const rnd = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;

const METROS = Array.from({ length: 60 }, () => ({ lat: 29 + rnd() * 18, lng: -121 + rnd() * 48 }));
const HEAVY = METROS[0]!;
/** 6 % in the heavy metro (σ 30 mi), 60 % in the others (σ 25 mi), the rest spread over the lower 48. */
function point(): { lat: number; lng: number } {
  const r = rnd();
  const around = (c: { lat: number; lng: number }, sigmaMiles: number) => ({
    lat: c.lat + (gauss() * sigmaMiles) / 69.05,
    lng: c.lng + (gauss() * sigmaMiles) / (69.05 * Math.cos((c.lat * Math.PI) / 180)),
  });
  if (r < 0.06) return around(HEAVY, 30);
  if (r < 0.66) return around(pick(METROS.slice(1)), 25);
  return { lat: 26 + rnd() * 22, lng: -122 + rnd() * 52 };
}
const phone = () => `+1${200 + Math.floor(rnd() * 790)}${String(Math.floor(rnd() * 1e7)).padStart(7, "0")}`;

// ── the database ─────────────────────────────────────────────────────────────────────────────────────────
async function boot(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pg_trgm } });
  await db.exec(`
    create schema if not exists auth; create table auth.users (id uuid primary key default gen_random_uuid(), email text);
    create schema if not exists storage;
    create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint,
      allowed_mime_types text[], owner uuid, created_at timestamptz default now(), updated_at timestamptz default now());
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid,
      owner_id text, created_at timestamptz default now());
    alter table storage.objects enable row level security;
    create or replace function storage.foldername(name text) returns text[] language sql immutable as $fn$
      select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]; $fn$;
    create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
    create role supabase_auth_admin nologin; create role authenticated nologin; create role anon nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public, storage to anon, authenticated, service_role;`);
  const dir = join(ROOT, "supabase/migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(join(dir, f), "utf8").replace(/create extension if not exists pgcrypto;?/gi, ""));
  }
  return db;
}

const CATEGORY_COUNTS: [string, number][] = [
  ["truck_repair", 12_692], ["towing_service", 26_451], ["tire_dealer_and_repair", 38_893], ["truck_dealer", 5_721],
  ["roadside_assistance", 1_213], ["trailer_repair", 764], ["truck_stop", 393],
];
const SHOP_PRECISION: [string, string, number][] = [["exact", "fuel_station", 1_363], ["approximate", "census_exact", 437], ["city", "census_non_exact", 165]];
const SHOP_KINDS: [string, number][] = [["chain_store", 1_530], ["shop", 1_029], ["tow", 128], ["mobile", 58]];
const SYSTEMS = ["017", "013", "002", "032", "051", "014", "016", "042", "034", "018", "TOW", "082", "045", "001"];

async function seed(db: PGlite) {
  const org = (await db.query<{ id: string }>(`insert into organizations (id, name) values (gen_random_uuid(), 'Bench Carrier') returning id`)).rows[0]!.id;
  const batch = async (sql: string, rows: unknown[]) => {
    for (let i = 0; i < rows.length; i += 1000) await db.query(sql, [JSON.stringify(rows.slice(i, i + 1000))]);
  };

  // Shops: production's kind and precision mix; 780 unplaced.
  const kinds = SHOP_KINDS.flatMap(([k, n]) => Array<string>(n).fill(k));
  const precisions = [...SHOP_PRECISION.flatMap(([p, s, n]) => Array<[string, string] | null>(n).fill([p, s])), ...Array<null>(780).fill(null)];
  const shops = kinds.map((kind, i) => {
    const where = precisions[i];
    const at = point();
    return {
      fleetpal_location_id: `L${i}`, display_name: `Bench Shop ${i}`, kind, phone_e164: phone(),
      lat: where ? at.lat : null, lng: where ? at.lng : null, location_precision: where?.[0] ?? null, location_source: where?.[1] ?? null,
    };
  });
  await batch(
    `insert into repair_shops (org_id, fleetpal_location_id, display_name, kind, phone_e164, lat, lng, location_precision, location_source, located_at)
     select '${org}', r.fleetpal_location_id, r.display_name, r.kind, r.phone_e164, r.lat, r.lng, r.location_precision, r.location_source,
            case when r.lat is null then null else now() end
       from jsonb_to_recordset($1::jsonb) r(fleetpal_location_id text, display_name text, kind text, phone_e164 text, lat float8, lng float8,
            location_precision text, location_source text)`,
    shops,
  );

  // Overture: §1.4's counts, through the loader's own doors; 30 % of placed shops get a twin on their lot.
  const placed = shops.filter((s) => s.lat != null);
  const twins = placed.slice(0, Math.round(placed.length * 0.3));
  let k = 0;
  const places = CATEGORY_COUNTS.flatMap(([category, n]) =>
    Array.from({ length: n }, () => {
      const twin = category === "truck_repair" && k < twins.length ? twins[k++] : null;
      const at = twin ? { lat: twin.lat! + 0.0005, lng: twin.lng! } : point();
      return {
        overture_id: `ov${k}-${category}-${Math.floor(rnd() * 1e12)}`, category, name: `Bench ${category} ${Math.floor(rnd() * 1e6)}`,
        phone_digits: (twin?.phone_e164 ?? phone()).slice(1), lat: at.lat, lng: at.lng, confidence: Math.round(rnd() * 100) / 100,
        operating_status: rnd() < 0.01 ? "permanently_closed" : "open", sources: [],
      };
    }),
  );
  await db.query(`select overture_begin_release('2026-11-18.0', $1, 0)`, [places.length]);
  for (let i = 0; i < places.length; i += 1000) {
    await db.query(`select overture_stage_places('2026-11-18.0', $1::jsonb)`, [JSON.stringify(places.slice(i, i + 1000))]);
  }
  await db.query(`select overture_finish_release('2026-11-18.0')`);

  // History: 4,576 repair POs across 797 used stores, one work order each with two jobs.
  const used = placed.slice(0, 797);
  const wos = Array.from({ length: 4_576 }, (_, i) => ({ i, loc: pick(used).fleetpal_location_id, unit: `U${Math.floor(rnd() * 323)}` }));
  const day = (i: number) => new Date(Date.UTC(2025, 2, 1) + (i % 640) * 86_400_000).toISOString();
  await batch(`select stage_fleetpal_work_orders('${org}', $1::jsonb)`, wos.map((w) => ({
    fleetpal_id: `W${w.i}`, number: w.i, reference_number: `WO-${w.i}`, status: "CLOSED", priority: "LOW", repair_priority_class: "EMERGENCY",
    unit_fleetpal_id: w.unit, shop_fleetpal_id: "S1", description: "", scheduled_start: null, expected_completion: null, started: null,
    completed: day(w.i), cancellation_reason: "", vendor_created_at: day(w.i), vendor_updated_at: day(w.i),
  })));
  await batch(`select stage_fleetpal_jobs('${org}', $1::jsonb)`, wos.flatMap((w) => [0, 1].map((j) => ({
    fleetpal_id: `J${w.i}-${j}`, work_order_fleetpal_id: `W${w.i}`, name: "job", description: "", component: `C-${pick(SYSTEMS)}`, complaint: null,
    reason_for_repair: null, source: "MANUAL", defect_fleetpal_id: null, issue_fleetpal_id: null, pm_schedule_fleetpal_id: null,
    billable: false, items_count: 1, total: 10, vendor_created_at: day(w.i), vendor_updated_at: day(w.i),
  }))));
  await batch(`select stage_fleetpal_purchase_orders('${org}', $1::jsonb)`, wos.map((w) => ({
    fleetpal_id: `P${w.i}`, number: w.i, reference_number: `PO-${w.i}`, po_type: "WORK_ORDER", status: "CLOSED", shop_fleetpal_id: "S1",
    vendor_location_fleetpal_id: w.loc, payable_to_fleetpal_id: null, work_order_fleetpal_id: `W${w.i}`, invoices_count: 1,
    total_invoices: Math.round(200 + rnd() * 2000), payments_count: 0, total_payments: null, total_items: 0,
  })));
  return { org, placed };
}

// ── supabase-js → SQL, for the calls the search makes ────────────────────────────────────────────────────
function pgClient(db: PGlite, rtt: { ms: number; calls: number }): SupabaseClient {
  const plain = (v: unknown): unknown => (v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.map(plain) : v);
  const rows = (rs: Record<string, unknown>[]) => rs.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)])));
  const wait = async () => {
    rtt.calls++;
    if (rtt.ms) await new Promise((r) => setTimeout(r, rtt.ms));
  };
  const from = (table: string) => {
    const where: string[] = [];
    const params: unknown[] = [];
    let cols = "*";
    let order = "";
    let page = "";
    let single = false;
    const p = (v: unknown) => (params.push(v), `$${params.length}`);
    const q = {
      select: (c: string) => ((cols = c), q),
      eq: (c: string, v: unknown) => (where.push(`${c} = ${p(v)}`), q),
      gte: (c: string, v: unknown) => (where.push(`${c} >= ${p(v)}`), q),
      lte: (c: string, v: unknown) => (where.push(`${c} <= ${p(v)}`), q),
      in: (c: string, v: unknown[]) => (where.push(`${c} = any(${p(v)})`), q),
      order: (c: string, o?: { ascending?: boolean }) => ((order = ` order by ${c} ${o?.ascending === false ? "desc" : "asc"}`), q),
      range: (a: number, b: number) => ((page = ` limit ${b - a + 1} offset ${a}`), q),
      maybeSingle: () => ((single = true), q),
      then: async (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
        try {
          await wait();
          const sql = `select ${cols} from public.${table}${where.length ? ` where ${where.join(" and ")}` : ""}${order}${page}`;
          const data = rows((await db.query<Record<string, unknown>>(sql, params)).rows);
          return ok({ data: single ? (data[0] ?? null) : data, error: null });
        } catch (e) {
          return bad(e);
        }
      },
    };
    return q;
  };
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    await wait();
    const names = Object.keys(args);
    const sql = `select * from public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`;
    return { data: rows((await db.query<Record<string, unknown>>(sql, names.map((n) => args[n]))).rows), error: null };
  };
  return { from, rpc } as unknown as SupabaseClient;
}

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]!;

async function main() {
  const t0 = performance.now();
  const db = await boot();
  const t1 = performance.now();
  const { org, placed } = await seed(db);
  const counts = (await db.query<Record<string, number>>(`select
      (select count(*)::int from repair_shops) shops, (select count(*)::int from repair_shops where lat is not null) placed,
      (select count(*)::int from overture_places) places, (select count(*)::int from fleetpal_purchase_orders) pos`)).rows[0]!;
  console.log(`migrations ${((t1 - t0) / 1000).toFixed(1)} s · seed ${((performance.now() - t1) / 1000).toFixed(1)} s · ${JSON.stringify(counts)}`);

  // Origins: half at metros (dense, the first ladder step answers), a tenth in the heavy one, the rest anywhere (sparse).
  const origins = Array.from({ length: SEARCHES }, (_, i) =>
    i % 10 === 0 ? HEAVY : i % 2 === 0 ? pick(METROS) : i % 4 === 1 ? { lat: pick(placed).lat!, lng: pick(placed).lng! } : point(),
  );
  for (const ms of RTTS) {
    const rtt = { ms, calls: 0 };
    const admin = pgClient(db, rtt);
    const times: number[] = [];
    const radii = new Map<number, number>();
    let candidates = 0;
    for (const [i, o] of origins.entries()) {
      const started = performance.now();
      const r = await searchRepairShops(admin, org, {
        unit: { kind: i % 3 ? "truck" : "trailer", id: "00000000-0000-4000-8000-000000000001" },
        position: { ...o, at: new Date().toISOString(), source: "bench" },
        chip: REPAIR_CHIPS[i % REPAIR_CHIPS.length]!, canMove: i % 5 !== 0, load: i % 7 === 0 ? { hazmat: false, reeferRunning: true } : null,
      }, {
        readOvertureRelease: () => readCurrentOvertureRelease(admin),
        readPlacesNear: (release, box, cats) => readOverturePlacesNear(admin, release, box, cats),
        // 0674 for real; the VMRS code of each synthetic component is its suffix (production: vmrs.ts's cache).
        readUsedBefore: async (orgId, ids) => {
          const since = new Date();
          since.setUTCMonth(since.getUTCMonth() - 24);
          const { data } = await admin.rpc("fleetpal_repairs_at_locations", { p_org: orgId, p_location_ids: [...ids], p_since: since.toISOString(), p_comeback_days: COMEBACK_DAYS });
          return { stores: summariseUsedBefore((data ?? []) as RepairAtLocationRow[], (id) => id.slice(2)), codesUnavailable: false };
        },
      });
      times.push(performance.now() - started);
      radii.set(r.radiusMiles, (radii.get(r.radiusMiles) ?? 0) + 1);
      candidates += r.candidates.length;
    }
    console.log(
      `rtt ${ms} ms/call · ${SEARCHES} searches · p50 ${pct(times, 50).toFixed(0)} ms · p95 ${pct(times, 95).toFixed(0)} ms · ` +
        `p99 ${pct(times, 99).toFixed(0)} ms · max ${Math.max(...times).toFixed(0)} ms · calls/search ${(rtt.calls / SEARCHES).toFixed(1)} · ` +
        `candidates/search ${(candidates / SEARCHES).toFixed(1)} · stopped at ${JSON.stringify(Object.fromEntries([...radii].sort((a, b) => a[0] - b[0])))}`,
    );
  }
}

await main();
