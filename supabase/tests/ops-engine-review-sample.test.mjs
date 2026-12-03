// Silvicom 360 — the review sample is the evidence, and D-ORC34's lists hold above Watch (migration 0707; the
// coordinator's engine audit of 2026-12-03, defects 2 and 5; OPERATIONS-ORCHESTRATOR-PLAN D-ORC31, D-ORC34).
//
// What these pin:
//   · a verdict on a decision its day's sample did not draw is refused — the sample, not the reviewer, chooses;
//   · a harm may still be flagged on any send, and trips the breaker;
//   · the evidence counts only sampled decisions, and still counts every harm;
//   · the sample is append-only, recorded once per decision, and only for this org's and this playbook's decisions;
//   · above Watch, emptying a list or putting a winding-down truck on one is refused; lowering never is.
//
// Run: node supabase/tests/ops-engine-review-sample.test.mjs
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
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Other') returning id`)).id;
const user = async (email) => (await one(`insert into auth.users (email) values ($1) returning id`, [email])).id;
const OWNER = await user("owner@example.com");
const REVIEWER = await user("reviewer@example.com");
const truck = async (unit, winding = false) =>
  (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal, winding_down) values ($1,$2,150,$3) returning id`, [ORG, unit, winding])).id;
const V1 = await truck("765");
const V2 = await truck("766");
const V3 = await truck("767");
const WINDING = await truck("768", true);

const save = (patch, from = null, evidence = null) =>
  one(`select * from ops_save_settings($1,'idling',$2,$3::jsonb,$4,$5::jsonb,'note')`, [ORG, OWNER, JSON.stringify(patch), from, evidence === null ? null : JSON.stringify(evidence)]);
const saveState = (patch, from = null, evidence = null) =>
  sqlstate(`select * from ops_save_settings($1,'idling',$2,$3::jsonb,$4,$5::jsonb)`, [ORG, OWNER, JSON.stringify(patch), from, evidence === null ? null : JSON.stringify(evidence)]);
const lists = async () => one(`select mode, pilot_vehicle_ids p, holdout_vehicle_ids h from ops_playbook_settings where org_id=$1 and playbook_key='idling'`, [ORG]);

// ── defect 5: D-ORC34's lists hold above Watch ──────────────────────────────────────────────────────
await save({ pilotVehicleIds: [V1], holdoutVehicleIds: [V2] });
await save({ mode: "confirm" }, "watch", { reviewed: 100 });
ok("in confirm, emptying the holdout is refused and the lists are unchanged",
  (await saveState({ holdoutVehicleIds: [] })) === "22023" && (await lists()).h.length === 1);
ok("in confirm, emptying the pilot is refused", (await saveState({ pilotVehicleIds: [] })) === "22023");
ok("in confirm, a winding-down truck cannot join the pilot", (await saveState({ pilotVehicleIds: [V1, WINDING] })) === "22023");
ok("in confirm, a winding-down truck cannot join the holdout", (await saveState({ holdoutVehicleIds: [WINDING] })) === "22023");
ok("in confirm, swapping in another active truck is allowed", (await save({ pilotVehicleIds: [V1, V3] })).mode === "confirm" && (await lists()).p.length === 2);
ok("in confirm, a change that touches no list is not held to the lists", (await save({ limits: { perOrgPerDay: 10 } })).mode === "confirm");
await db.query(`update vehicles set winding_down = true where id = $1`, [V3]); // a pilot truck starts winding down
ok("a truck that winds down later does not block a limits change, but does block the next list edit",
  (await save({ limits: { perOrgPerDay: 9 } })).mode === "confirm" && (await saveState({ holdoutVehicleIds: [V2] })) === "22023");
ok("lowering to watch while editing the lists is never refused — the kill switch stays one",
  (await save({ mode: "watch", holdoutVehicleIds: [] }, "confirm")).mode === "watch");
ok("a playbook the route says is not about vehicles keeps no lists above watch",
  (await one(`select * from ops_save_settings($1,'connector_watch',$2,$3::jsonb,'watch',$4::jsonb)`, [ORG, OWNER, JSON.stringify({ mode: "confirm" }), JSON.stringify({ vehicleSubjects: false })])).mode === "confirm" &&
  (await one(`select * from ops_save_settings($1,'connector_watch',$2,$3::jsonb,null,$4::jsonb)`, [ORG, OWNER, JSON.stringify({ pilotVehicleIds: [] }), JSON.stringify({ vehicleSubjects: false })])).mode === "confirm");

// ── defect 2: the sample is the evidence ────────────────────────────────────────────────────────────
async function decision(subject, outcome = "would_act", day = "2026-11-10") {
  const s = await one(`select * from ops_start_run($1,'idling',1,'vehicle',$2)`, [ORG, subject]);
  const r = await one(`select id, created_at from ops_playbook_runs where id=$1`, [s.run_id]);
  await db.query(
    `insert into ops_playbook_steps (run_id, run_created_at, org_id, step_key, attempt, kind, outcome, playbook_version, detail, created_at)
     values ($1,$2,$3,'first',1,'act',$4,1,'{"playbook":"idling"}'::jsonb,$5)`,
    [r.id, r.created_at, ORG, outcome, `${day}T18:00:00Z`]);
  return r;
}
const item = (r, why = "sampled") => ({ runId: r.id, runCreatedAt: r.created_at, stepKey: "first", attempt: 1, version: 1, why });
const recordSample = (items, org = ORG, playbook = "idling") =>
  one(`select ops_record_review_sample($1,$2,'2026-11-10','seed',$3::jsonb) n`, [org, playbook, JSON.stringify(items)]);
const recordState = (items, org = ORG, playbook = "idling") =>
  sqlstate(`select ops_record_review_sample($1,$2,'2026-11-10','seed',$3::jsonb)`, [org, playbook, JSON.stringify(items)]);
const reviewState = (r, verdict, harm = null) =>
  sqlstate(`select * from ops_record_review($1,$2,'idling',$3,$4,'first',1,$5,$6)`, [ORG, REVIEWER, r.id, r.created_at, verdict, harm]);
const evidence = () => one(`select * from ops_promotion_evidence($1,'idling',1,1,null,'UTC')`, [ORG]);

const SAMPLED = await decision("s-1");
const PICKED = await decision("s-2");
ok("the day's draw is recorded once: a second call with the same draw adds nothing",
  (await recordSample([item(SAMPLED)])).n === 1 && (await recordSample([item(SAMPLED)])).n === 0);
ok("a verdict on a decision the sample drew is recorded", (await reviewState(SAMPLED, "real")) === null);
ok("a verdict on a decision the sample did NOT draw is refused: the reviewer does not choose", (await reviewState(PICKED, "real")) === "22023");
const ev = await evidence();
ok("the evidence counts the sampled decision and nothing a reviewer picked", ev.reviewed === 1 && ev.judged_real === 1, JSON.stringify(ev));

await db.query(`insert into ops_reviews (org_id, run_id, run_created_at, step_key, attempt, playbook_key, playbook_version, reviewer, verdict)
                values ($1,$2,$3,'first',1,'idling',1,$4,'real')`, [ORG, PICKED.id, PICKED.created_at, REVIEWER]);
ok("even a review row written around the function is not evidence unless its decision was sampled", (await evidence()).reviewed === 1);

// A harm on a send outside the sample: recorded, and the breaker trips.
await save({ pilotVehicleIds: [V1], holdoutVehicleIds: [V2] });
await save({ mode: "confirm" }, "watch", { reviewed: 100 });
const s3 = await one(`select * from ops_start_run($1,'idling',1,'vehicle','s-3')`, [ORG]);
const R3 = await one(`select id, created_at from ops_playbook_runs where id=$1`, [s3.run_id]);
const act = (await one(`select * from ops_open_action($1,$2,$3,'first',1,'messaging.message_driver','policy:idling','{}'::jsonb)`, [ORG, R3.id, R3.created_at])).action_id;
await one(`select * from ops_record_step($1,$2,$3,'first',1,'act','acted',1,null,null,'policy:idling',null,$4,null,'{"playbook":"idling"}'::jsonb)`, [ORG, R3.id, R3.created_at, act]);
await one(`select ops_action_transition($1,$2,'mark_sent')`, [ORG, act]);
await one(`select ops_action_transition($1,$2,'succeed')`, [ORG, act]);
const harm = await one(`select * from ops_record_review($1,$2,'idling',$3,$4,'first',1,'real','wrong_content')`, [ORG, REVIEWER, R3.id, R3.created_at]);
ok("a harm may be flagged on a send the sample did not draw, and it trips the breaker",
  harm.demoted === true && (await lists()).mode === "watch");
const ev2 = await evidence();
ok("that harm counts against the playbook, while its verdict is not counted as a reviewed decision",
  ev2.harmful_sends === 1 && ev2.reviewed === 1, JSON.stringify(ev2));

ok("another org's decision cannot be put in this org's sample", (await recordState([item(SAMPLED)], OTHER)) === "22023");
ok("another playbook's sample cannot take this playbook's decision", (await recordState([item(PICKED)], ORG, "tires")) === "22023");
ok("a sample row cannot be edited or deleted, even by the service role",
  (await sqlstate(`update ops_review_samples set why='disputed'`)) === "OP001" && (await sqlstate(`delete from ops_review_samples`)) === "OP001");

// ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────
ok("ops_review_samples has RLS on", (await one(`select relrowsecurity r from pg_class where relname='ops_review_samples'`)).r === true);
for (const fn of ["ops_record_review_sample", "ops_record_review", "ops_promotion_evidence", "ops_save_settings"]) {
  const g = await one(`select bool_or(has_function_privilege('anon', p.oid, 'execute')) a, bool_or(has_function_privilege('authenticated', p.oid, 'execute')) u,
                              bool_or(has_function_privilege('service_role', p.oid, 'execute')) s from pg_proc p where p.proname=$1`, [fn]);
  ok(`${fn} is the service role's alone`, g.a === false && g.u === false && g.s === true);
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
