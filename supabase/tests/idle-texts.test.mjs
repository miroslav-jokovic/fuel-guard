// Silvicom 360 — idle texts (migration 0677: idle_episodes, idle_texts, idle_text_settings).
//
// What these pin: one episode per (truck, instant the ECU said Idle), so a detector that looks every
// minute cannot write a stop twice; an ended episode carries its reason; a text is one per (episode,
// kind) and, once written, can be neither changed nor deleted (evidence of what a driver was sent);
// the switch takes only off | watch | on.
//
// Run: node supabase/tests/idle-texts.test.mjs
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
for (const f of MIGRATIONS) await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Silvicom') returning id`)).id;
const TRUCK = (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,'816',150) returning id`, [ORG])).id;
const episode = (since) => sqlstate(
  `insert into idle_episodes (org_id, vehicle_id, idle_since, started_lat, started_lng, state, last_checked_at)
   values ($1,$2,$3,42.03,-88.28,'IL',now()) on conflict (org_id, vehicle_id, idle_since) do update set last_checked_at = excluded.last_checked_at`,
  [ORG, TRUCK, since],
);
ok("an episode lands", (await episode("2026-12-01T17:30:00Z")) === null);
ok("the same stop looked at again stays one row", (await episode("2026-12-01T17:30:00Z")) === null &&
  (await one(`select count(*)::int n from idle_episodes where vehicle_id=$1`, [TRUCK])).n === 1);
const EP = (await one(`select id from idle_episodes where vehicle_id=$1`, [TRUCK])).id;
ok("an end without its reason is refused", (await sqlstate(`update idle_episodes set ended_at=now() where id=$1`, [EP])) === "23514");
ok("a decision outside the four is refused", (await sqlstate(`update idle_episodes set decision='sent' where id=$1`, [EP])) === "23514");

const text = (kind, mode = "watch") => sqlstate(
  `insert into idle_texts (org_id, episode_id, kind, mode, body) values ($1,$2,$3,$4,'Silvicom: truck 816 has been idling 20 min while parked. Reply STOP to end.')`,
  [ORG, EP, kind, mode],
);
ok("a watched first text lands", (await text("first")) === null);
ok("a second first text for the same stop is refused", (await text("first")) === "23505");
ok("an unknown kind is refused", (await text("third")) === "23514");
ok("an unknown mode is refused", (await text("second", "queued")) === "23514");
ok("a text cannot be changed", (await sqlstate(`update idle_texts set mode='sent' where episode_id=$1`, [EP])) === "IT001");
ok("a text cannot be deleted", (await sqlstate(`delete from idle_texts where episode_id=$1`, [EP])) === "IT001");
const D1 = (await one(`insert into drivers (org_id, full_name) values ($1,'Ana One') returning id`, [ORG])).id;
const D2 = (await one(`insert into drivers (org_id, full_name) values ($1,'Ana Two') returning id`, [ORG])).id;
await db.query(`alter table idle_texts disable trigger idle_texts_append_only`);
await db.query(`update idle_texts set driver_id=$1 where episode_id=$2`, [D1, EP]);
await db.query(`alter table idle_texts enable trigger idle_texts_append_only`);
ok("a driver merge may move the text to the canonical driver, and nothing else may change with it",
  (await sqlstate(`update idle_texts set driver_id=$1 where episode_id=$2`, [D2, EP])) === null &&
  (await sqlstate(`update idle_texts set driver_id=$1, body='changed body text here' where episode_id=$2`, [D1, EP])) === "IT001");
ok("an episode with a text cannot be deleted out from under it", ["23001", "23503"].includes(await sqlstate(`delete from idle_episodes where id=$1`, [EP])));

ok("the switch takes watch", (await sqlstate(`insert into idle_text_settings (org_id) values ($1)`, [ORG])) === null &&
  (await one(`select mode from idle_text_settings where org_id=$1`, [ORG])).mode === "watch");
ok("the switch refuses anything but off | watch | on", (await sqlstate(`update idle_text_settings set mode='live' where org_id=$1`, [ORG])) === "23514");
for (const t of ["idle_episodes", "idle_texts", "idle_text_settings"]) {
  ok(`${t} has RLS on`, (await one(`select relrowsecurity r from pg_class where relname=$1`, [t])).r === true);
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
