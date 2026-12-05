// Silvicom 360 — a driver's reply wakes the problem's run at once (migration 0719, ORC-W2;
// docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md §3, ORC-W2).
//
// What these pin:
//   · a `replied` event on a run's own message makes a waiting run due now and records its `wake_<event>` step;
//   · the same answer never wakes the run twice, across overlapping sweeps and across claims;
//   · an opt-out never wakes a run — not as an event the sweep is given, and a list naming it is refused;
//   · a message with no run, a running / awaiting-confirm / ended run, an answer older than the run, and an answer
//     outside the look-back wake nothing; another org's run is never woken by this org's message;
//   · a person's approval already wakes its run at once (0701), unchanged;
//   · the function is the service role's alone.
//
// Run: node supabase/tests/ops-wake-from-ledger.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { randomUUID } from "node:crypto";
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
const driver = async (org, name) => (await one(`insert into drivers (org_id, full_name, status) values ($1, $2, 'active') returning id`, [org, name])).id;
const D1 = await driver(ORG, "Driver One");
const DX = await driver(OTHER, "Someone else's driver");

/** A run in `waiting`, due in 20 minutes — as a worker's turn leaves one after it texted the driver. */
const waitingRun = async (org, subject) => {
  const s = await one(`select * from ops_start_run($1,'idling',2,'vehicle',$2)`, [org, subject]);
  await db.query(`update ops_playbook_runs set state='waiting', due_at=now() + interval '20 minutes' where id=$1`, [s.run_id]);
  return one(`select id, created_at, org_id from ops_playbook_runs where id=$1`, [s.run_id]);
};
const runRow = (r) => one(`select state, due_at, version, due_at <= now() as due from ops_playbook_runs where id=$1`, [r.id]);
let seq = 0;
/** One outbound text from the run (or none), and the driver's answer on it as `kind`. */
const message = async (org, drv, runId) =>
  (await one(
    `select record_communication(p_org => $1, p_channel => 'sms', p_direction => 'outbound', p_counterpart_kind => 'driver',
       p_counterpart_id => null, p_counterpart_address => '+13125550100', p_driver_id => $2, p_vehicle_id => null, p_case_id => null,
       p_run_id => $3, p_action_id => null, p_template_key => 'idling.first', p_template_version => 1, p_subject => null,
       p_body => 'Truck 765 has idled 20 minutes.', p_provider => 'telnyx', p_provider_message_id => null,
       p_dedup_key => $4, p_author_kind => 'policy', p_author_ref => 'policy:idling', p_first_event => 'sent',
       p_occurred_at => null, p_in_reply_to => null) as id`,
    [org, drv, runId, `sms_outbox:${++seq}`],
  )).id;
const answer = async (org, commId, kind) =>
  (await one(`select record_communication_event($1, $2, $3, null, $4, null, null) as id`, [org, commId, kind, `k:${++seq}`])).id;
const sweep = (kinds = ["replied"], since = "now() - interval '10 minutes'") => all(`select * from ops_wake_from_ledger(${since}, $1::text[])`, [kinds]);
const wakeSteps = (r) => all(`select step_key, kind, outcome, attempt, detail from ops_playbook_steps where run_id=$1 and step_key like 'wake_%'`, [r.id]);

// ── a reply wakes its run, once ──────────────────────────────────────────────────────────────────────────────
const R = await waitingRun(ORG, "truck-765");
const M = await message(ORG, D1, R.id);
ok("before any answer the run sleeps until its recheck", (await runRow(R)).due === false);
const E = await answer(ORG, M, "replied");
const woke = await sweep();
let row = await runRow(R);
ok("a reply on the run's own message makes the run due now", woke.length === 1 && woke[0].run_id === R.id && woke[0].event_id === E && woke[0].org_id === ORG && row.due === true && row.state === "waiting", JSON.stringify(woke));
const steps = await wakeSteps(R);
ok("the wake is on the run's record as one wake_<event> recheck step naming the answer",
  steps.length === 1 && steps[0].kind === "recheck" && steps[0].outcome === "done" && steps[0].step_key === `wake_${E.replace(/-/g, "")}` && steps[0].detail.woke === "replied" && steps[0].detail.communicationId === M && steps[0].detail.playbook === "idling");
const claimed = await all(`select * from ops_claim_runs('ops-runner:test', 20, 120)`);
ok("the woken run is claimed by the very next tick", claimed.some((c) => c.id === R.id));

await db.query(`select ops_settle_run($1,$2,'ops-runner:test',$3,'wait',now() + interval '20 minutes')`, [R.id, R.created_at, (await runRow(R)).version]);
const again = await sweep();
ok("the same answer, seen by an overlapping sweep after the run's next claim, never wakes it twice",
  again.length === 0 && (await runRow(R)).due === false && (await wakeSteps(R)).length === 1);

const E2 = await answer(ORG, M, "replied");
const second = await sweep();
ok("a second, later reply wakes the run again, once", second.length === 1 && second[0].event_id === E2 && (await runRow(R)).due === true && (await wakeSteps(R)).length === 2);

// ── STOP never wakes ─────────────────────────────────────────────────────────────────────────────────────────
const S = await waitingRun(ORG, "truck-412");
const MS = await message(ORG, D1, S.id);
await answer(ORG, MS, "opted_out");
ok("a STOP (opted_out on the run's message) does not wake the run", (await sweep()).every((w) => w.run_id !== S.id) && (await runRow(S)).due === false && (await wakeSteps(S)).length === 0);
ok("a sweep told to wake on opted_out is refused (22023)", (await sqlstate(`select * from ops_wake_from_ledger(now() - interval '10 minutes', array['replied','opted_out'])`)) === "22023");
ok("a sweep with no kinds, or a look-back past a day, is refused (22023)",
  (await sqlstate(`select * from ops_wake_from_ledger(now(), array[]::text[])`)) === "22023" &&
  (await sqlstate(`select * from ops_wake_from_ledger(now() - interval '2 days', array['replied'])`)) === "22023");
ok("delivery and read receipts are not answers and wake nothing", await (async () => {
  const T = await waitingRun(ORG, "truck-300");
  const MT = await message(ORG, D1, T.id);
  await answer(ORG, MT, "delivered");
  await answer(ORG, MT, "read");
  return (await sweep()).every((w) => w.run_id !== T.id) && (await runRow(T)).due === false;
})());

// ── what is never woken ──────────────────────────────────────────────────────────────────────────────────────
const NR = await waitingRun(ORG, "truck-501");
await answer(ORG, await message(ORG, D1, null), "replied");
ok("a reply to a message no run sent wakes no run", (await sweep()).length === 0 && (await runRow(NR)).due === false);

for (const state of ["awaiting_confirm", "held"]) {
  const X = await waitingRun(ORG, `truck-${state}`);
  await db.query(
    state === "held"
      ? `update ops_playbook_runs set state='held', reason='worker_escalated', ended_at=now() where id=$1`
      : `update ops_playbook_runs set state='awaiting_confirm' where id=$1`,
    [X.id],
  );
  await answer(ORG, await message(ORG, D1, X.id), "replied");
  const w = await sweep();
  ok(`a ${state} run is not woken by a reply`, w.every((x) => x.run_id !== X.id) && (await wakeSteps(X)).length === 0);
}

const RUNNING = await waitingRun(ORG, "truck-running");
await db.query(`update ops_playbook_runs set state='running', locked_by='ops-runner:other', lease_expires_at=now() + interval '2 minutes' where id=$1`, [RUNNING.id]);
const MR = await message(ORG, D1, RUNNING.id);
await answer(ORG, MR, "replied");
ok("a running run (mid-turn) is not woken while it runs", (await sweep()).every((x) => x.run_id !== RUNNING.id) && (await wakeSteps(RUNNING)).length === 0);
await db.query(`update ops_playbook_runs set state='waiting', locked_by=null, lease_expires_at=null, due_at=now() + interval '20 minutes' where id=$1`, [RUNNING.id]);
ok("…and the next sweep after it settles wakes it for the same answer", (await sweep()).some((x) => x.run_id === RUNNING.id) && (await runRow(RUNNING)).due === true);

const OLD = await waitingRun(ORG, "truck-old");
const MO = await message(ORG, D1, OLD.id);
await answer(ORG, MO, "replied");
ok("an answer recorded before the look-back wakes nothing", (await sweep(["replied"], "now() + interval '1 second'")).length === 0);

// An answer that occurred before the run began is not about it (a run opened after the driver had answered).
const LATE = await waitingRun(ORG, "truck-late");
const ML = await message(ORG, D1, LATE.id);
await one(`select record_communication_event($1, $2, 'replied', now() - interval '1 hour', 'k:early', null, null) as id`, [ORG, ML]);
ok("an answer older than the run wakes nothing", (await sweep()).every((x) => x.run_id !== LATE.id) && (await runRow(LATE)).due === false);

// ── other orgs ──────────────────────────────────────────────────────────────────────────────────────────────
const RO = await waitingRun(ORG, "truck-cross");
const MX = await message(OTHER, DX, RO.id); // another org's message claiming this org's run
await answer(OTHER, MX, "replied");
ok("another org's message never wakes this org's run", (await sweep()).every((x) => x.run_id !== RO.id) && (await runRow(RO)).due === false);

// ── approval, unchanged (0701) ───────────────────────────────────────────────────────────────────────────────
const A = await waitingRun(ORG, "truck-approve");
await db.query(`update ops_playbook_runs set state='awaiting_confirm', due_at=now() + interval '1 day' where id=$1`, [A.id]);
const act = await one(`select * from ops_open_action($1,$2,$3,'notify_driver',1,'messaging.notify_driver','policy:idling','{}'::jsonb)`, [ORG, A.id, A.created_at]);
const USER = randomUUID();
await db.query(`insert into auth.users (id, email) values ($1, 'office@t')`, [USER]);
await one(`select * from ops_confirm_action($1,$2,$3,'confirm',1,null)`, [ORG, act.action_id, USER]);
row = await runRow(A);
ok("a person's approval wakes the run at once (0701 confirmed → scheduled, due now)", row.state === "scheduled" && row.due === true);

// ── grants ──────────────────────────────────────────────────────────────────────────────────────────────────
const grants = await all(`select grantee from information_schema.routine_privileges where routine_name = 'ops_wake_from_ledger' and privilege_type = 'EXECUTE'`);
const who = new Set(grants.map((g) => g.grantee));
ok("ops_wake_from_ledger is the service role's alone", who.has("service_role") && !who.has("anon") && !who.has("authenticated") && !who.has("PUBLIC"), [...who].join());

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
