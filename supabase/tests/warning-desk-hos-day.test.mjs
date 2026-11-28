// Silvicom 360 — 0664: "logs not submitted" left at one warning per driver-day, and the lines built on the
// duplicates removed so the desk rebuilds them (WARNING-DESK-V2-PLAN A1, D-WD19/D-WD20). A line anybody
// acted on, a closed line and every other rule's line are kept; running it twice changes nothing.
//
// Run: node supabase/tests/warning-desk-hos-day.test.mjs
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
// Everything before 0664, then the rows 0664 must correct, then 0664 itself.
const FIX = "0664_hos_unsubmitted_day_key.sql";
for (const f of MIGRATIONS.filter((m) => m < FIX)) await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Silvicom') returning id`)).id;
const USER = (await one(`insert into auth.users (email) values ('desk@example.test') returning id`)).id;

const warn = (key, kind, at) =>
  db.query(
    `insert into samsara_warnings (org_id, source, source_key, kind, subject_kind, driver_samsara_id, label, happened_at)
     values ($1,'hos',$2,$3,'driver','66189','Missing Driver Certification',$4)`,
    [ORG, key, kind, at],
  );
// The live shape, 2026-11-28: a finished day's row at the day's start, and today's restamped copies.
await warn("66189:unsubmittedLogs:2026-11-25T06:00:00.000Z", "hos_unsubmitted", "2026-11-25T06:00:00.000Z");
await warn("66189:unsubmittedLogs:2026-11-26T06:00:00.000Z", "hos_unsubmitted", "2026-11-26T06:00:00.000Z");
for (const t of ["2026-11-26T13:43:32.992Z", "2026-11-26T14:47:38.463Z", "2026-11-26T15:47:42.447Z"])
  await warn(`66189:unsubmittedLogs:${t}`, "hos_unsubmitted", t);
// A broken driving limit keeps its own moment, minutes and all.
await warn("66189:shiftDrivingHours:2026-11-26T08:42:37.392Z", "hos_driving", "2026-11-26T08:42:37.392Z");

const line = async (rule, subject, status = "new") =>
  (await one(
    `insert into follow_ups (org_id, rule_key, category, severity, subject_kind, subject_samsara_id, status, outcome, closed_at, warning_count, first_at, last_at)
     values ($1,$2,'compliance','normal','driver',$3,$4, case when $4 = 'closed' then 'fixed' end, case when $4 = 'closed' then now() end, 31, '2026-11-20', '2026-11-26')
     returning id, version`,
    [ORG, rule, subject, status],
  ));
const untouched = await line("hos_unsubmitted", "66189");
const called = await line("hos_unsubmitted", "70000");
await db.query(`select transition_follow_up($1,$2,$3,'called','left a voicemail',$4)`, [ORG, called.id, USER, called.version]);
const closed = await line("hos_unsubmitted", "70001", "closed");
const driving = await line("hos_driving", "66189");

await db.exec(read(join("migrations", FIX)));

const keys = (await db.query(`select source_key from samsara_warnings where org_id = $1 and kind = 'hos_unsubmitted' order by 1`, [ORG])).rows.map((r) => r.source_key);
ok("one warning per driver-day remains", JSON.stringify(keys) === JSON.stringify(["66189:unsubmittedLogs:2026-11-25T06:00:00.000Z", "66189:unsubmittedLogs:2026-11-26T06:00:00.000Z"]), JSON.stringify(keys));
ok("a broken driving limit is untouched", (await one(`select count(*)::int n from samsara_warnings where kind = 'hos_driving'`)).n === 1);
const ids = (await db.query(`select id from follow_ups where org_id = $1`, [ORG])).rows.map((r) => r.id);
ok("an open logs line nobody acted on is removed, to be rebuilt", !ids.includes(untouched.id));
ok("a line somebody called about is kept, record and all", ids.includes(called.id) && (await one(`select count(*)::int n from follow_up_actions where follow_up_id = $1`, [called.id])).n === 1);
ok("a closed line is kept", ids.includes(closed.id));
ok("another rule's line is kept", ids.includes(driving.id));

await db.exec(read(join("migrations", FIX)));
ok("running it again changes nothing", (await one(`select count(*)::int n from samsara_warnings where org_id = $1`, [ORG])).n === 3 && (await one(`select count(*)::int n from follow_ups where org_id = $1`, [ORG])).n === 3);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
