// Silvicom 360 — an applicant's own email counts as typed in 360 (migration 0726, D-ORC119, Q-ORC53 (a)).
//
// The McLeod sweep leaves an email alone only when `email_source = 'manual'` (0724). An applicant's address
// is the one whole copy, typed in 360, so: the backfill stamps the applicant rows made before 0724, and the
// office's correction through 0594's function stamps what it writes. The backfill must touch nothing else —
// not a hired driver's McLeod email, not an applicant with no address, not a source already set.
//
// Run: node supabase/tests/applicant-email-source.test.mjs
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
const all = async (q, p = []) => (await db.query(q, p)).rows;
const code = async (q, p = []) => {
  try { await db.query(q, p); return null; } catch (e) { return e.code ?? String(e.message); }
};

await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (id text primary key, name text, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[], owner uuid,
    created_at timestamptz default now(), updated_at timestamptz default now());
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text,
    name text, owner uuid, owner_id text, created_at timestamptz default now());
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text) returns text[] language sql immutable
  as $fn$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]; $fn$;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create role supabase_auth_admin nologin; create role authenticated nologin;
  create role anon nologin; create role service_role nologin bypassrls;
`);
// Up to 0725, then rows as production holds them, then 0726 — so the backfill is proved on real shapes.
const BEFORE = MIGRATIONS.filter((f) => f < "0726");
const AFTER = MIGRATIONS.filter((f) => f >= "0726");
for (const f of BEFORE) await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));

const ORG = (await one(`insert into organizations (id, name) values (gen_random_uuid(), 'Carrier') returning id`)).id;
const row = async (status, email, source = null) =>
  (await one(`insert into drivers (org_id, full_name, status, email, email_source) values ($1, 'D', $2, $3, $4) returning id`, [ORG, status, email, source])).id;
const sourceOf = async (id) => (await one(`select email_source from drivers where id = $1`, [id])).email_source;

const legacyApplicant = await row("applicant", "applicant.typed.this.whole@gmail.com");
const blankApplicant = await row("applicant", "  ");
const hired = await row("active", "driver@gmail.co");
const alreadyMcleod = await row("applicant", "x@example.com", "mcleod");

for (const f of AFTER) await db.exec(read(join("migrations", f)));

ok("an applicant's email from before 0724 becomes typed in 360", (await sourceOf(legacyApplicant)) === "manual");
ok("an applicant with no address is left without a source", (await sourceOf(blankApplicant)) === null);
ok("⚠ a hired driver's email is never claimed by the backfill", (await sourceOf(hired)) === null);
ok("a source already set is left as it is", (await sourceOf(alreadyMcleod)) === "mcleod");

{
  const driver = await row("applicant", "old@example.com");
  const inv = (await one(
    `insert into application_invitations (org_id, driver_id, token_hash, expires_at) values ($1, $2, md5(random()::text), now() + interval '14 days') returning id`,
    [ORG, driver],
  )).id;
  const moved = (await one(`select public.move_applicant_roster_email($1, $2, $3, $4) moved`, [ORG, inv, "old@example.com", "new@example.com"])).moved;
  const r = await one(`select email, email_source from drivers where id = $1`, [driver]);
  ok("the office's correction of an applicant's email is stamped typed in 360", moved === true && r.email === "new@example.com" && r.email_source === "manual");
}
{
  const driver = await row("applicant", "roster@example.com", "mcleod");
  const inv = (await one(
    `insert into application_invitations (org_id, driver_id, token_hash, expires_at) values ($1, $2, md5(random()::text), now() + interval '14 days') returning id`,
    [ORG, driver],
  )).id;
  const moved = (await one(`select public.move_applicant_roster_email($1, $2, $3, $4) moved`, [ORG, inv, "old@example.com", "new@example.com"])).moved;
  ok("…and a refused correction stamps nothing (0594's rule holds)", moved === false && (await sourceOf(driver)) === "mcleod");
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
