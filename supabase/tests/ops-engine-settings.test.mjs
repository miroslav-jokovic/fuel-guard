// Silvicom 360 — the orchestrator's settings writes and a person's confirmation (migration 0701, ORC-K4b,
// docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC11, D-ORC13, Q-ORC6/Q-ORC7).
//
// What these pin: a mode never changes without its ops_promotions row, and only from the mode the caller saw;
// a pilot or holdout vehicle must be the org's own; the org cap row takes a mode only and starts from "no cap"
// (act); a confirmation moves the action and its run together through the run state machine; a second-approver
// action needs two different people; a reject fails the action and cancels the run; a person's decision is an
// append-only action event naming the playbook; and both functions are the service role's alone.
//
// Run: node supabase/tests/ops-engine-settings.test.mjs   (needs `pnpm --filter @silvicom/shared build:rn`)
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const { OPS_ACTION_EVENT_TYPES, OPS_ACTION_DECISIONS, OPS_ACTION_HARM_EVENTS } = await import("../../packages/shared/dist/index.js");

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
const SECOND = (await one(`insert into auth.users (email) values ('second@example.com') returning id`)).id;
const truck = async (org, unit) => (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,$2,150) returning id`, [org, unit])).id;
const V1 = await truck(ORG, "765");
const V2 = await truck(ORG, "766");
const FOREIGN = await truck(OTHER, "900");

// ── the event CHECK equals the shared vocabulary ────────────────────────────────────────────────────
const def = (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conname='ops_action_events_event_check' and conrelid='public.ops_action_events'::regclass`)).d;
const sqlEvents = [...def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
const tsEvents = ["opened", ...OPS_ACTION_EVENT_TYPES, ...OPS_ACTION_DECISIONS, ...OPS_ACTION_HARM_EVENTS].sort();
ok("ops_action_events' CHECK is exactly opened + OPS_ACTION_EVENT_TYPES + OPS_ACTION_DECISIONS + OPS_ACTION_HARM_EVENTS (0703)", JSON.stringify(sqlEvents) === JSON.stringify(tsEvents), `${sqlEvents} vs ${tsEvents}`);

// ── settings ───────────────────────────────────────────────────────────────────────────────────────
const save = (playbook, patch, from = null, evidence = null, org = ORG) =>
  one(`select * from ops_save_settings($1,$2,$3,$4::jsonb,$5,$6::jsonb,'note')`, [org, playbook, OWNER, JSON.stringify(patch), from, evidence === null ? null : JSON.stringify(evidence)]);
const saveState = (playbook, patch, from = null) =>
  sqlstate(`select * from ops_save_settings($1,$2,$3,$4::jsonb,$5)`, [ORG, playbook, OWNER, JSON.stringify(patch), from]);
const promotions = async (playbook) => all(`select from_mode, to_mode, evidence, decided_by from ops_promotions where org_id=$1 and playbook_key=$2 order by created_at`, [ORG, playbook]);

// `vehicleSubjects: false`: this pins 0701's write, not 0703's list preconditions (ops-engine-reviews.test.mjs).
const p1 = await save("idling", { mode: "confirm" }, "watch", { reviewed: 120, real: 118, vehicleSubjects: false });
const pr1 = await promotions("idling");
ok("a first save on a playbook with no row starts from watch and writes the promotion row in the same call",
  p1.mode === "confirm" && p1.promotion_id && pr1.length === 1 && pr1[0].from_mode === "watch" && pr1[0].to_mode === "confirm" && pr1[0].evidence.reviewed === 120 && pr1[0].decided_by === OWNER);
ok("a mode change from a mode that is no longer the saved one is refused (OP002), and writes nothing",
  (await saveState("idling", { mode: "act" }, "watch")) === "OP002" && (await promotions("idling")).length === 1);
ok("a mode change to the mode it already has is refused", (await saveState("idling", { mode: "confirm" }, "confirm")) === "22023");

const p2 = await save("idling", { pilotVehicleIds: [V1], holdoutVehicleIds: [V2], limits: { perOrgPerDay: 9 }, escalationMinutes: [15, 45] });
const r2 = await one(`select * from ops_playbook_settings where org_id=$1 and playbook_key='idling'`, [ORG]);
ok("a patch without a mode writes no promotion row and leaves the mode alone",
  p2.promotion_id === null && r2.mode === "confirm" && (await promotions("idling")).length === 1);
ok("pilot, holdout, limits and minutes are written as given",
  r2.pilot_vehicle_ids[0] === V1 && r2.holdout_vehicle_ids[0] === V2 && r2.limits.perOrgPerDay === 9 && r2.escalation_minutes.join() === "15,45" && r2.updated_by === OWNER);
await save("idling", { limits: null, escalationMinutes: null });
const r3 = await one(`select * from ops_playbook_settings where org_id=$1 and playbook_key='idling'`, [ORG]);
ok("null clears limits and minutes back to the declaration; keys left out stay", r3.limits === null && r3.escalation_minutes === null && r3.pilot_vehicle_ids[0] === V1);
ok("another carrier's vehicle in the pilot is refused (23503) and nothing changes",
  (await saveState("idling", { pilotVehicleIds: [FOREIGN] })) === "23503" &&
  (await one(`select pilot_vehicle_ids p from ops_playbook_settings where org_id=$1 and playbook_key='idling'`, [ORG])).p[0] === V1);
ok("a vehicle in both the pilot and the holdout is refused (0703 says it before 0691's CHECK would)", (await saveState("idling", { holdoutVehicleIds: [V1] })) === "23514");
ok("an unknown setting is refused", (await saveState("idling", { modee: "off" })) === "22023");
ok("an empty patch is refused", (await saveState("idling", {})) === "22023");

const cap = await save("*", { mode: "off" }, "act");
const capPromo = await promotions("*");
ok("the org's first cap is recorded as a change from act (no cap)", cap.mode === "off" && capPromo.length === 1 && capPromo[0].from_mode === "act");
ok("the cap row takes a mode only", (await saveState("*", { limits: { perOrgPerDay: 1 } })) === "22023");
ok("a failed first cap leaves no cap row behind",
  (await sqlstate(`select * from ops_save_settings($1,'*',$2,'{"mode":"watch"}'::jsonb,'confirm')`, [OTHER, OWNER])) === "OP002" &&
  (await one(`select count(*)::int n from ops_playbook_settings where org_id=$1`, [OTHER])).n === 0);

// ── confirmation ───────────────────────────────────────────────────────────────────────────────────
// A run in `awaiting_confirm` with a pending action, as the runner leaves it (ORC-K3).
await db.query(`update ops_playbook_runs set due_at = now() - interval '1 hour' where state in ('scheduled','waiting')`);
async function prepared(subject, org = ORG) {
  const s = await one(`select * from ops_start_run($1,'idling',1,'vehicle',$2)`, [org, subject]);
  const claimed = (await all(`select * from ops_claim_runs('runner-a', 50)`)).find((r) => r.id === s.run_id);
  const a = await one(`select * from ops_open_action($1,$2,$3,'first',1,'messaging.message_driver','policy:idling','{}'::jsonb)`, [org, claimed.id, claimed.created_at]);
  await one(`select * from ops_settle_run($1,$2,'runner-a',$3,'request_confirm')`, [claimed.id, claimed.created_at, claimed.version]);
  return { run: claimed, action: a.action_id };
}
const decide = (org, action, user, decision, needed = 1) => one(`select * from ops_confirm_action($1,$2,$3,$4,$5,'ok')`, [org, action, user, decision, needed]);
const decideState = (org, action, user, decision, needed = 1) => sqlstate(`select * from ops_confirm_action($1,$2,$3,$4,$5)`, [org, action, user, decision, needed]);
const stateOf = async (run) => (await one(`select state, reason from ops_playbook_runs where id=$1`, [run.id]));
const actionOf = async (id) => one(`select status, approved_by, error from ops_actions where id=$1`, [id]);
const eventsOf = async (id) => all(`select event, status, detail from ops_action_events where action_id=$1 and event in ('approved','rejected') order by created_at`, [id]);

const A = await prepared("truck-1");
ok("an action in another org is not found (P0002)", (await decideState(OTHER, A.action, OWNER, "confirm")) === "P0002");
const c1 = await decide(ORG, A.action, OWNER, "confirm");
const ev1 = await eventsOf(A.action);
ok("a confirmation sets approved_by and moves the run awaiting_confirm → scheduled, in one call",
  c1.action_status === "pending" && c1.run_state === "scheduled" && c1.approvals === 1 &&
  (await actionOf(A.action)).approved_by === OWNER && (await stateOf(A.run)).state === "scheduled");
ok("the decision is an action event naming who, the playbook, and that it decided",
  ev1.length === 1 && ev1[0].event === "approved" && ev1[0].detail.by === OWNER && ev1[0].detail.playbook === "idling" && ev1[0].detail.decided === true);
ok("an action already decided is refused (OP002)", (await decideState(ORG, A.action, SECOND, "confirm")) === "OP002");

const B = await prepared("truck-2");
const b1 = await decide(ORG, B.action, OWNER, "confirm", 2);
ok("a second-approver action's first approval is recorded and the run keeps waiting",
  b1.approvals === 1 && b1.run_state === "awaiting_confirm" && (await actionOf(B.action)).approved_by === null && (await eventsOf(B.action))[0].detail.decided === false);
ok("the same person cannot be both approvers", (await decideState(ORG, B.action, OWNER, "confirm", 2)) === "OP002");
const b2 = await decide(ORG, B.action, SECOND, "confirm", 2);
ok("a second, different person completes it", b2.approvals === 2 && b2.run_state === "scheduled" && (await actionOf(B.action)).approved_by === SECOND);

const C = await prepared("truck-3");
const c3 = await decide(ORG, C.action, OWNER, "reject");
const cAct = await actionOf(C.action);
ok("a reject fails the action and cancels the run with reason rejected",
  c3.action_status === "failed" && c3.run_state === "cancelled" && cAct.status === "failed" && cAct.approved_by === null &&
  (await stateOf(C.run)).state === "cancelled" && (await stateOf(C.run)).reason === "rejected" && (await eventsOf(C.action))[0].event === "rejected");

// A run no longer awaiting (a person closed the case, the kill switch) cannot be confirmed into motion again.
const D = await prepared("truck-4");
await one(`select * from ops_settle_run($1,$2,null,$3,'cancel',null,null,'kill_switch')`, [D.run.id, D.run.created_at, (await one(`select version from ops_playbook_runs where id=$1`, [D.run.id])).version]);
ok("a run that is no longer awaiting a confirmation is refused (OP002)", (await decideState(ORG, D.action, OWNER, "confirm")) === "OP002");
ok("a decision event cannot be edited, even by the service role", (await sqlstate(`update ops_action_events set detail='{}' where event='approved'`)) === "OP001");
ok("only confirm and reject are decisions; one or two approvers", (await decideState(ORG, D.action, OWNER, "maybe")) === "22023" && (await decideState(ORG, D.action, OWNER, "confirm", 3)) === "22023");

for (const fn of ["ops_save_settings", "ops_confirm_action"]) {
  const g = await one(`select bool_or(has_function_privilege('anon', p.oid, 'execute')) a, bool_or(has_function_privilege('authenticated', p.oid, 'execute')) u,
                              bool_or(has_function_privilege('service_role', p.oid, 'execute')) s from pg_proc p where p.proname=$1`, [fn]);
  ok(`${fn} is the service role's alone`, g.a === false && g.u === false && g.s === true);
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
