// FuelGuard — 0670's one-time repair: links whose every permission is on paper get their stamp
// (ADD-AND-SEND-PLAN.md AS-0).
//
// Every migration is applied to an empty database first, so 0670 has nothing to repair then. The rows
// below are the shapes production holds, written AFTER the migrations, and 0670's statement is run again
// over them — which is the only way to execute a data repair against data.
//
// Run:  node supabase/tests/paper-permissions-close.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const MIGRATIONS = readdirSync(join(SUPA, "migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort();
const REPAIR = MIGRATIONS.find((f) => f.startsWith("0670_"));

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0,
  fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];

// Supabase-managed schemas, shimmed identically to rls.test.mjs.
await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (
    id text primary key, name text, public boolean default false, file_size_limit bigint,
    allowed_mime_types text[], owner uuid, created_at timestamptz default now(), updated_at timestamptz default now()
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz default now()
  );
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text)
  returns text[]
  language sql
  immutable
  as $fn$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
  $fn$;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create role supabase_auth_admin nologin;
  create role authenticated nologin;
  create role anon nologin;
  create role service_role nologin bypassrls;
`);
for (const f of MIGRATIONS)
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'T') returning id`)).id;
const driver = async (name) =>
  (await one(`insert into drivers (org_id, full_name, status) values ($1,$2,'applicant') returning id`, [ORG, name])).id;
const invite = async (drv, label, revoked = false) =>
  (
    await one(
      `insert into application_invitations (org_id, driver_id, token_hash, expires_at, revoked_at)
         values ($1, $2, $3, now() + interval '14 days', ${revoked ? "now()" : "null"}) returning id`,
      [ORG, drv, `hash-${label}`],
    )
  ).id;
// A paper permission as the office's route writes it, on a given day.
const paper = (drv, inv, purpose, at) =>
  db.query(
    `insert into driver_authorizations
       (org_id, driver_id, invitation_id, purpose, disclosure_version, disclosure_text, method, signed_name,
        intent_statement, signed_on, created_at)
     values ($1,$2,$3,$4,'v1','Text','wet_signature','A Driver','I authorize.', '2026-11-01', $5)`,
    [ORG, drv, inv, purpose, at],
  );
const SIX = ["fcra_disclosure", "psp", "mvr", "previous_employer", "drug_alcohol", "clearinghouse"];
const stampOf = async (inv) => (await one(`select releases_completed_at as s from application_invitations where id = $1`, [inv])).s;

// All six on paper, the last on the 3rd.
const D1 = await driver("All Paper");
const ALL = await invite(D1, "all");
for (const [i, p] of SIX.entries()) await paper(D1, ALL, p, `2026-11-0${i === 5 ? 3 : 1}T10:00:00Z`);

// Five of six.
const D2 = await driver("Five Paper");
const FIVE = await invite(D2, "five");
for (const p of SIX.slice(1)) await paper(D2, FIVE, p, "2026-11-01T10:00:00Z");

// All six, but the link was ended.
const D3 = await driver("Revoked Link");
const GONE = await invite(D3, "gone", true);
for (const p of SIX) await paper(D3, GONE, p, "2026-11-01T10:00:00Z");

// All six, and already stamped by the applicant's own ceremony on the 2nd.
const D4 = await driver("Already Stamped");
const DONE = await invite(D4, "done");
for (const p of SIX) await paper(D4, DONE, p, "2026-11-01T10:00:00Z");
await db.query(`update application_invitations set releases_completed_at = '2026-11-02T09:00:00Z' where id = $1`, [DONE]);

await db.exec(read(join("migrations", REPAIR)));

const allStamp = await stampOf(ALL);
ok("all six on paper: the link is stamped", allStamp !== null);
ok(
  "at the moment the LAST permission landed, not the repair's",
  allStamp && new Date(allStamp).toISOString() === "2026-11-03T10:00:00.000Z",
  String(allStamp),
);
ok("five of six: left open", (await stampOf(FIVE)) === null);
ok("a revoked link is history and is left alone", (await stampOf(GONE)) === null);
const doneStamp = await stampOf(DONE);
ok(
  "a stamp already set is never moved",
  doneStamp && new Date(doneStamp).toISOString() === "2026-11-02T09:00:00.000Z",
  String(doneStamp),
);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
