// Silvicom 360 — the dispatch workers' flow record (migration 0773, DISPATCH-WORKERS-PLAN DSW-F1, D-DSW75).
//
// What it pins:
//   1. the three tables exist with row level security on, and no client role can read or write them;
//   2. unit runs are partitioned by month from the first day — a default and at least one month ahead, named by
//      scripts/lib/partitions.mjs's rule, each child with RLS on — so 0759's daily sweep keeps them ahead;
//   3. unit runs are append-only: an update or a delete is refused by name (OP001), a correction is a new row;
//   4. a unit's answer is one of five, and `unknown` and its reason come together (D-DSW18, D-DSW98);
//   5. only the three flows' keys are accepted;
//   6. a payload is stored once per flow run (D-DSW75), and a posting once per read.
//
// Run: node supabase/tests/dispatch-flow-record.test.mjs

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { partitionParentOf } from "../../scripts/lib/partitions.mjs";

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
const all = async (q, p = []) => (await db.query(q, p)).rows;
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

const TABLES = ["dispatch_unit_runs", "dispatch_unit_payloads", "dispatch_postings"];
const ym = (d) => `y${d.getUTCFullYear()}m${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const monthAhead = (n) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)); };
const org = (await db.query(`insert into organizations (id,name) values (gen_random_uuid(),'T') returning id`)).rows[0].id;
const H = (c) => c.repeat(64);

// ── 1. RLS on, closed to clients ───────────────────────────────────────────────────────────────────────
const rls = await all(`select relname, relrowsecurity from pg_class where relname = any($1) and relkind in ('r','p')`, [TABLES]);
ok("the three tables exist with row level security on",
  rls.length === 3 && rls.every((r) => r.relrowsecurity === true), JSON.stringify(rls));
const pol = await all(`select tablename from pg_policies where tablename = any($1)`, [TABLES]);
ok("no client policy on any of them (deny-all on purpose)", pol.length === 0, JSON.stringify(pol));

// ── 2. unit runs: partitioned by month from the first day ──────────────────────────────────────────────
const kids = await all(`select c.relname child, c.relrowsecurity rls from pg_inherits i
  join pg_class c on c.oid = i.inhrelid join pg_class p on p.oid = i.inhparent
  where p.relname = 'dispatch_unit_runs' and c.relkind = 'r'`);
const names = new Set(kids.map((k) => k.child));
ok("unit runs have a default, this month and the next, each with RLS on",
  names.has("dispatch_unit_runs_default") && names.has(`dispatch_unit_runs_${ym(monthAhead(0))}`)
    && names.has(`dispatch_unit_runs_${ym(monthAhead(1))}`) && kids.every((k) => k.rls === true), JSON.stringify(kids));
ok("every child folds to its parent under the one naming rule",
  kids.every((k) => partitionParentOf(k.child, new Set(["dispatch_unit_runs"])) === "dispatch_unit_runs"), JSON.stringify(kids));
ok("the payloads and the postings are not partitioned",
  (await all(`select 1 from pg_partitioned_table pt join pg_class c on c.oid = pt.partrelid
    where c.relname in ('dispatch_unit_payloads','dispatch_postings')`)).length === 0);

// ── 3. append-only ─────────────────────────────────────────────────────────────────────────────────────
const run = (over = {}) => {
  const r = { flow_key: "load_search", unit_key: "free_time", answer: "value", unknown_why: null, ...over };
  return db.query(`insert into dispatch_unit_runs (org_id, flow_key, flow_run_id, unit_key, unit_version, input_hash,
      output_hash, read_ids, answer, unknown_why, started_at, duration_ms)
    values ($1, $2, gen_random_uuid(), $3, 1, $4, $5, $6, $7, $8, now(), 12) returning id`,
    [org, r.flow_key, r.unit_key, H("a"), H("b"), JSON.stringify({ loads: ["L1"] }), r.answer, r.unknown_why]);
};
const first = (await run()).rows[0].id;
ok("a unit run is written", typeof first === "string");
ok("an update of a unit run is refused (OP001)",
  (await sqlstate(`update dispatch_unit_runs set duration_ms = 1 where id = $1`, [first])) === "OP001");
ok("a delete of a unit run is refused (OP001)",
  (await sqlstate(`delete from dispatch_unit_runs where id = $1`, [first])) === "OP001");

// ── 4. the answer ──────────────────────────────────────────────────────────────────────────────────────
ok("unknown with its reason is accepted",
  (await run({ answer: "unknown", unknown_why: "no clock under 15 minutes old" })).rows.length === 1);
ok("unknown without a reason is refused", (await sqlstate(
  `insert into dispatch_unit_runs (org_id, flow_key, flow_run_id, unit_key, unit_version, answer, started_at, duration_ms)
   values ($1, 'load_search', gen_random_uuid(), 'free_time', 1, 'unknown', now(), 1)`, [org])) === "23514");
ok("a reason on a yes is refused", (await sqlstate(
  `insert into dispatch_unit_runs (org_id, flow_key, flow_run_id, unit_key, unit_version, answer, unknown_why, started_at, duration_ms)
   values ($1, 'load_search', gen_random_uuid(), 'free_time', 1, 'yes', 'x', now(), 1)`, [org])) === "23514");
ok("an answer outside the five is refused", (await sqlstate(
  `insert into dispatch_unit_runs (org_id, flow_key, flow_run_id, unit_key, unit_version, answer, started_at, duration_ms)
   values ($1, 'load_search', gen_random_uuid(), 'free_time', 1, 'maybe', now(), 1)`, [org])) === "23514");

// ── 5. the three flows ─────────────────────────────────────────────────────────────────────────────────
ok("each of the three flow keys is accepted",
  (await run({ flow_key: "load_booking" })).rows.length === 1 && (await run({ flow_key: "truck_planning" })).rows.length === 1);
ok("a fourth flow key is refused", (await sqlstate(
  `insert into dispatch_unit_runs (org_id, flow_key, flow_run_id, unit_key, unit_version, answer, started_at, duration_ms)
   values ($1, 'repairs', gen_random_uuid(), 'free_time', 1, 'yes', now(), 1)`, [org])) === "23514");

// ── 6. once per flow run, once per read ────────────────────────────────────────────────────────────────
const fr = (await all(`select gen_random_uuid() id`))[0].id;
const pay = (flowRun) => sqlstate(`insert into dispatch_unit_payloads (org_id, flow_run_id, hash, payload) values ($1, $2, $3, '{}')`,
  [org, flowRun, H("c")]);
ok("a payload is stored", (await pay(fr)) === null);
ok("the same payload twice in one flow run is refused (23505)", (await pay(fr)) === "23505");
ok("the same payload in another flow run is its own row", (await pay((await all(`select gen_random_uuid() id`))[0].id)) === null);
const post = (at) => sqlstate(`insert into dispatch_postings (org_id, source, source_posting_id, read_at, posting)
  values ($1, 'source_own', 'P-1', $2, '{"x":1}')`, [org, at]);
ok("a posting read twice is two rows", (await post("2026-12-10T10:00:00Z")) === null && (await post("2026-12-10T11:00:00Z")) === null);
ok("the same posting in the same read is refused (23505)", (await post("2026-12-10T10:00:00Z")) === "23505");

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
