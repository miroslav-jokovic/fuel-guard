// Silvicom 360 — the orchestrator's engine tables (migration 0691, ORC-K2,
// docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC4, D-ORC11, D-ORC14).
//
// What these pin: a run is held by one runner at a time and moved only through the state machine the
// shared contract declares (OPS_RUN_TRANSITIONS — compared pair by pair, so SQL and TypeScript cannot
// disagree); a replayed step or action key returns the first row and opens nothing; an unverified send
// is never moved back to sent; the evidence tables refuse UPDATE and DELETE even for the service role;
// a vehicle is never in the pilot and the holdout at once; every table has RLS.
//
// ⚠ PGlite has ONE connection, so "two runners at the same instant" cannot be staged here: what is
// pinned is the lease — a second claimer gets nothing while the first holds it, takes the run once the
// lease lapses, and the first runner's late settle is then refused. FOR UPDATE SKIP LOCKED is what makes
// the same hold for two live connections; it is asserted present in the function body.
//
// Run: node supabase/tests/ops-engine.test.mjs   (needs `pnpm --filter @silvicom/shared build:rn`)
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const { OPS_RUN_STATES, OPS_RUN_EVENT_TYPES, OPS_RUN_TRANSITIONS, OPS_ACTION_STATUSES, OPS_ACTION_EVENT_TYPES, OPS_ACTION_TRANSITIONS, opsIdempotencyKey } =
  await import("../../packages/shared/dist/index.js");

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

// ── the state machines agree with the shared contract, pair by pair ─────────────────────────────────
let runPairs = 0, runAgree = 0;
for (const s of OPS_RUN_STATES) for (const e of OPS_RUN_EVENT_TYPES) {
  runPairs++;
  const sql = (await one(`select ops_run_next_state($1,$2) n`, [s, e])).n;
  if (sql === (OPS_RUN_TRANSITIONS[s][e] ?? null)) runAgree++;
}
ok(`SQL run transitions equal OPS_RUN_TRANSITIONS on all ${runPairs} state × event pairs`, runPairs === 80 && runAgree === runPairs, `${runAgree}/${runPairs}`);
let actPairs = 0, actAgree = 0;
for (const s of OPS_ACTION_STATUSES) for (const e of OPS_ACTION_EVENT_TYPES) {
  actPairs++;
  const sql = (await one(`select ops_action_next_status($1,$2) n`, [s, e])).n;
  if (sql === (OPS_ACTION_TRANSITIONS[s][e] ?? null)) actAgree++;
}
ok(`SQL action transitions equal OPS_ACTION_TRANSITIONS on all ${actPairs} pairs`, actPairs === 56 && actAgree === actPairs, `${actAgree}/${actPairs}`);

// ── runs: one open per subject, one holder at a time ────────────────────────────────────────────────
const start = (subject) => one(`select * from ops_start_run($1,'idling',1,'vehicle',$2)`, [ORG, subject]);
const s1 = await start("truck-765");
const s2 = await start("truck-765");
ok("a second detector on the same truck joins the open run instead of opening another", s1.created === true && s2.created === false && s1.run_id === s2.run_id);
ok("the same subject in another org is its own run",
  (await one(`select * from ops_start_run($1,'idling',1,'vehicle','truck-765')`, [OTHER])).created === true);

const fn = (await one(`select prosrc from pg_proc where proname='ops_claim_runs'`)).prosrc.toLowerCase();
ok("the claim locks with FOR UPDATE SKIP LOCKED", /for update skip locked/.test(fn));

await db.query(`update ops_playbook_runs set due_at = now() + interval '1 hour' where org_id = $1`, [OTHER]);
const c1 = await all(`select * from ops_claim_runs('runner-a')`);
const c2 = await all(`select * from ops_claim_runs('runner-b')`);
ok("runner A claims the due run; runner B, a moment later, gets nothing", c1.length === 1 && c1[0].id === s1.run_id && c2.length === 0);
ok("a run not yet due is not claimed", !c1.some((r) => r.org_id === OTHER));
const R = c1[0];
ok("the claim sets state, holder, lease and bumps the version", R.state === "running" && R.locked_by === "runner-a" && R.lease_expires_at !== null && R.version === 1);

await db.query(`update ops_playbook_runs set lease_expires_at = now() - interval '1 second' where id = $1`, [R.id]);
const c3 = await all(`select * from ops_claim_runs('runner-b')`);
ok("once A's lease lapses, B takes the run", c3.length === 1 && c3[0].locked_by === "runner-b" && c3[0].version === 2);
ok("A's late settle is refused — it no longer holds the run",
  (await sqlstate(`select ops_settle_run($1,$2,'runner-a',$3,'wait',now())`, [R.id, R.created_at, 1])) === "OP002");
const B = c3[0];
ok("a settle on a stale version is refused", (await sqlstate(`select ops_settle_run($1,$2,'runner-b',1,'wait',now())`, [B.id, B.created_at])) === "OP002");
ok("an illegal transition is refused", (await sqlstate(`select ops_settle_run($1,$2,'runner-b',$3,'confirmed')`, [B.id, B.created_at, B.version])) === "OP002");
ok("a hold with no reason is refused", (await sqlstate(`select ops_settle_run($1,$2,'runner-b',$3,'hold')`, [B.id, B.created_at, B.version])) === "22023");
ok("a wait with no due time is refused", (await sqlstate(`select ops_settle_run($1,$2,'runner-b',$3,'wait')`, [B.id, B.created_at, B.version])) === "22023");

const waited = await one(`select * from ops_settle_run($1,$2,'runner-b',$3,'wait',now() + interval '15 minutes')`, [B.id, B.created_at, B.version]);
ok("a wait releases the lease and sets the timer as a row", waited.state === "waiting" && waited.locked_by === null && waited.lease_expires_at === null);
ok("a waiting run is not claimed before its time", (await all(`select * from ops_claim_runs('runner-c')`)).length === 0);
await db.query(`update ops_playbook_runs set due_at = now() - interval '1 second' where id = $1`, [B.id]);
const again = (await all(`select * from ops_claim_runs('runner-c')`))[0];
ok("…and is claimed again when it is", again?.id === B.id && again.state === "running");
const done = await one(`select * from ops_settle_run($1,$2,'runner-c',$3,'resolve',null,'fixed')`, [again.id, again.created_at, again.version]);
ok("resolving ends the run with its outcome", done.state === "resolved" && done.outcome === "fixed" && done.ended_at !== null);
ok("a resolved run never moves again", (await sqlstate(`select ops_settle_run($1,$2,null,$3,'cancel',null,null,'late')`, [done.id, done.created_at, done.version])) === "OP002");
ok("a resolved run frees its subject for a new run", (await start("truck-765")).created === true);

// ── steps and actions: written before the effect; a replay repeats nothing ──────────────────────────
const step = () => one(`select * from ops_record_step($1,$2,$3,'notify',1,'act','acted',1,null,'act','policy:idling')`, [ORG, R.id, R.created_at]);
const st1 = await step();
const st2 = await step();
ok("a replayed step returns the first row and inserts nothing",
  st1.replayed === false && st2.replayed === true && st1.step_id === st2.step_id &&
  (await one(`select count(*)::int n from ops_playbook_steps where run_id=$1`, [R.id])).n === 1);
ok("a step for a run in another org is refused",
  (await sqlstate(`select ops_record_step($1,$2,$3,'notify',2,'act','acted',1)`, [OTHER, R.id, R.created_at])) === "P0002");
ok("a held step needs its reason", (await sqlstate(`select ops_record_step($1,$2,$3,'verify',1,'verify','held',1)`, [ORG, R.id, R.created_at])) === "23514");
ok("a principal that is neither policy:<key> nor user:<uuid> is refused",
  (await sqlstate(`select ops_record_step($1,$2,$3,'verify',1,'verify','done',1,null,'watch','admin')`, [ORG, R.id, R.created_at])) === "23514");

const open = () => one(`select * from ops_open_action($1,$2,$3,'notify',1,'samsara.message_driver','policy:idling','{"driverId":"d1"}'::jsonb)`, [ORG, R.id, R.created_at]);
const a1 = await open();
const a2 = await open();
ok("a replayed action key returns the first row and opens nothing",
  a1.replayed === false && a2.replayed === true && a1.action_id === a2.action_id &&
  (await one(`select count(*)::int n from ops_actions where run_id=$1`, [R.id])).n === 1);
const key = (await one(`select idempotency_key k from ops_actions where id=$1`, [a1.action_id])).k;
ok("the stored key is exactly the shared contract's opsIdempotencyKey", key === opsIdempotencyKey(R.id, "notify", 1), key);
ok("opening the row writes its first event", (await one(`select count(*)::int n from ops_action_events where action_id=$1 and event='opened'`, [a1.action_id])).n === 1);
ok("a key that does not match its run, step and attempt is refused",
  (await sqlstate(`insert into ops_actions (org_id,run_id,run_created_at,step_key,attempt,capability_key,idempotency_key,principal,request)
    values ($1,$2,$3,'notify',2,'samsara.message_driver',$4,'policy:idling','{}')`, [ORG, R.id, R.created_at, opsIdempotencyKey(R.id, "notify", 1)])) === "23514");

const move = (ev) => sqlstate(`select ops_action_transition($1,$2,$3)`, [ORG, a1.action_id, ev]);
ok("pending → sent", (await move("mark_sent")) === null);
// Two runners racing one key (audit 2026-12-04, should-fix): the outbox row is claimed by `mark_sent` BEFORE the call,
// so the second runner's claim must be refused, never a second "sent". This is the database half of "one send per key";
// the regex on FOR UPDATE SKIP LOCKED above covers the claim, this covers the action itself.
ok("a second mark_sent on an action already sent is refused: a racing runner cannot send it again", (await move("mark_sent")) === "OP002");
ok("…and the refused claim leaves it sent, with one mark_sent event", (await one(`select status from ops_actions where id = $1`, [a1.action_id])).status === "sent"
  && Number((await one(`select count(*) as n from ops_action_events where action_id = $1 and event = 'mark_sent'`, [a1.action_id])).n) === 1);
ok("sent → unverified", (await move("mark_unverified")) === null);
ok("an unverified send is never moved back to sent (D-ORC15)", (await move("mark_sent")) === "OP002");
ok("…and is settled by the reconcile", (await move("reconciled")) === null &&
  (await one(`select status, settled_at from ops_actions where id=$1`, [a1.action_id])).settled_at !== null);
ok("every move appended an event", (await one(`select count(*)::int n from ops_action_events where action_id=$1`, [a1.action_id])).n === 4);
ok("another org cannot move this action", (await sqlstate(`select ops_action_transition($1,$2,'fail')`, [OTHER, a1.action_id])) === "P0002");

// ── evidence is append-only, for the service role too ───────────────────────────────────────────────
await db.query(`insert into ops_promotions (org_id, playbook_key, from_mode, to_mode, evidence, decided_by) values ($1,'idling','watch','confirm','{"reviewed":100}',$2)`, [ORG, OWNER]);
await db.exec(`grant all on all tables in schema public to service_role;`);
await db.exec(`set role service_role;`);
for (const t of ["ops_playbook_steps", "ops_action_events", "ops_promotions"]) {
  ok(`${t} refuses UPDATE as the service role`, (await sqlstate(`update ${t} set created_at = created_at`)) === "OP001");
  ok(`${t} refuses DELETE as the service role`, (await sqlstate(`delete from ${t}`)) === "OP001");
}
await db.exec(`reset role;`);
ok("a promotion must change the mode", (await sqlstate(`insert into ops_promotions (org_id, playbook_key, from_mode, to_mode, evidence, decided_by) values ($1,'idling','watch','watch','{}',$2)`, [ORG, OWNER])) === "23514");

// ── settings ────────────────────────────────────────────────────────────────────────────────────────
const V1 = "6f1c2b9e-0d3a-4c55-9a77-2e1f0b8c4d21";
ok("settings default to watch", (await sqlstate(`insert into ops_playbook_settings (org_id, playbook_key) values ($1,'idling')`, [ORG])) === null &&
  (await one(`select mode from ops_playbook_settings where org_id=$1`, [ORG])).mode === "watch");
ok("a mode outside off | watch | confirm | act is refused", (await sqlstate(`update ops_playbook_settings set mode='on' where org_id=$1`, [ORG])) === "23514");
ok("a vehicle in both the pilot and the holdout is refused",
  (await sqlstate(`update ops_playbook_settings set pilot_vehicle_ids=array[$2::uuid], holdout_vehicle_ids=array[$2::uuid] where org_id=$1`, [ORG, V1])) === "23514");
ok("the org cap row (*) carries no pilot list",
  (await sqlstate(`insert into ops_playbook_settings (org_id, playbook_key, mode, pilot_vehicle_ids) values ($1,'*','off',array[$2::uuid])`, [ORG, V1])) === "23514");

for (const t of ["ops_playbook_settings", "ops_playbook_runs", "ops_playbook_steps", "ops_actions", "ops_action_events", "ops_promotions"]) {
  ok(`${t} has RLS on and no client policy`, (await one(`select relrowsecurity r from pg_class where relname=$1`, [t])).r === true &&
    (await one(`select count(*)::int n from pg_policies where tablename=$1`, [t])).n === 0);
}
const anonGrants = await all(`select p.proname from pg_proc p where p.proname like 'ops\\_%' and has_function_privilege('anon', p.oid, 'execute')`);
ok("no ops function is executable by anon", anonGrants.length === 0, JSON.stringify(anonGrants));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
