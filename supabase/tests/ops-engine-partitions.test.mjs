// Silvicom 360 — the orchestrator's monthly partitions (migration 0691, ORC-K2) and the Q-ORC1
// amendment of 2026-12-02 (docs/plans/architecture/orchestrator-log/2026-12-02-ORC-K2.md):
//
//   1. every child the database holds follows the ONE naming rule (scripts/lib/partitions.mjs);
//   2. a database gaining a month the migrations never built is NOT schema drift — fingerprinted with
//      schema-drift.mjs's own FINGERPRINT_SQL and fold, before and after creating the month — while a
//      real difference on a child still is;
//   3. ops_ensure_partitions() always creates at least one month ahead, months are UTC months, and a
//      row in the catch-all is what partition_health() reports for platform health to page on.
//
// Run: node supabase/tests/ops-engine-partitions.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FINGERPRINT_SQL, diffLines, foldSides } from "../../scripts/schema-drift.mjs";
import { isPartitionChildName, partitionParentOf } from "../../scripts/lib/partitions.mjs";
import { classifyPartitions } from "../../scripts/platform-health.mjs";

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
// The tables declared `"partition": "month"` in scripts/table-modules.json — DERIVED, never typed, so a new
// partitioned table (ORC-M1's `communication_events`, PH-23's) is checked here the day it is declared, and a
// declaration the database does not honour fails the first assertion below. (Plan author's ruling, 2026-12-02,
// made in lane M's PR #2906.)
const PARENTS = Object.entries(JSON.parse(readFileSync(join(SUPA, "..", "scripts", "table-modules.json"), "utf8")).tables)
  .filter(([, t]) => t.lifecycle?.partition === "month").map(([name]) => name).sort();
const OPS_PARENTS = PARENTS.filter((p) => p.startsWith("ops_"));
const ym = (d) => `y${d.getUTCFullYear()}m${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const monthAhead = (n) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)); };
const children = async () => (await all(`
  select c.relname child, p.relname parent from pg_inherits i
    join pg_class c on c.oid = i.inhrelid join pg_class p on p.oid = i.inhparent
   where p.relkind = 'p' and p.relnamespace = 'public'::regnamespace order by 1`));

// ── what the migration built ────────────────────────────────────────────────────────────────────────
const parents = (await all(`select relname from pg_class where relkind='p' and relnamespace='public'::regnamespace order by 1`)).map((r) => r.relname);
ok("exactly the tables table-modules.json declares partitioned are partitioned", JSON.stringify(parents) === JSON.stringify(PARENTS), JSON.stringify(parents));
const built = await children();
ok("each has its catch-all, this month and at least one month ahead",
  PARENTS.every((p) => ["default", ym(monthAhead(0)), ym(monthAhead(1))].every((s) => built.some((c) => c.child === `${p}_${s}`))));

// ── 1. one naming rule ──────────────────────────────────────────────────────────────────────────────
const parentSet = new Set(PARENTS);
ok("every child in the database follows the naming rule and folds to its real parent",
  built.length > 0 && built.every((c) => isPartitionChildName(c.child) && partitionParentOf(c.child, parentSet) === c.parent),
  JSON.stringify(built.filter((c) => partitionParentOf(c.child, parentSet) !== c.parent)));
ok("every child has RLS on", (await all(`select c.relname from pg_inherits i join pg_class c on c.oid=i.inhrelid where c.relkind = 'r' and not c.relrowsecurity`)).length === 0);

// ── 3. always one month ahead; UTC months ───────────────────────────────────────────────────────────
ok("asking for zero months ahead is refused", (await sqlstate(`select ops_ensure_partitions(current_date, 0)`)) === "22023");
const next3 = ym(monthAhead(3));
await db.exec(`set timezone = 'America/Chicago'`);
const before = (await all(FINGERPRINT_SQL)).map((r) => `${r.k}  ${r.v}`);
const created = (await all(`select * from ops_ensure_partitions((now() at time zone 'utc')::date, 3)`)).map((r) => Object.values(r)[0]);
ok("the runner's call creates the missing month for every parent, and only that",
  JSON.stringify(created.sort()) === JSON.stringify(OPS_PARENTS.map((p) => `${p}_${next3}`).sort()), JSON.stringify(created));
ok("calling it again creates nothing", (await all(`select * from ops_ensure_partitions((now() at time zone 'utc')::date, 3)`)).length === 0);
const m3 = monthAhead(3);
const at = new Date(m3.getTime()).toISOString();
const justBefore = new Date(m3.getTime() - 1000).toISOString();
await db.query(`insert into ops_action_events (org_id, action_id, event, status, created_at) values ($1, gen_random_uuid(), 'opened', 'pending', $2)`, [ORG, at]);
await db.query(`insert into ops_action_events (org_id, action_id, event, status, created_at) values ($1, gen_random_uuid(), 'opened', 'pending', $2)`, [ORG, justBefore]);
const landed = await all(`select tableoid::regclass::text t, created_at from ops_action_events order by created_at`);
ok("months are UTC months even in a Chicago session: 00:00Z lands in the new month, a second earlier in the one before",
  landed[1]?.t === `ops_action_events_${next3}` && landed[0]?.t === `ops_action_events_${ym(monthAhead(2))}`, JSON.stringify(landed));
await db.exec(`reset timezone`);

// ── 2. a month production has and the migrations never built is not drift ───────────────────────────
const after = (await all(FINGERPRINT_SQL)).map((r) => `${r.k}  ${r.v}`);
ok("the raw fingerprint DOES change when a month is created (so the fold below is doing real work)", diffLines(after, before).onlyA.length > 0);
const folded = foldSides(after, before);
const d = diffLines(folded.a, folded.b);
ok("schema drift folded: production holding next month ≡ the migrations' build", d.onlyA.length === 0 && d.onlyB.length === 0, JSON.stringify(d).slice(0, 400));
ok("the fold names no child at all", folded.a.every((l) => !PARENTS.some((p) => new RegExp(`\\b${p}_(y\\d{4}m\\d{2}|default)\\b`).test(l))));
await db.exec(`alter table ops_action_events_${next3} add constraint stray check (true)`);
const withStray = foldSides((await all(FINGERPRINT_SQL)).map((r) => `${r.k}  ${r.v}`), before);
ok("a real difference made on one child is still drift, reported against its parent",
  diffLines(withStray.a, withStray.b).onlyA.some((l) => l.startsWith("constraint  ops_action_events.stray")), JSON.stringify(diffLines(withStray.a, withStray.b).onlyA));
await db.exec(`alter table ops_action_events_${next3} drop constraint stray`);

// ── 3. the catch-all is watched ─────────────────────────────────────────────────────────────────────
let health = await all(`select * from partition_health()`);
ok("partition_health lists every partitioned table, catch-alls empty and next month ready",
  health.length === PARENTS.length && health.every((h) => Number(h.default_rows) === 0 && h.next_month_ready === true), JSON.stringify(health));
ok("platform health is quiet when every catch-all is empty", classifyPartitions(health) === "");
await db.query(`insert into ops_action_events (org_id, action_id, event, status, created_at) values ($1, gen_random_uuid(), 'opened', 'pending', '2031-06-01T00:00:00Z')`, [ORG]);
health = await all(`select * from partition_health()`);
ok("a row for a month nobody created lands in the catch-all and is counted",
  Number(health.find((h) => h.parent === "ops_action_events").default_rows) === 1);
ok("…which platform health turns into a page naming the table", classifyPartitions(health) === "partitions:ops_action_events:default_rows");
ok("creating that month afterwards is refused while the catch-all holds its rows — moving them is a person's decision",
  (await sqlstate(`select ops_ensure_partitions('2031-06-01', 1)`)) === "23514");
await db.exec(`drop table ops_playbook_steps_${ym(monthAhead(1))}`);
ok("a missing next month is reported too", classifyPartitions(await all(`select * from partition_health()`)).startsWith("partitions:"));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
