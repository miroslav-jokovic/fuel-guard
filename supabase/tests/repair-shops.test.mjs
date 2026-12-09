// Silvicom 360 — repair shops and their claims (migration 0673, REPAIR-SEARCH-PLAN RS2a).
//
// What the database itself promises, before any code is written against it:
//   1. A coordinate never travels without its precision and source, and a Census non-exact match can
//      never call itself a pin (D-IRS11, spike S3).
//   2. The FleetPal builder is idempotent, takes its tenant from the parameter, and NEVER overwrites a
//      staff pin — a person who dragged a pin onto the right lot is not undone by the next nightly run.
//   3. A claim is evidence: nobody can edit or delete one, the service role included; "available now"
//      cannot be open-ended; a call claim names its person; a claim cannot name another tenant's shop.
//   4. No browser can call either function or read either table.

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

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Silvicom') returning id`)).id;
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Other') returning id`)).id;
const ANA = (await one(`insert into auth.users (email) values ('ana@silvicom.test') returning id`)).id;
const STATION = (await one(`insert into fuel_stations (brand, store_number, name, lat, lng, state) values ('loves','595','Love''s 595',30.43,-89.09,'MS') returning id`)).id;

const sync = (org, rows) => db.query(`select sync_repair_shops_from_fleetpal($1::uuid, $2::jsonb) as n`, [org, JSON.stringify(rows)]);
const claims = (org, actor, rows) => db.query(`select record_repair_shop_claims($1::uuid, $2::uuid, $3::jsonb) as n`, [org, actor, JSON.stringify(rows)]);
const count = async (t, org) => (await one(`select count(*)::int n from ${t} where org_id=$1`, [org])).n;

const LOVES = {
  fleetpal_location_id: "LovGulf1", display_name: "Love's 0595 Gulfport", kind: "chain_store",
  phone_e164: "+12285550100", street: "9351 Canal Rd", city: "Gulfport", region: "MS", zip: "39503",
  lat: 30.43, lng: -89.09, location_precision: "exact", location_source: "fuel_station",
  fuel_station_id: STATION, overture_id: null, fleetpal_archived_at: null, geocoded_address: null,
};
const INDIE = {
  ...LOVES, fleetpal_location_id: "KniMelr1", display_name: "KNI Truck Repair", kind: "shop",
  phone_e164: "+17085550101", street: "2101 W Lake St", city: "Melrose Park", region: "IL", zip: "60160",
  lat: 41.885, lng: -87.85, location_precision: "approximate", location_source: "census_exact",
  fuel_station_id: null,
};

// ── 1. both tables exist, are org-scoped and deny-all ──────────────────────────────────────────
for (const t of ["repair_shops", "repair_shop_claims"]) {
  const meta = await one(
    `select c.relrowsecurity rls, (select count(*)::int from pg_policies p where p.tablename=c.relname) policies
       from pg_class c where c.relname=$1`, [t]);
  ok(`${t}: row level security on with no client policy — the API is the only reader`,
    meta?.rls === true && meta?.policies === 0, JSON.stringify(meta));
}

// ── 2. the builder ──────────────────────────────────────────────────────────────────────────────
await sync(ORG, [LOVES, INDIE]);
await sync(ORG, [LOVES, INDIE]);
ok("⚠ syncing the same stores twice leaves one row each — the nightly builder is re-runnable",
  (await count("repair_shops", ORG)) === 2);
const first = await one(`select id, located_at from repair_shops where org_id=$1 and fleetpal_location_id='KniMelr1'`, [ORG]);

await sync(ORG, [{ ...INDIE, phone_e164: "+17085550199", display_name: "KNI Truck & Trailer Repair" }]);
const renamed = await one(`select id, display_name, phone_e164, located_at from repair_shops where org_id=$1 and fleetpal_location_id='KniMelr1'`, [ORG]);
ok("a changed name or phone updates the SAME row — its id is what claims and breakdowns point at",
  renamed.id === first.id && renamed.display_name === "KNI Truck & Trailer Repair" && renamed.phone_e164 === "+17085550199");
ok("an unchanged location keeps its located_at — the date says when we last PLACED it, not when the job ran",
  new Date(renamed.located_at).getTime() === new Date(first.located_at).getTime());

await sync(OTHER, [{ ...INDIE, org_id: ORG }]);
ok("⚠ an org_id inside the payload is ignored — the tenant is the parameter",
  (await count("repair_shops", OTHER)) === 1 && (await count("repair_shops", ORG)) === 2);

// A dispatcher drags the pin onto the right lot.
await db.query(`update repair_shops set lat=41.8861, lng=-87.8512, location_precision='exact', location_source='staff', located_at=now()
                 where org_id=$1 and fleetpal_location_id='KniMelr1'`, [ORG]);
await sync(ORG, [{ ...INDIE, lat: 41.9, lng: -87.9, location_precision: "city", location_source: "census_non_exact", street: "2105 W Lake St" }]);
const pinned = await one(`select lat, lng, location_precision, location_source, street from repair_shops where org_id=$1 and fleetpal_location_id='KniMelr1'`, [ORG]);
ok("⚠ the builder never overwrites a staff pin — but the shop's address still follows FleetPal",
  pinned.lat === 41.8861 && pinned.lng === -87.8512 && pinned.location_source === "staff" &&
  pinned.location_precision === "exact" && pinned.street === "2105 W Lake St", JSON.stringify(pinned));

await db.query(`update repair_shops set preferred = true where org_id=$1 and fleetpal_location_id='LovGulf1'`, [ORG]);
await sync(ORG, [LOVES]);
ok("the builder never touches `preferred` — that is a person's decision",
  (await one(`select preferred from repair_shops where org_id=$1 and fleetpal_location_id='LovGulf1'`, [ORG])).preferred === true);

await sync(ORG, [{ ...LOVES, geocoded_address: "9351 canal rd|gulfport|ms|39503" }]);
ok("the builder's geocoding memo is stored — an unmatched address is not re-sent every night (S3: 32 % unmatched)",
  (await one(`select geocoded_address from repair_shops where org_id=$1 and fleetpal_location_id='LovGulf1'`, [ORG])).geocoded_address === "9351 canal rd|gulfport|ms|39503");

ok("an empty page writes nothing and is not an error", (await sync(ORG, [])).rows[0]?.n === 0);

// ── 3. precision travels with every coordinate (D-IRS11) ───────────────────────────────────────
const bad = (over) => sqlstate(
  `insert into repair_shops (org_id, display_name, lat, lng, location_precision, location_source, located_at)
   values ($1, 'X', $2, $3, $4, $5, $6)`,
  [ORG, over.lat ?? null, over.lng ?? null, over.p ?? null, over.s ?? null, over.at === undefined ? null : over.at]);
ok("⚠ a coordinate without a precision is refused", (await bad({ lat: 41, lng: -87, s: "staff", at: new Date().toISOString() })) === "23514");
ok("a precision without a coordinate is refused", (await bad({ p: "exact", s: "staff", at: new Date().toISOString() })) === "23514");
ok("⚠ a Census NON-exact match cannot call itself a pin (S3: 2.3 km off at the 90th percentile)",
  (await bad({ lat: 41, lng: -87, p: "approximate", s: "census_non_exact", at: new Date().toISOString() })) === "23514");
ok("a Census exact match cannot call itself exact (S3: 484 m off at the 90th percentile)",
  (await bad({ lat: 41, lng: -87, p: "exact", s: "census_exact", at: new Date().toISOString() })) === "23514");
ok("a shop with no location at all is allowed — it is listed, not mapped",
  (await bad({})) === null);
ok("a block needs a reason",
  (await sqlstate(`insert into repair_shops (org_id, display_name, blocked) values ($1, 'Y', true)`, [ORG])) === "23514");
ok("a phone that is not E.164 is refused — the builder normalises, it never stores raw text here",
  (await sqlstate(`insert into repair_shops (org_id, display_name, phone_e164) values ($1, 'Z', '(708) 555-0101')`, [ORG])) === "23514");
ok("forbid_org_change guards repair_shops",
  (await sqlstate(`update repair_shops set org_id=$1 where org_id=$2`, [OTHER, ORG])) !== null);

// ── 4. claims are evidence ──────────────────────────────────────────────────────────────────────
const KNI = renamed.id;
const now = new Date();
const inTwoHours = new Date(now.getTime() + 2 * 3600_000).toISOString();
await claims(ORG, ANA, [
  { shop_id: KNI, claim: "can_do", chip: "brakes", value: true, source: "call", note: "2 bays free", observed_at: now.toISOString(), expires_at: null },
  { shop_id: KNI, claim: "available_now", chip: null, value: true, source: "call", note: "ETA 1 h", observed_at: now.toISOString(), expires_at: inTwoHours },
]);
ok("a call's claims are recorded with the caller as the person", (await one(
  `select count(*)::int n from repair_shop_claims where org_id=$1 and recorded_by=$2`, [ORG, ANA])).n === 2);

const someClaim = (await one(`select id from repair_shop_claims where org_id=$1 limit 1`, [ORG])).id;
ok("⚠ a claim cannot be edited — not even by the service role (a correction is a new claim)",
  (await sqlstate(`update repair_shop_claims set value=false where id=$1`, [someClaim])) === "RS001");
ok("⚠ a claim cannot be deleted",
  (await sqlstate(`delete from repair_shop_claims where id=$1`, [someClaim])) === "RS001");

const claimErr = async (row, actor = ANA, org = ORG) => {
  try { await claims(org, actor, [row]); return null; } catch (e) { return e.code; }
};
const base = { shop_id: KNI, claim: "exists", chip: null, value: true, source: "call", note: null, observed_at: now.toISOString(), expires_at: null };
ok("⚠ 'available now' with no expiry is refused — it would read as true for ever (D-IRS7)",
  (await claimErr({ ...base, claim: "available_now" })) === "23514");
ok("a can-do claim must say which repair", (await claimErr({ ...base, claim: "can_do" })) === "23514");
ok("a chip on anything but can-do is refused", (await claimErr({ ...base, chip: "brakes" })) === "23514");
ok("a call claim with no person is refused", (await claimErr(base, null)) === "23514");
ok("an expiry before the observation is refused",
  (await claimErr({ ...base, expires_at: new Date(now.getTime() - 1000).toISOString() })) === "23514");
ok("⚠ a claim cannot name another tenant's shop", (await claimErr(base, ANA, OTHER)) === "RS002");

// ── 5. no client may call either function or read either table ────────────────────────────────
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
  ok(`⚠ ${role} cannot call sync_repair_shops_from_fleetpal`,
    (await asClient(role, `select sync_repair_shops_from_fleetpal($1::uuid, '[]'::jsonb)`, [ORG])).error === "42501");
  ok(`⚠ ${role} cannot call record_repair_shop_claims`,
    (await asClient(role, `select record_repair_shop_claims($1::uuid, $2::uuid, '[]'::jsonb)`, [ORG, ANA])).error === "42501");
  for (const t of ["repair_shops", "repair_shop_claims"]) {
    const r = await asClient(role, `select count(*)::int n from ${t}`);
    ok(`${role} reads nothing from ${t}`, r.error === null && r.rows[0]?.n === 0, JSON.stringify(r));
  }
}

// ── 0758: adopting an Overture place ──────────────────────────────────────────────────────────────────
{
  const adopt = (org, actor, id) => db.query(`select adopt_overture_place($1::uuid, $2::uuid, $3::text) as r`, [org, actor, id]).then((x) => x.rows[0].r);
  await db.exec(`
    insert into overture_releases (release, state, places_expected, localities_expected, places_loaded, localities_loaded, loaded_at)
    values ('2026-10-21.0', 'previous', 1, 0, 1, 0, now()), ('2026-11-18.0', 'current', 3, 0, 3, 0, now());
    insert into overture_places (release, overture_id, category, name, phone_digits, street, city, region, zip, lat, lng, confidence, operating_status) values
      ('2026-11-18.0', 'ovTruck1', 'truck_repair', 'Prairie Diesel', '12175550142', '10 Route 66', 'Springfield', 'IL', '62701', 39.80, -89.64, 0.9, 'open'),
      ('2026-11-18.0', 'ovTow1', 'towing_service', 'Hook & Haul', '2175550143', null, 'Springfield', 'IL', '62702', 39.81, -89.65, 0.8, 'open'),
      ('2026-11-18.0', 'ovRoad1', 'roadside_assistance', 'Mobile Fix', '5550199', null, null, 'IL', null, 39.82, -89.66, 0.7, 'open'),
      ('2026-10-21.0', 'ovOld1', 'truck_repair', 'Gone Garage', null, null, null, 'IL', null, 39.83, -89.67, 0.6, 'open');
  `);
  const first = await adopt(ORG, ANA, "ovTruck1");
  const row = await one(`select * from repair_shops where id = $1`, [first.id]);
  ok("adopting a serving-release place creates one org row with its name, phone as E.164, address and exact point",
    first.created === true && row.org_id === ORG && row.display_name === "Prairie Diesel" && row.phone_e164 === "+12175550142"
      && row.street === "10 Route 66" && row.zip === "62701" && row.lat === 39.8 && row.location_precision === "exact"
      && row.location_source === "overture_place" && row.located_at !== null && row.overture_id === "ovTruck1"
      && row.kind === "shop" && row.created_by === ANA && row.fleetpal_location_id === null, JSON.stringify(row));
  const again = await adopt(ORG, ANA, "ovTruck1");
  ok("⚠ adopting the same place again returns the same row and creates nothing", again.id === first.id && again.created === false
    && (await one(`select count(*)::int n from repair_shops where org_id=$1 and overture_id='ovTruck1'`, [ORG])).n === 1);
  const theirs = await adopt(OTHER, null, "ovTruck1");
  ok("⚠ another org adopting the same place gets its OWN row — the open map belongs to no org", theirs.created === true && theirs.id !== first.id);
  ok("a policy adopts with no person", (await one(`select created_by from repair_shops where id=$1`, [theirs.id])).created_by === null);
  const tow = await one(`select kind, phone_e164 from repair_shops where id = $1`, [(await adopt(ORG, ANA, "ovTow1")).id]);
  ok("a towing place is a tow, and its ten-digit phone reads as +1…", tow.kind === "tow" && tow.phone_e164 === "+12175550143", JSON.stringify(tow));
  const road = await one(`select kind, phone_e164 from repair_shops where id = $1`, [(await adopt(ORG, ANA, "ovRoad1")).id]);
  ok("roadside assistance is mobile, and a phone that is no US number is left out", road.kind === "mobile" && road.phone_e164 === null, JSON.stringify(road));
  ok("⚠ a place only in an OLD release is refused (RS003)", (await sqlstate(`select adopt_overture_place($1::uuid, $2::uuid, 'ovOld1')`, [ORG, ANA])) === "RS003");
  ok("an id nobody loaded is refused (RS003)", (await sqlstate(`select adopt_overture_place($1::uuid, $2::uuid, 'nope')`, [ORG, ANA])) === "RS003");
  ok("a blank id is refused (RS004)", (await sqlstate(`select adopt_overture_place($1::uuid, $2::uuid, '  ')`, [ORG, ANA])) === "RS004");
  ok("an adopted place takes claims like any shop", (await claims(ORG, ANA, [{ shop_id: first.id, claim: "phone_works", value: false, source: "call", observed_at: new Date().toISOString() }])).rows[0].n === 1);
  ok("⚠ 'overture_place' is exact only — a city-precision Overture point is refused by the CHECK",
    (await sqlstate(`update repair_shops set location_precision = 'city' where id = $1`, [first.id])) === "23514");
  ok("the earlier sources still place as before (a fuel-station pin stays legal)",
    (await sqlstate(`update repair_shops set location_source='fuel_station', location_precision='city' where id = $1`, [first.id])) === null);
  for (const role of ["anon", "authenticated"]) {
    ok(`⚠ ${role} cannot call adopt_overture_place`,
      (await asClient(role, `select adopt_overture_place($1::uuid, $2::uuid, 'ovTruck1')`, [ORG, ANA])).error === "42501");
  }
}

// Audit ruling Q3 (2026-12-09): the API's claim lists (`roadRepair/shopClaims.ts`) are 0673's CHECKs — a drift fails here.
{
  const shared = read("../packages/shared/src/roadRepair/shopClaims.ts");
  const listOf = (name) => {
    const start = shared.indexOf(`${name} = [`) + name.length + 4;
    return shared.slice(start, shared.indexOf("]", start)).split(",").map((v) => v.trim().replace(/"/g, "")).filter(Boolean).sort();
  };
  const checkValues = async (column) => {
    const def = (await db.query(
      `select pg_get_constraintdef(c.oid) d from pg_constraint c join pg_class t on t.oid = c.conrelid
        where t.relname = 'repair_shop_claims' and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%' || $1 || ' = ANY%'`, [column])).rows[0]?.d ?? "";
    return [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map((m) => m[1]).sort();
  };
  const claimsCheck = await checkValues("claim");
  ok("SHOP_CLAIMS is 0673's claim CHECK", claimsCheck.length > 0 && JSON.stringify(listOf("SHOP_CLAIMS")) === JSON.stringify(claimsCheck),
    `${listOf("SHOP_CLAIMS")} vs ${claimsCheck}`);
  const sourcesCheck = (await checkValues("source")).filter((v) => v !== "repair_feedback");
  ok("PERSON_CLAIM_SOURCES is 0673's source CHECK without the system's repair_feedback",
    sourcesCheck.length > 0 && JSON.stringify(listOf("PERSON_CLAIM_SOURCES")) === JSON.stringify(sourcesCheck), `${listOf("PERSON_CLAIM_SOURCES")} vs ${sourcesCheck}`);
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
