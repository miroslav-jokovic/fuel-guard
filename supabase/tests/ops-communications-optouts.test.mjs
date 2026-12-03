// ORC-M4 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC37): `driver_message_optouts` (0702) — a driver's opt-out of one
// message category, on every channel. Proves: the category CHECK is the desk's own (`follow_ups`' CHECK, so
// there is no second list); channel is `all` only; a STOP can only opt out and a START only resume; another
// carrier's driver is refused; the table is append-only for every role, with one exception — the
// roster merge moves `driver_id`; the applicant purge refuses (PA011) rather than delete one; and RLS is on
// with no client policy.
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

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
const count = async (q, p = []) => Number((await one(q, p)).n);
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
await db.exec(
  "grant usage on schema public, storage to anon, authenticated, service_role;" +
  "alter default privileges in schema public grant all on tables to anon, authenticated, service_role;" +
  "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;",
);
for (const f of MIGRATIONS) {
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
}

const ADMIN = randomUUID();
await db.query(`insert into auth.users (id, email) values ($1, 'admin@t')`, [ADMIN]);
const ORG = (await one(`insert into organizations (id, name) values (gen_random_uuid(), 'Carrier') returning id`)).id;
const OTHER = (await one(`insert into organizations (id, name) values (gen_random_uuid(), 'Other') returning id`)).id;
await db.query(`insert into memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [ORG, ADMIN]);
const driver = async (org, name, status = "active") =>
  (await one(`insert into drivers (org_id, full_name, status) values ($1, $2, $3) returning id`, [org, name, status])).id;
const D1 = await driver(ORG, "Driver One");
const D1DUP = await driver(ORG, "Driver One (duplicate)");
const X = await driver(OTHER, "Someone else's driver");

const optOut = (o = {}) => {
  const p = { org_id: ORG, driver_id: D1, category: "idling", state: "opted_out", source: "sms_stop", ...o };
  const cols = Object.keys(p);
  return db.query(
    `insert into driver_message_optouts (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    cols.map((c) => p[c]));
};
const tryOptOut = async (o) => { try { await optOut(o); return null; } catch (e) { return e.code ?? String(e.message); } };
const checkList = async (table, constraint) => {
  const def = (await one(
    `select pg_get_constraintdef(c.oid) d from pg_constraint c where c.conrelid = $1::regclass and c.conname = $2`,
    [table, constraint]))?.d ?? "";
  return [...def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
};

// ── one vocabulary ────────────────────────────────────────────────────────────────────────────────
const mine = await checkList("public.driver_message_optouts", "driver_message_optouts_category_check");
const desks = await checkList("public.follow_ups", "follow_ups_category_check");
ok("the category CHECK is exactly follow_ups' category CHECK (one vocabulary, idling included)",
  mine.length === 5 && JSON.stringify(mine) === JSON.stringify(desks), `${JSON.stringify(mine)} vs ${JSON.stringify(desks)}`);
ok("an idling STOP is recorded", (await tryOptOut({})) === null);
ok("a category outside the desk's list is refused (23514)", (await tryOptOut({ category: "fuel" })) === "23514");
ok("a channel other than all is refused (23514): an opt-out is honoured on every channel",
  (await tryOptOut({ channel: "sms" })) === "23514");
ok("a text's STOP cannot resume (23514)", (await tryOptOut({ source: "sms_stop", state: "resumed" })) === "23514");
ok("a text's START cannot opt out (23514)", (await tryOptOut({ source: "sms_start", state: "opted_out" })) === "23514");
ok("the app's own control may say either", (await tryOptOut({ source: "driver_app", state: "resumed", category: "safety" })) === null);
ok("another carrier's driver is refused (23503)", (await tryOptOut({ driver_id: X })) === "23503");
ok("RLS is on, with no client policy",
  (await one(`select relrowsecurity r from pg_class where oid = 'public.driver_message_optouts'::regclass`)).r === true
  && (await count(`select count(*) n from pg_policies where tablename = 'driver_message_optouts'`)) === 0);

// ── a later fact lifts an earlier one without editing it ─────────────────────────────────────────
await optOut({ category: "safety", state: "resumed", source: "sms_start" });
const newest = async (d, c) => (await one(
  `select state from driver_message_optouts where org_id = $1 and driver_id = $2 and category = $3
    order by recorded_at desc, id desc limit 1`, [ORG, d, c]))?.state ?? null;
ok("a START is a new row beside the STOP, never an edit: every fact stays",
  (await count(`select count(*) n from driver_message_optouts where driver_id = $1`, [D1])) === 3);
ok("idling's newest fact is still opted_out", (await newest(D1, "idling")) === "opted_out");

// ── append-only, for the service role too ─────────────────────────────────────────────────────────
const ROW = (await one(`select id from driver_message_optouts where driver_id = $1 and category = 'idling'`, [D1])).id;
await db.exec("set role service_role");
ok("an opt-out is never edited (CM030)",
  (await sqlstate(`update driver_message_optouts set state = 'resumed' where id = $1`, [ROW])) === "CM030");
ok("moving driver_id together with another column is refused (CM030)",
  (await sqlstate(`update driver_message_optouts set driver_id = $2, category = 'safety' where id = $1`, [ROW, D1DUP])) === "CM030");
ok("an opt-out is never deleted (CM031)", (await sqlstate(`delete from driver_message_optouts where id = $1`, [ROW])) === "CM031");
await db.exec("reset role");

// ── the roster merge moves the duplicate's opt-outs ───────────────────────────────────────────────
const DUPROW = (await optOut({ driver_id: D1DUP, category: "route" })).rows[0].id;
const mergeState = await sqlstate(`select merge_driver_v2($1, $2, $3, $4::jsonb)`,
  [ORG, D1DUP, D1, JSON.stringify([{ table: "driver_message_optouts", column: "driver_id", org_scoped: true }])]);
ok("the merge moves an opt-out to the surviving driver: the person's word goes with the person",
  mergeState === null && (await one(`select driver_id from driver_message_optouts where id = $1`, [DUPROW])).driver_id === D1,
  String(mergeState));

// ── the applicant purge never deletes an opt-out silently ───────────────────────────────────────
const APP = await driver(ORG, "Applicant Ann", "applicant");
await optOut({ driver_id: APP, category: "safety" });
ok("an applicant holding an opt-out is refused by the purge (PA011), and the opt-out stays",
  (await sqlstate(`select purge_applicant($1, $2, $3)`, [ORG, APP, ADMIN])) === "PA011"
  && (await count(`select count(*) n from driver_message_optouts where driver_id = $1`, [APP])) === 1);
const PLAIN = await driver(ORG, "Applicant Bo", "applicant");
ok("an applicant with none is purged as before", (await sqlstate(`select purge_applicant($1, $2, $3)`, [ORG, PLAIN, ADMIN])) === null);
const delState = await sqlstate(`delete from drivers where id = $1`, [APP]);
ok("a plain driver delete never takes an opt-out with it (refused, the row stays)",
  delState !== null && (await count(`select count(*) n from driver_message_optouts where driver_id = $1`, [APP])) === 1, String(delState));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
