// Silvicom 360 — Overture places and localities, loaded a release at a time (RW-S1a, REPAIR-SEARCH-PLAN RS4).
//
// What the database itself promises, before the loader is written against it:
//   1. A release serves only when it is complete: the flip refuses a load whose staged counts differ from the
//      extract's (OV003), and the release that was serving keeps serving.
//   2. While a release loads, the current one is untouched — the search never reads a half table.
//   3. The flip keeps exactly one previous release and deletes the one before it, rows and all.
//   4. A batch sent twice adds nothing; a restarted load starts clean; a serving release cannot be re-begun.
//   5. Rows that would mislead the search are refused by CHECKs (unknown category, a phone with letters, a region
//      in Overture's `US-XX` form, a coordinate off the globe).
//   6. No browser can call a function or read a table.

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
  else { fail++; console.log(`  FAIL  ${name}  ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const sqlstate = async (q, p = []) => {
  try { await db.query(q, p); return null; } catch (e) { return e.code ?? String(e.message); }
};

await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (
    id text primary key, name text, public boolean default false, file_size_limit bigint,
    allowed_mime_types text[], owner uuid, created_at timestamptz default now(),
    updated_at timestamptz default now()
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz default now()
  );
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text)
  returns text[] language sql immutable as $fn$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
  $fn$;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create role supabase_auth_admin nologin;
  create role authenticated nologin;
  create role anon nologin;
  create role service_role nologin bypassrls;
`);
await db.exec(
  "grant usage on schema public, storage to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on tables to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;" +
    "alter default privileges in schema storage grant all on tables to anon, authenticated, service_role;",
);
for (const f of MIGRATIONS)
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));

// Invented places — no real business is named here (the repository is public; anonymised fixtures only).
const place = (id, over = {}) => ({
  overture_id: id, category: "truck_repair", name: `Fixture Truck Repair ${id}`, phone_digits: "15550100001",
  street: "1 Fixture Rd", city: "Springfield", region: "IL", zip: "62701", lat: 39.78, lng: -89.65,
  confidence: 0.9, operating_status: "open", sources: ["meta", "Overture"], ...over,
});
const locality = (id, over = {}) => ({ overture_id: id, name: `Fixture Town ${id}`, region: "IL", lat: 39.8, lng: -89.6, ...over });

const begin = (rel, p, l) => db.query(`select overture_begin_release($1, $2, $3)`, [rel, p, l]);
const stageP = (rel, rows) => db.query(`select overture_stage_places($1, $2::jsonb) as n`, [rel, JSON.stringify(rows)]);
const stageL = (rel, rows) => db.query(`select overture_stage_localities($1, $2::jsonb) as n`, [rel, JSON.stringify(rows)]);
const finish = (rel) => db.query(`select overture_finish_release($1) as r`, [rel]);
const stateOf = async (rel) => (await one(`select state from overture_releases where release = $1`, [rel]))?.state ?? null;
const placesIn = async (rel) => (await one(`select count(*)::int n from overture_places where release = $1`, [rel])).n;
const current = async () => (await one(`select release from overture_releases where state = 'current'`))?.release ?? null;

const R1 = "2026-10-21.0", R2 = "2026-11-18.0", R3 = "2026-12-16.0";

// ── 1. a complete load flips; a batch sent twice adds nothing ─────────────────────────────────────
await begin(R1, 2, 1);
ok("staging two places writes two", (await stageP(R1, [place("a"), place("b")])).rows[0].n === 2);
ok("the same batch again writes nothing", (await stageP(R1, [place("a"), place("b")])).rows[0].n === 0);
ok("staging a locality writes one", (await stageL(R1, [locality("x")])).rows[0].n === 1);
ok("nothing serves before the flip", (await current()) === null);
const f1 = (await finish(R1)).rows[0].r;
ok("the flip reports the counts", f1.places === 2 && f1.localities === 1 && f1.dropped === null, JSON.stringify(f1));
ok("R1 is current after its flip", (await stateOf(R1)) === "current");
const r1 = await one(`select loaded_at, places_loaded, localities_loaded from overture_releases where release = $1`, [R1]);
ok("a served release records when and how much", r1.loaded_at !== null && r1.places_loaded === 2 && r1.localities_loaded === 1);

// ── 2. an incomplete load is refused and the current release keeps serving ─────────────────────────
await begin(R2, 3, 1);
await stageP(R2, [place("a"), place("c")]);
await stageL(R2, [locality("x")]);
ok("while R2 loads, R1 still serves with its rows", (await current()) === R1 && (await placesIn(R1)) === 2);
ok("⚠ a flip with fewer places than the extract is refused (OV003)", (await sqlstate(`select overture_finish_release($1)`, [R2])) === "OV003");
ok("…and R1 still serves", (await current()) === R1 && (await stateOf(R2)) === "loading");

// ── 3. a restart starts clean; a serving release cannot be begun again ─────────────────────────────
await begin(R2, 3, 1);
ok("a restarted load drops the earlier attempt's rows", (await placesIn(R2)) === 0);
ok("⚠ beginning the serving release again is refused (OV001)", (await sqlstate(`select overture_begin_release($1, 1, 1)`, [R1])) === "OV001");
ok("⚠ staging into a release that is not loading is refused (OV002)", (await sqlstate(`select overture_stage_places($1, '[]'::jsonb)`, [R1])) === "OV002");
ok("⚠ staging into an unknown release is refused (OV002)", (await sqlstate(`select overture_stage_localities($1, '[]'::jsonb)`, [R3])) === "OV002");
ok("⚠ finishing a release that is not loading is refused (OV002)", (await sqlstate(`select overture_finish_release($1)`, [R1])) === "OV002");

// ── 4. flips keep one previous and delete the one before it ────────────────────────────────────────
await stageP(R2, [place("a"), place("c"), place("d")]);
await stageL(R2, [locality("x")]);
const f2 = (await finish(R2)).rows[0].r;
ok("R2 serves, R1 is previous, nothing dropped yet", (await current()) === R2 && (await stateOf(R1)) === "previous" && f2.dropped === null);
ok("the previous release keeps its rows", (await placesIn(R1)) === 2);
await begin(R3, 1, 1);
await stageP(R3, [place("e")]);
await stageL(R3, [locality("y")]);
const f3 = (await finish(R3)).rows[0].r;
ok("R3 serves and R2 is previous", (await current()) === R3 && (await stateOf(R2)) === "previous");
ok("R1 is dropped at R3's flip", f3.dropped === R1 && (await stateOf(R1)) === null);
ok("…and its places and localities went with it",
  (await placesIn(R1)) === 0 && (await one(`select count(*)::int n from overture_localities where release = $1`, [R1])).n === 0);
ok("⚠ only one release can be current", (await sqlstate(`insert into overture_releases (release, state, places_expected, localities_expected, places_loaded, localities_loaded, loaded_at) values ('2027-01-20.0','current',0,0,0,0,now())`)) === "23505");

// ── 5. rows that would mislead the search are refused ─────────────────────────────────────────────
await begin("2027-01-20.0", 1, 0);
const bad = async (over) => sqlstate(`select overture_stage_places('2027-01-20.0', $1::jsonb)`, [JSON.stringify([place("z", over)])]);
ok("⚠ an unknown category is refused", (await bad({ category: "car_wash" })) === "23514");
ok("⚠ a phone with letters is refused", (await bad({ phone_digits: "+1 555 0100" })) === "23514");
ok("⚠ Overture's US-XX region form is refused (the extract strips it)", (await bad({ region: "US-IL" })) === "23514");
ok("⚠ a ZIP+4 is refused (the extract keeps five digits)", (await bad({ zip: "62701-1234" })) === "23514");
ok("⚠ a latitude off the globe is refused", (await bad({ lat: 91 })) === "23514");
ok("⚠ a place with no coordinate is refused", (await bad({ lat: null })) === "23502");
ok("⚠ a confidence above 1 is refused", (await bad({ confidence: 1.5 })) === "23514");
ok("⚠ a bad release name is refused", (await sqlstate(`select overture_begin_release('latest', 1, 1)`)) === "23514");
ok("a place with no phone, street or status is kept", (await bad({ phone_digits: null, street: null, operating_status: null, confidence: null })) === null);

// ── 6. no client may call a function or read a table ───────────────────────────────────────────────
async function asClient(role, sql, params = []) {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}`);
    const res = await db.query(sql, params);
    await db.exec("rollback");
    return { rows: res.rows, error: null };
  } catch (e) {
    await db.exec("rollback");
    return { rows: [], error: e.code ?? String(e.message) };
  }
}
for (const role of ["anon", "authenticated"]) {
  ok(`⚠ ${role} cannot call overture_begin_release`, (await asClient(role, `select overture_begin_release('2027-02-17.0', 0, 0)`)).error === "42501");
  ok(`⚠ ${role} cannot call overture_stage_places`, (await asClient(role, `select overture_stage_places($1, '[]'::jsonb)`, [R3])).error === "42501");
  ok(`⚠ ${role} cannot call overture_stage_localities`, (await asClient(role, `select overture_stage_localities($1, '[]'::jsonb)`, [R3])).error === "42501");
  ok(`⚠ ${role} cannot call overture_finish_release`, (await asClient(role, `select overture_finish_release($1)`, [R3])).error === "42501");
  for (const t of ["overture_releases", "overture_places", "overture_localities"]) {
    const r = await asClient(role, `select count(*)::int n from ${t}`);
    ok(`${role} reads nothing from ${t}`, r.error === null && r.rows[0]?.n === 0, JSON.stringify(r));
  }
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
