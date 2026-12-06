// Silvicom 360 — whether each operations briefing is sent (migration 0727, owner ruling 2026-12-06:
// "stop sending these emails by default"). The facts worth pinning: a carrier with no row is OFF, a
// carrier that had already named a person on the DAILY briefing keeps it on, and the weekly starts off
// for everybody — the carry-over reads the routes, never an org id.
//
// Run: node supabase/tests/briefing-settings.test.mjs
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
// Everything before 0727, so the carry-over can be run on routes a carrier saved before it.
const run = async (f) => db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
const THIS = MIGRATIONS.find((f) => f.startsWith("0727_"));
for (const f of MIGRATIONS.filter((f) => f < THIS)) await run(f);

const org = async (name) => (await one(`insert into organizations (id, name) values (gen_random_uuid(), $1) returning id`, [name])).id;
const NAMED = await org("Named the daily");
const ROLES = await org("Roles only");
const NOBODY = await org("Never routed");
const PERSON = (await one(`insert into auth.users (email) values ('owner@example.com') returning id`)).id;
const route = (o, alert, kind, key, enabled) =>
  db.query(`insert into notification_routes (org_id, alert, recipient_kind, recipient_key, channel, enabled) values ($1, $2, $3, $4, 'email', $5)`, [o, alert, kind, key, enabled]);
await route(NAMED, "ops_briefing_daily", "role", "admin", false);
await route(NAMED, "ops_briefing_daily", "user", PERSON, true);
await route(NAMED, "ops_briefing_weekly", "user", PERSON, true);
// A carrier that only changed the roles chose nobody by name: it starts off like everybody else.
await route(ROLES, "ops_briefing_daily", "role", "fleet_manager", true);

await run(THIS);
const rows = async (o) => (await db.query(`select kind, sending_on from briefing_settings where org_id = $1 order by kind`, [o])).rows;

ok("a carrier that named a person on the daily briefing keeps the daily on", JSON.stringify(await rows(NAMED)) === JSON.stringify([{ kind: "daily", sending_on: true }]), JSON.stringify(await rows(NAMED)));
ok("the weekly starts off even where a person was named on it — no row", !(await rows(NAMED)).some((r) => r.kind === "weekly"));
ok("role-only routing and no routing at all both start off — no row", (await rows(ROLES)).length === 0 && (await rows(NOBODY)).length === 0);
ok("one row per carrier per briefing (23505)", (await code(`insert into briefing_settings (org_id, kind, sending_on) values ($1, 'daily', false)`, [NAMED])) === "23505");
ok("only the two briefings exist (23514)", (await code(`insert into briefing_settings (org_id, kind, sending_on) values ($1, 'monthly', true)`, [NOBODY])) === "23514");
ok("a switch is a yes or a no, never unknown (23502)", (await code(`insert into briefing_settings (org_id, kind, sending_on) values ($1, 'weekly', null)`, [NOBODY])) === "23502");
ok("row level security is on, with no client policy", (await one(`select relrowsecurity from pg_class where relname = 'briefing_settings'`)).relrowsecurity === true &&
  (await one(`select count(*)::int n from pg_policies where tablename = 'briefing_settings'`)).n === 0);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
