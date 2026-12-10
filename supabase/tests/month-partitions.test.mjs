// Silvicom 360 — month partitions for any partitioned table (migration 0759, DISPATCH-WORKERS-PLAN DSW-F0, D-DSW75).
//
// What it pins:
//   1. `ensure_month_partitions(parent)` makes, for a table it has never seen, the same children 0691 makes for the
//      ops tables: `<parent>_default` and UTC months named by scripts/lib/partitions.mjs's one rule, RLS on, at least
//      one month ahead — and is idempotent;
//   2. it refuses, by name, a table it cannot serve (not partitioned, partitioned by list, or on a date column);
//   3. `ensure_all_month_partitions()` covers every qualifying table — a new one included — and one table whose
//      catch-all already holds a month's rows does not stop the others;
//   4. neither function is callable by a client.
//
// Run: node supabase/tests/month-partitions.test.mjs

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { isPartitionChildName, partitionParentOf } from "../../scripts/lib/partitions.mjs";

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

const ym = (d) => `y${d.getUTCFullYear()}m${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const monthAhead = (n) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)); };
const childrenOf = async (parent) => (await all(`
  select c.relname child, c.relrowsecurity rls from pg_inherits i
    join pg_class c on c.oid = i.inhrelid join pg_class p on p.oid = i.inhparent
   where p.relname = $1 and c.relkind = 'r' order by 1`, [parent]));
const set = (xs) => JSON.stringify([...xs].sort());

// A table the migrations never heard of — the dispatch workers' unit runs will be the first real one (DSW-F1).
await db.exec(`create table public.probe_runs (id uuid not null default gen_random_uuid(), at timestamptz not null,
  primary key (id, at)) partition by range (at);
  alter table public.probe_runs enable row level security;`);

// ── 1. any table, one naming rule ──────────────────────────────────────────────────────────────────────
const made = (await all(`select * from ensure_month_partitions('probe_runs')`)).map((r) => Object.values(r)[0]);
const want = ["default", ym(monthAhead(0)), ym(monthAhead(1)), ym(monthAhead(2))].map((s) => `probe_runs_${s}`);
ok("a new table gets its catch-all, this month and two months ahead", set(made) === set(want), JSON.stringify(made));
const kids = await childrenOf("probe_runs");
ok("every child follows the one naming rule and folds to its parent",
  kids.length === 4 && kids.every((k) => isPartitionChildName(k.child) && partitionParentOf(k.child, new Set(["probe_runs"])) === "probe_runs"),
  JSON.stringify(kids));
ok("every child has row level security on", kids.every((k) => k.rls === true));
ok("calling it again creates nothing", (await all(`select * from ensure_month_partitions('probe_runs')`)).length === 0);
ok("zero months ahead is refused — always at least one", (await sqlstate(`select ensure_month_partitions('probe_runs', current_date, 0)`)) === "22023");

await db.exec(`set timezone = 'America/Chicago'`);
const m1 = monthAhead(1);
await db.query(`insert into probe_runs (at) values ($1), ($2)`, [m1.toISOString(), new Date(m1.getTime() - 1000).toISOString()]);
const landed = await all(`select tableoid::regclass::text t from probe_runs order by at`);
ok("months are UTC months, whatever the session's time zone",
  landed[0]?.t === `probe_runs_${ym(monthAhead(0))}` && landed[1]?.t === `probe_runs_${ym(monthAhead(1))}`, JSON.stringify(landed));
await db.exec(`reset timezone`);

// ── 2. refused by name, never guessed at ───────────────────────────────────────────────────────────────
await db.exec(`create table public.probe_plain (at timestamptz);
  create table public.probe_by_list (k text not null) partition by list (k);
  create table public.probe_by_day (d date not null) partition by range (d);`);
ok("a table that is not partitioned is refused", (await sqlstate(`select ensure_month_partitions('probe_plain')`)) === "22023");
ok("a table partitioned by list is refused", (await sqlstate(`select ensure_month_partitions('probe_by_list')`)) === "22023");
ok("a table partitioned on a date column is refused", (await sqlstate(`select ensure_month_partitions('probe_by_day')`)) === "22023");
ok("a table that does not exist is refused", (await sqlstate(`select ensure_month_partitions('no_such_table')`)) === "22023");

// ── 3. the daily sweep ─────────────────────────────────────────────────────────────────────────────────
await db.exec(`create table public.probe_late (id uuid not null default gen_random_uuid(), at timestamptz not null,
  primary key (id, at)) partition by range (at);`);
const swept = (await all(`select * from ensure_all_month_partitions()`)).map((r) => Object.values(r)[0]);
ok("the sweep makes a table's months the day it exists, and touches no other",
  set(swept) === set(["default", ym(monthAhead(0)), ym(monthAhead(1)), ym(monthAhead(2))].map((s) => `probe_late_${s}`)),
  JSON.stringify(swept));
ok("the sweep leaves list- and date-partitioned tables alone",
  (await childrenOf("probe_by_list")).length === 0 && (await childrenOf("probe_by_day")).length === 0);

// probe_runs' catch-all takes a row three months ahead, so the sweep cannot make that month (23514) — and must
// still make probe_late's.
await db.exec(`drop table probe_late_${ym(monthAhead(2))}`);
await db.query(`insert into probe_runs (at) values ($1)`, [new Date(monthAhead(3).getTime() + 60_000).toISOString()]);
ok("the table itself refuses a month its catch-all holds rows of",
  (await sqlstate(`select ensure_month_partitions('probe_runs', current_date, 3)`)) === "23514");
const after = (await all(`select * from ensure_all_month_partitions(3)`)).map((r) => Object.values(r)[0]);
ok("one table's refusal does not stop the sweep for the others",
  after.includes(`probe_late_${ym(monthAhead(2))}`) && after.includes(`probe_late_${ym(monthAhead(3))}`)
    && !after.includes(`probe_runs_${ym(monthAhead(3))}`), JSON.stringify(after));

// ── 4. closed to clients ───────────────────────────────────────────────────────────────────────────────
const exec = await all(`select r.rolname, p.proname, has_function_privilege(r.rolname, p.oid, 'execute') can
  from pg_proc p cross join (select rolname from pg_roles where rolname in ('anon','authenticated')) r
  where p.proname in ('ensure_month_partitions','ensure_all_month_partitions')`);
ok("neither function is callable by anon or authenticated", exec.length === 4 && exec.every((r) => r.can === false), JSON.stringify(exec));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
