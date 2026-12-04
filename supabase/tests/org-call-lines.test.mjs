// Silvicom 360 — the carrier's safety and payroll lines (migration 0712; DRIVER-APP-ENTERPRISE-PLAN DF-8, S8c).
//
// What must hold: both lines are nullable (no number = no call row), store only a number the phone can dial as
// stored (E.164, the same rule as 0709's dispatch line), and leave the dispatch line as it was.
//
// Run:  node supabase/tests/org-call-lines.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const ALL = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();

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
const num = async (q, p = []) => Number((await one(q, p)).n);
const err = (p) => p.then(() => null, (e) => ({ code: e.code ?? "?", msg: e.message }));

// Supabase-managed schemas, shimmed identically to rls.test.mjs.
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
for (const f of ALL) {
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
}

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────
const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Carrier') returning id`)).id;

const set = (col, v) => err(db.query(`update organizations set ${col} = $2 where id = $1`, [ORG, v]));
for (const col of ["safety_phone_e164", "payroll_phone_e164"]) {
  ok(`${col} starts empty`, (await one(`select ${col} v from organizations where id=$1`, [ORG])).v === null);
  ok(`${col} keeps a dialable E.164 number`, (await set(col, "+13125550142")) === null);
  const bad = await Promise.all(["3125550142", "+1 312 555 0142", "+0123456789", ""].map((v) => set(col, v)));
  ok(`${col} refuses a number the phone cannot dial as stored (23514)`, bad.every((r) => r?.code === "23514"), JSON.stringify(bad));
  ok(`${col} clears to null`, (await set(col, null)) === null);
}
ok("the dispatch line keeps 0709's rule", (await set("dispatch_phone_e164", "312")).code === "23514");

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
