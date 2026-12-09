// FuelGuard — migration 0754: the zero-padded Pilot duplicates fold into their real stations.
//
// Before 2026-11-11 Pilot's daily price file printed low sites zero-padded (`031`) and the price ingest
// created a second, city-centre station for each beside the export's `31`. 0754 moves every price row
// and every fill from the duplicate to its twin and deletes the duplicate. Seeded under the schema
// BEFORE 0754 and then migrated, so the data move is tested against rows it really has to find.
//
// Run:  node supabase/tests/pilot-zero-padded-stations.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const MIGRATIONS = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const rows = async (q, p = []) => (await db.query(q, p)).rows;
const sqlstate = async (q, p = []) => {
  try { await db.query(q, p); return null; } catch (e) { return e.code ?? String(e.message); }
};

await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (id text primary key, name text, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[], owner uuid,
    created_at timestamptz default now(), updated_at timestamptz default now());
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text,
    owner uuid, owner_id text, created_at timestamptz default now());
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text) returns text[] language sql immutable as $fn$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
  $fn$;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create role supabase_auth_admin nologin;
  create role authenticated nologin;
  create role anon nologin;
  create role service_role nologin bypassrls;
`);

const MIGRATION = "0754_merge_zero_padded_pilot_stations.sql";
const apply = async (files) => {
  for (const f of files) await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
};
await apply(MIGRATIONS.filter((f) => f < MIGRATION));
ok("0754 is among the migrations", MIGRATIONS.includes(MIGRATION));

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'T') returning id`)).id;
const station = async (store, state, coord, source) =>
  (
    await one(
      `insert into fuel_stations (brand, store_number, name, lat, lng, state, coord_source, source)
         values ('pilot', $1, $1, 40, -80, $2, $3, $4) returning id`,
      [store, state, coord, source],
    )
  ).id;
const price = (st, day, net) =>
  db.query(
    `insert into fuel_prices (org_id, station_id, product, net_price, posted_price, source, observed_at)
       values ($1, $2, 'diesel', $3::numeric, $3::numeric + 1, 'pilot_email', $4::timestamptz)`,
    [ORG, st, net, `${day}T12:00:00Z`],
  );

// The production shape: `031` city-centre duplicate beside the export's `31`, same state.
const REAL = await station("31", "IN", "exact_export", "pilot_locations_export");
const DUP = await station("031", "IN", "geocoded_city", "pilot_email");
await price(DUP, "2026-11-09", 4.1);
await price(DUP, "2026-11-10", 4.2);
await price(REAL, "2026-12-09", 3.9);
// A day both carry (none on production, but the rule must hold): the twin keeps its own row.
await price(DUP, "2026-12-08", 9.99);
await price(REAL, "2026-12-08", 3.95);
const FILL = (
  await one(
    `insert into fuel_transactions (org_id, station_id, fueled_at, gallons, total_cost, state, tank_type)
       values ($1, $2, '2026-11-05T10:00:00Z', 100, 400, 'IN', 'tractor') returning id`,
    [ORG, DUP],
  )
).id;

// Must survive: a padded site whose only `31`-twin is in ANOTHER state, and a padded exact-export row.
const OTHER_STATE = await station("044", "MO", "geocoded_city", "pilot_email");
await station("44", "KS", "exact_export", "pilot_locations_export");
const PADDED_EXPORT = await station("075", "AL", "exact_export", "pilot_locations_export");
await station("75", "AL", "exact_export", "pilot_locations_export");

await apply(MIGRATIONS.filter((f) => f >= MIGRATION));

ok("the duplicate is gone", (await one(`select count(*)::int n from fuel_stations where id = $1`, [DUP])).n === 0);
ok("the real station stays", (await one(`select count(*)::int n from fuel_stations where id = $1`, [REAL])).n === 1);
const realDays = (await db.query(`select observed_at::date::text d, net_price::float8 net from fuel_prices where station_id = $1 order by 1`, [REAL])).rows;
ok(
  "the duplicate's history moves to the real station",
  JSON.stringify(realDays.map((r) => r.d)) === JSON.stringify(["2026-11-09", "2026-11-10", "2026-12-08", "2026-12-09"]),
  JSON.stringify(realDays),
);
ok("on a day both carried, the real station keeps its own price", realDays.find((r) => r.d === "2026-12-08")?.net === 3.95);
ok("the fill points at the real station", (await one(`select station_id from fuel_transactions where id = $1`, [FILL])).station_id === REAL);
ok("a padded site with no same-state twin is left alone", (await one(`select count(*)::int n from fuel_stations where id = $1`, [OTHER_STATE])).n === 1);
ok("a padded exact-export row is not a duplicate", (await one(`select count(*)::int n from fuel_stations where id = $1`, [PADDED_EXPORT])).n === 1);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
