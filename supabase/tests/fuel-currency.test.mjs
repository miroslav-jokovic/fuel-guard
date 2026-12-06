// Silvicom 360 — a fill's currency, derived from its EFS lines (migration 0727, INTEGRATION-API-PLAN Q-API10 (a)).
//
// What this matrix pins:
//   1. THE BACKFILL. A fill whose transaction's EFS lines agree on USD gets USD; one whose lines disagree,
//      or one with no transaction_id (the 466 of 2026-02), or one whose line carries no currency, stays NULL.
//   2. IT IS QUIET. The back-filled fill keeps its `updated_at` and its 0261 satellites (as 0444's did).
//   3. DERIVED, NOT ASSERTED. A fill written afterwards gets its line's currency whatever the writer sent,
//      a writer cannot overwrite it later, and moving `transaction_id` re-derives it.
//   4. THE CHECK. Only a three-letter upper-case code (or NULL) is storable.
//
// Run:  node supabase/tests/fuel-currency.test.mjs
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

await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (
    id text primary key, name text, public boolean default false, file_size_limit bigint,
    allowed_mime_types text[], owner uuid,
    created_at timestamptz default now(), updated_at timestamptz default now()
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

// The backfill needs rows written under the station rule: apply everything before 0444, plant the
// history, then apply 0444 and after — the order production runs it in.
const apply = async (files) => {
  for (const f of files) {
    try { await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, "")); }
    catch (e) { console.error(`migration ${f} failed: ${e.message}`); process.exit(1); }
  }
};
await apply(MIGRATIONS.filter((f) => f < "0727"));

const ORG = "11111111-1111-1111-1111-111111111111";
const USD = "dddddddd-0000-0000-0000-000000000001"; // two USD lines (fuel + DEF) → USD
const MIX = "dddddddd-0000-0000-0000-000000000002"; // lines disagree → NULL
const OLD = "dddddddd-0000-0000-0000-000000000003"; // no transaction_id (2026-02) → NULL
const BLANK = "dddddddd-0000-0000-0000-000000000004"; // a line with no currency → NULL
await db.query(`insert into organizations (id, name) values ($1,'Carrier A')`, [ORG]);
await db.query(
  `insert into efs_transactions (org_id, external_ref, transaction_id, currency) values
     ($1,'r1','T-USD','USD'), ($1,'r2','T-USD','usd'),
     ($1,'r3','T-MIX','USD'), ($1,'r4','T-MIX','CAD'),
     ($1,'r5','T-BLANK','USD'), ($1,'r6','T-BLANK',null)`,
  [ORG],
);
await db.query(
  `insert into fuel_transactions (id, org_id, fueled_at, gallons, total_cost, transaction_id, samsara_recon_status, is_canonical) values
     ($1,$5,'2026-11-01T12:00:00Z',100,400,'T-USD','success',true),
     ($2,$5,'2026-11-01T13:00:00Z',100,400,'T-MIX','success',true),
     ($3,$5,'2026-02-05T12:00:00Z',100,400,null,'success',true),
     ($4,$5,'2026-11-01T14:00:00Z',100,400,'T-BLANK','success',true)`,
  [USD, MIX, OLD, BLANK, ORG],
);
await db.query(`update fuel_transactions set updated_at = '2026-11-02T00:00:00Z' where org_id = $1`, [ORG]);
const cur = async (id) => (await db.query(`select currency from fuel_transactions where id=$1`, [id])).rows[0]?.currency ?? null;
const stamps = async () =>
  JSON.stringify((await db.query(`select id, updated_at from fuel_transactions where org_id=$1 order by id`, [ORG])).rows);
const satStamps = async () => JSON.stringify((await db.query(`select txn_id, updated_at from fuel_txn_recon order by txn_id`)).rows);
const stampsBefore = await stamps();
const satBefore = await satStamps();

await apply(MIGRATIONS.filter((f) => f >= "0727"));

console.log("\n---- Matrix: fuel-currency ------------------------------------------");

// ── 1. the backfill ────────────────────────────────────────────────────────────────────────────
ok("a fill whose EFS lines agree on USD (any case) is back-filled USD", (await cur(USD)) === "USD", `got ${await cur(USD)}`);
ok("  a fill whose lines disagree stays NULL", (await cur(MIX)) === null, `got ${await cur(MIX)}`);
ok("  a fill with no transaction_id stays NULL", (await cur(OLD)) === null);
ok("  a fill with a line that carries no currency stays NULL", (await cur(BLANK)) === null);

// ── 2. quiet ───────────────────────────────────────────────────────────────────────────────────
ok("the backfill did not move updated_at", (await stamps()) === stampsBefore);
ok("  nor rewrite the 0261 satellites", (await satStamps()) === satBefore);
const enabled = await db.query(
  `select tgname from pg_trigger where tgrelid='fuel_transactions'::regclass and tgname in ('trg_ftxn_updated','trg_fuel_txn_satellites') and tgenabled <> 'D'`);
ok("  and both triggers are back on afterwards", enabled.rows.length === 2, JSON.stringify(enabled.rows));

// ── 3. derived, not asserted ───────────────────────────────────────────────────────────────────
const NEW = "dddddddd-0000-0000-0000-000000000005";
await db.query(`insert into efs_transactions (org_id, external_ref, transaction_id, currency) values ($1,'r7','T-NEW','USD')`, [ORG]);
await db.query(
  `insert into fuel_transactions (id, org_id, fueled_at, gallons, transaction_id, currency, is_canonical)
   values ($1,$2,'2026-12-01T12:00:00Z',90,'T-NEW','EUR',true)`,
  [NEW, ORG],
);
ok("a fill written after 0727 takes its line's currency, whatever the writer sent", (await cur(NEW)) === "USD", `got ${await cur(NEW)}`);
await db.query(`update fuel_transactions set currency='CAD' where id=$1`, [NEW]);
ok("  a later write cannot overwrite it", (await cur(NEW)) === "USD", `got ${await cur(NEW)}`);
await db.query(`insert into efs_transactions (org_id, external_ref, transaction_id, currency) values ($1,'r8','T-MIX2','USD'), ($1,'r9','T-MIX2','MXN')`, [ORG]);
await db.query(`update fuel_transactions set transaction_id='T-MIX2' where id=$1`, [NEW]);
ok("  moving transaction_id re-derives it (to NULL for a disagreeing transaction)", (await cur(NEW)) === null);
await db.query(`update fuel_transactions set gallons=91 where id=$1`, [USD]);
ok("  an unrelated edit leaves it alone", (await cur(USD)) === "USD");

// ── 4. the check ───────────────────────────────────────────────────────────────────────────────
let refused = false;
try {
  await db.query(`alter table fuel_transactions disable trigger trg_ftxn_currency`);
  await db.query(`update fuel_transactions set currency='us dollars' where id=$1`, [USD]);
} catch { refused = true; }
finally { await db.query(`alter table fuel_transactions enable trigger trg_ftxn_currency`); }
ok("the check refuses anything but a three-letter code", refused);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
