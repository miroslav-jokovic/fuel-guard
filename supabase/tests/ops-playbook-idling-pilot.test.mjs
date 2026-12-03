// Silvicom 360 — the idling pilot's input query (OPERATIONS-ORCHESTRATOR-PLAN Q-ORC5, step ORC-P2).
//
// The query the coordinator runs on production lives in ONE place, the log entry
// (docs/plans/architecture/orchestrator-log/2026-12-03-ORC-P2.md, after the `pilot-input-query` marker). This
// matrix reads it from there, runs it against every migration, and feeds its rows to `selectPilot` — so the query
// in the log is the one that is proven, never a copy that drifts from it.
//
// What these pin: only the org's active, Samsara-reporting trucks that are not winding down; idle hours per day
// from the idle engine's stops of the last 28 days; a truck's lane is its most frequent first-stop → last-stop state
// pair over 60 days, ignoring canceled loads and stops McLeod removed; the query only reads.
//
// Run: node supabase/tests/ops-playbook-idling-pilot.test.mjs   (needs `pnpm --filter @silvicom/shared build:rn`)
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const { selectPilot } = await import("../../packages/shared/dist/index.js");

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const MIGRATIONS = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();

const LOG = readFileSync(join(SUPA, "..", "docs/plans/architecture/orchestrator-log/2026-12-03-ORC-P2.md"), "utf8");
const block = /<!-- pilot-input-query -->\s*```sql\n([\s\S]*?)```/.exec(LOG);
if (!block) throw new Error("the pilot query block is missing from the ORC-P2 log entry");
const QUERY = block[1].replaceAll(":org", "$1");

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;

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
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Other') returning id`)).id;

const truck = async (org, unit, year, over = {}) =>
  (await one(
    `insert into vehicles (org_id, unit_number, tank_capacity_gal, year, samsara_vehicle_id, status, winding_down)
     values ($1,$2,150,$3,$4,$5,$6) returning id`,
    [org, unit, year, over.samsara === null ? null : `s-${unit}`, over.status ?? "active", over.windingDown ?? false],
  )).id;
const A = await truck(ORG, "701", 2027);
const B = await truck(ORG, "702", 2027);
const C = await truck(ORG, "703", 2022);
await truck(ORG, "704", 2024, { status: "retired" });
await truck(ORG, "705", 2024, { windingDown: true });
await truck(ORG, "706", 2024, { samsara: null });
const F = await truck(OTHER, "901", 2027);

/** One idle-engine stop of `hours` running, `daysAgo` days back. */
const idle = (org, vehicle, hours, daysAgo) =>
  db.query(
    `insert into idle_engine_stops (org_id, vehicle_id, started_at, start_observed, duration_sec, running_sec, off_sec, no_data_sec, engine_starts, longest_run_sec, classifier_version)
     values ($1,$2, now() - make_interval(days => $3), true, $4, $4, 0, 0, 0, $4, 'matrix')`,
    [org, vehicle, daysAgo, Math.round(hours * 3600)],
  );
await idle(ORG, A, 20, 3);
await idle(ORG, A, 8, 10);
await idle(ORG, A, 50, 40); // outside the 28 days
await idle(ORG, B, 14, 5);
await idle(OTHER, F, 99, 1);

/** A load from `from` to `to` (states), on `vehicle`, `daysAgo` days back. */
const load = async (org, vehicle, from, to, { daysAgo = 5, status = "delivered", removedMiddle = null } = {}) => {
  const id = (await one(
    `insert into loads (org_id, ref, source, vehicle_id, status, created_at) values ($1, 'L-' || gen_random_uuid(), 'tms', $2, $3, now() - make_interval(days => $4)) returning id`,
    [org, vehicle, status, daysAgo],
  )).id;
  await db.query(`insert into load_stops (org_id, load_id, seq, kind, name, state) values ($1,$2,1,'pickup','Shipper',$3)`, [org, id, from]);
  if (removedMiddle) {
    await db.query(`insert into load_stops (org_id, load_id, seq, kind, name, state, mcleod_removed_at) values ($1,$2,9,'dropoff','Gone',$3, now())`, [org, id, removedMiddle]);
  }
  await db.query(`insert into load_stops (org_id, load_id, seq, kind, name, state) values ($1,$2,2,'dropoff','Receiver',$3)`, [org, id, to]);
};
await load(ORG, A, "IL", "TX");
await load(ORG, A, "IL", "TX", { removedMiddle: "CA" }); // McLeod removed a stop after the last: still IL>TX
await load(ORG, A, "IL", "GA");
await load(ORG, A, "IL", "OH", { daysAgo: 90 });
await load(ORG, A, "IL", "OH", { daysAgo: 90 });
await load(ORG, A, "IL", "OH", { daysAgo: 90 }); // older than 60 days
await load(ORG, B, "IL", "GA");
await load(ORG, B, "IL", "CA", { status: "canceled" });
await load(ORG, B, "IL", "CA", { status: "canceled" });
await load(OTHER, F, "IL", "TX");

const before = (await one(`select count(*)::int n from loads`)).n;
const rows = await all(QUERY, [ORG]);
const byUnit = Object.fromEntries(rows.map((r) => [r.unit, r]));

ok("only the org's active, Samsara-reporting trucks that are not winding down", JSON.stringify(rows.map((r) => r.unit)) === JSON.stringify(["701", "702", "703"]), JSON.stringify(rows.map((r) => r.unit)));
ok("idle hours per day: 28 hours of running in the last 28 days is 1.0; older stops do not count", Number(byUnit["701"].idle_hours_per_day) === 1, String(byUnit["701"].idle_hours_per_day));
ok("idle hours per day: 14 hours is 0.5", Number(byUnit["702"].idle_hours_per_day) === 0.5, String(byUnit["702"].idle_hours_per_day));
ok("a truck with no idle-engine stops has no idle figure (null, never 0)", byUnit["703"].idle_hours_per_day === null);
ok("the lane is the most frequent first → last stop state pair in 60 days, ignoring a removed stop", byUnit["701"].lane === "IL>TX" && Number(byUnit["701"].lane_loads) === 2, JSON.stringify(byUnit["701"]));
ok("canceled loads are not a lane", byUnit["702"].lane === "IL>GA", String(byUnit["702"].lane));
ok("a truck with no loads has no lane", byUnit["703"].lane === null);
ok("the model year is the vehicle's own", byUnit["701"].model_year === 2027 && byUnit["703"].model_year === 2022);
ok("the query only reads", (await one(`select count(*)::int n from loads`)).n === before);
ok("the query names its org on every table it reads", (QUERY.match(/org_id = \$1/g) ?? []).length === 3 && /st\.org_id = l\.org_id/.test(QUERY));

const selection = selectPilot(
  rows.map((r) => ({ vehicleId: r.vehicle_id, unit: r.unit, modelYear: r.model_year, lane: r.lane, idleHoursPerDay: r.idle_hours_per_day === null ? null : Number(r.idle_hours_per_day) })),
  { seed: "matrix" },
);
ok("its rows are selectPilot's input: the two MY2027 trucks pair (year only, their lanes differ); the truck with no lane is left out, with the reason",
  selection.pairs.length === 1 && selection.pairs[0].matchedOn === "year_only" && selection.excluded.length === 1 && selection.excluded[0].reason === "no_lane",
  JSON.stringify({ pairs: selection.pairs.map((p) => p.matchedOn), excluded: selection.excluded }));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
