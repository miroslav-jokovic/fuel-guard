// Silvicom 360 — the AI worker's step kinds and the settings writer without the promotion ladder (migration 0714,
// ORC-W1a; docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC50, D-ORC63, D-ORC64).
//
// What these pin (§8 ORC-W1a's "Proven by"):
//   · the four new kinds insert — through ops_record_step, as the runner writes — and the eight old ones still do;
//     a kind outside the twelve is still refused, and every month's partition carries the widened CHECK;
//   · `act` saves without a pilot, a holdout or counsel's attestation, and still writes the switch's audit row;
//   · a mode change from a stale `from` is still refused (OP002) and writes nothing;
//   · coverage (`pilotAll`) is written in any mode and survives the switch going off and on;
//   · what stays: the cap row takes a mode only, a listed vehicle is the org's own and on one list, unknown keys
//     are refused, `confirm` is still accepted, and the function is the service role's alone.
//
// The CHECK will equal shared's OPS_STEP_KINDS once the W1 contract adds the four kinds there (D-ORC63 keeps this
// step migration-only); until then the list below is the CHECK's, read back from the database.
//
// Run: node supabase/tests/ops-worker-step-kinds.test.mjs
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
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Other') returning id`)).id;
const OWNER = (await one(`insert into auth.users (email) values ('owner@example.com') returning id`)).id;
const truck = async (org, unit) => (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,$2,150) returning id`, [org, unit])).id;
const V1 = await truck(ORG, "765");
const FOREIGN = await truck(OTHER, "900");

// ── 1. step kinds ──────────────────────────────────────────────────────────────────────────────────────
const OLD = ["detect", "verify", "act", "wait", "recheck", "escalate", "resolve", "case"];
const NEW = ["turn", "tool", "decide", "fallback"];
const kindsOf = async (rel) =>
  [...(await one(`select pg_get_constraintdef(oid) d from pg_constraint where conname='ops_playbook_steps_kind_check' and conrelid=$1::regclass`, [rel])).d.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
ok("the kind CHECK is exactly the eight old kinds and turn · tool · decide · fallback",
  JSON.stringify(await kindsOf("public.ops_playbook_steps")) === JSON.stringify([...OLD, ...NEW].sort()), JSON.stringify(await kindsOf("public.ops_playbook_steps")));

// Every month's child and the default carry it under the same name (a partitioned parent's constraint recurses).
// pg_inherits lists partition INDEXES too, so only tables (relkind 'r').
const children = await all(`select c.oid::regclass::text rel from pg_inherits i join pg_class c on c.oid = i.inhrelid
                             where i.inhparent = 'public.ops_playbook_steps'::regclass and c.relkind = 'r'`);
const childKinds = await Promise.all(children.map((c) => kindsOf(c.rel)));
ok("every partition of ops_playbook_steps carries the widened CHECK",
  children.length > 0 && childKinds.every((k) => NEW.every((n) => k.includes(n))), `${children.length} children`);

const run = async (subject) => {
  const s = await one(`select * from ops_start_run($1,'idling',1,'vehicle',$2)`, [ORG, subject]);
  return one(`select id, created_at from ops_playbook_runs where id=$1`, [s.run_id]);
};
const step = (r, key, kind, outcome, hold = null) =>
  sqlstate(`select * from ops_record_step($1,$2,$3,$4,1,$5,$6,1,$7,null,'policy:idling',null,null,null,'{"playbook":"idling"}'::jsonb)`,
    [ORG, r.id, r.created_at, key, kind, outcome, hold]);
const R = await run("truck-765");
const newResults = [];
for (const k of NEW) newResults.push(await step(R, `w_${k}`, k, k === "tool" ? "held" : "done", k === "tool" ? "outside_quiet_hours" : null));
ok("turn, tool, decide and fallback steps are written through ops_record_step", newResults.every((x) => x === null), JSON.stringify(newResults));
ok("a harness refusal of a tool call is a held tool step with the check's name as its reason (no new outcome)",
  (await one(`select outcome, hold_reason from ops_playbook_steps where run_id=$1 and step_key='w_tool'`, [R.id])).hold_reason === "outside_quiet_hours");
const oldResults = [];
for (const k of OLD) oldResults.push(await step(R, `o_${k}`, k, "done"));
ok("the eight old kinds are still written", oldResults.every((x) => x === null), JSON.stringify(oldResults));
ok("a kind outside the twelve is still refused (23514)", (await step(R, "x_think", "think", "done")) === "23514");
ok("a held step still needs its reason, and only a held one has one",
  (await step(R, "x_held", "tool", "held")) === "23514" && (await step(R, "x_done", "turn", "done", "budget")) === "23514");

// ── 2. settings without the ladder ────────────────────────────────────────────────────────────────────
const save = (playbook, patch, from = null, evidence = null) =>
  one(`select * from ops_save_settings($1,$2,$3,$4::jsonb,$5,$6::jsonb,'note')`, [ORG, playbook, OWNER, JSON.stringify(patch), from, evidence === null ? null : JSON.stringify(evidence)]);
const saveState = (playbook, patch, from = null) =>
  sqlstate(`select * from ops_save_settings($1,$2,$3,$4::jsonb,$5)`, [ORG, playbook, OWNER, JSON.stringify(patch), from]);
const settings = (playbook) => one(`select * from ops_playbook_settings where org_id=$1 and playbook_key=$2`, [ORG, playbook]);
const promotions = async (playbook) => all(`select from_mode, to_mode, decided_by from ops_promotions where org_id=$1 and playbook_key=$2 order by created_at`, [ORG, playbook]);

// Idling is driver-facing and about vehicles: under 0707 this was refused three times over.
const on = await save("idling", { mode: "act" }, "watch");
const s1 = await settings("idling");
ok("act is saved with no pilot, no holdout and no attestation (D-ORC63), straight from watch (shadow → on, D-ORC50)",
  on.mode === "act" && s1.pilot_vehicle_ids.length === 0 && s1.holdout_vehicle_ids.length === 0);
const p1 = await promotions("idling");
ok("the switch's row is still written, naming who flipped it",
  on.promotion_id !== null && p1.length === 1 && p1[0].from_mode === "watch" && p1[0].to_mode === "act" && p1[0].decided_by === OWNER);
ok("an empty pilot with pilotAll false is saved as it is — it covers nobody (D-ORC64), which is the code's reading, not the database's",
  s1.pilot_all === false);
ok("a mode change from a stale from is refused (OP002) and writes nothing",
  (await saveState("idling", { mode: "off" }, "watch")) === "OP002" && (await settings("idling")).mode === "act" && (await promotions("idling")).length === 1);
ok("a change to the mode it already has is refused", (await saveState("idling", { mode: "act" }, "act")) === "22023");

ok("coverage is written while in shadow (watch): pilotAll is its own setting",
  (await save("tires", { pilotAll: true })).mode === "watch" && (await settings("tires")).pilot_all === true);
await save("tires", { mode: "act" }, "watch");
await save("tires", { mode: "off" }, "act");
ok("the switch going off is never refused and keeps the coverage; on again resumes it",
  (await settings("tires")).mode === "off" && (await settings("tires")).pilot_all === true &&
  (await save("tires", { mode: "act" }, "off")).mode === "act" && (await settings("tires")).pilot_all === true);
ok("pilotAll must still be a boolean", (await saveState("tires", { pilotAll: "yes" })) === "22023");

ok("confirm is still accepted (the mode CHECK keeps it, unused by workers, D-ORC63)", (await save("cards", { mode: "confirm" }, "watch")).mode === "confirm");
ok("the cap row still takes a mode only", (await saveState("*", { pilotAll: true })) === "22023" && (await saveState("*", { limits: {} })) === "22023");
ok("another carrier's vehicle on a list is still refused (23503)", (await saveState("idling", { pilotVehicleIds: [FOREIGN] })) === "23503");
await save("idling", { pilotVehicleIds: [V1] });
ok("a vehicle on both lists is still refused (23514)", (await saveState("idling", { holdoutVehicleIds: [V1] })) === "23514");
ok("an unknown setting and an empty patch are still refused",
  (await saveState("idling", { attestation: {} })) === "22023" && (await saveState("idling", {})) === "22023");

const grants = await all(`select grantee from information_schema.routine_privileges
                           where routine_name = 'ops_save_settings' and privilege_type = 'EXECUTE'`);
const who = new Set(grants.map((g) => g.grantee));
ok("ops_save_settings is the service role's alone", who.has("service_role") && !who.has("anon") && !who.has("authenticated") && !who.has("PUBLIC"), [...who].join());

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
