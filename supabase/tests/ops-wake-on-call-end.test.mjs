// Silvicom 360 — a call's end wakes the problem's run once (migration 0725, ORC-W2;
// docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md §3 "WAKE: … call ended").
//
// What these pin:
//   · a call's summary (`completed`, key `call:summary`) wakes its waiting run once; the line closing before it does not;
//   · STOP never wakes it to act: neither the call's opt-out nor a summary saying `optedOut: true`, and a list
//     naming `opted_out` is refused;
//   · a text reply still wakes by kind alone (0719's rule); a key narrows a kind; a call no run placed, or a run
//     mid-turn, is not woken; 0719's function stays for the runner production serves;
//   · the function is the service role's alone.
//
// Run: node supabase/tests/ops-wake-on-call-end.test.mjs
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
const D1 = (await one(`insert into drivers (org_id, full_name, status) values ($1, 'Driver One', 'active') returning id`, [ORG])).id;

/** A run in `waiting`, due in 20 minutes — as a worker's turn leaves one after it called the driver. */
const waitingRun = async (subject) => {
  const s = await one(`select * from ops_start_run($1,'idling',2,'vehicle',$2)`, [ORG, subject]);
  await db.query(`update ops_playbook_runs set state='waiting', due_at=now() + interval '20 minutes' where id=$1`, [s.run_id]);
  return one(`select id, created_at, org_id from ops_playbook_runs where id=$1`, [s.run_id]);
};
const runRow = (r) => one(`select state, due_at <= now() as due from ops_playbook_runs where id=$1`, [r.id]);
const sleepAgain = (r) => db.query(`update ops_playbook_runs set state='waiting', due_at=now() + interval '20 minutes' where id=$1`, [r.id]);
let seq = 0;
/** One communication the run placed on `channel` (a call, or a text); `runId` null = no run's. */
const comm = async (runId, channel = "call") =>
  (await one(
    `select record_communication(p_org => $1, p_channel => $2, p_direction => 'outbound', p_counterpart_kind => 'driver',
       p_counterpart_id => null, p_counterpart_address => '+13125550100', p_driver_id => $3, p_vehicle_id => null, p_case_id => null,
       p_run_id => $4, p_action_id => null, p_template_key => 'idling.call', p_template_version => 1, p_subject => null,
       p_body => 'Idling call.', p_provider => 'telnyx', p_provider_message_id => null,
       p_dedup_key => $5, p_author_kind => 'policy', p_author_ref => 'policy:idling', p_first_event => 'queued',
       p_occurred_at => null, p_in_reply_to => null) as id`,
    [ORG, channel, D1, runId, `c:${++seq}`],
  )).id;
const ev = async (commId, kind, key = `k:${++seq}`, detail = null) =>
  (await one(`select record_communication_event($1, $2, $3, null, $4, null, $5::jsonb) as id`, [ORG, commId, kind, key, detail && JSON.stringify(detail)])).id;
/** What lane V's webhooks write on one call (messaging/voice/callEvents.ts), the summary last. */
const callEnds = async (commId, optedOut = false) => {
  await ev(commId, "answered", "status:answered");
  await ev(commId, "completed", "status:completed");
  return ev(commId, "completed", "call:summary", { outcome: "answered", summary: "Driver will shut it off.", optedOut, lines: 4, shadow: false });
};
/** OPS_WAKE_EVENTS (packages/shared/src/ops/wake.ts), as the runner sends it. */
const EVENTS = [{ kind: "replied" }, { kind: "completed", key: "call:summary" }];
const sweep = (events = EVENTS, since = "now() - interval '10 minutes'") => all(`select * from ops_wake_from_events(${since}, $1::jsonb)`, [JSON.stringify(events)]);
const wakeSteps = (r) => all(`select step_key, detail from ops_playbook_steps where run_id=$1 and step_key like 'wake_%'`, [r.id]);

// ── a call's end wakes its run once, on its summary ──────────────────────────────────────────────────────────
const R = await waitingRun("truck-765");
const C = await comm(R.id);
await ev(C, "answered", "status:answered");
await ev(C, "completed", "status:completed");
ok("the line closing (answered, status completed) wakes nothing: the summary is not written yet",
  (await sweep()).length === 0 && (await runRow(R)).due === false);
const SUM = await ev(C, "completed", "call:summary", { outcome: "answered", summary: "Driver will shut it off.", optedOut: false, lines: 4, shadow: false });
const woke = await sweep();
const st = await wakeSteps(R);
ok("the call's summary wakes the run, due now, with one wake step naming call:summary",
  woke.length === 1 && woke[0].run_id === R.id && woke[0].event_id === SUM && woke[0].event_key === "call:summary" && (await runRow(R)).due === true &&
  st.length === 1 && st[0].step_key === `wake_${SUM.replace(/-/g, "")}` && st[0].detail.woke === "call:summary" && st[0].detail.communicationId === C,
  JSON.stringify({ woke, st }));
await sleepAgain(R);
ok("the same summary never wakes the run twice", (await sweep()).length === 0 && (await runRow(R)).due === false && (await wakeSteps(R)).length === 1);

// ── STOP never wakes it to act ─────────────────────────────────────────────────────────────────────────────
const S = await waitingRun("truck-412");
const CS = await comm(S.id);
await ev(CS, "opted_out", "optout:scan", { said: "stop calling", source: "scan" });
await callEnds(CS, true);
ok("a call in which the driver said stop wakes nothing: neither its opt-out nor its summary (optedOut: true)",
  (await sweep()).every((w) => w.run_id !== S.id) && (await runRow(S)).due === false && (await wakeSteps(S)).length === 0);
ok("a sweep told to wake on opted_out is refused (22023), with a key or without",
  (await sqlstate(`select * from ops_wake_from_events(now() - interval '10 minutes', '[{"kind":"opted_out"}]'::jsonb)`)) === "22023" &&
  (await sqlstate(`select * from ops_wake_from_events(now() - interval '10 minutes', '[{"kind":"opted_out","key":"optout:scan"}]'::jsonb)`)) === "22023");
ok("a malformed or empty list, or a look-back past a day, is refused (22023)",
  (await sqlstate(`select * from ops_wake_from_events(now(), '[]'::jsonb)`)) === "22023" &&
  (await sqlstate(`select * from ops_wake_from_events(now(), '{"kind":"replied"}'::jsonb)`)) === "22023" &&
  (await sqlstate(`select * from ops_wake_from_events(now(), '[{"kind":1}]'::jsonb)`)) === "22023" &&
  (await sqlstate(`select * from ops_wake_from_events(now(), '[{"kind":"completed","key":2}]'::jsonb)`)) === "22023" &&
  (await sqlstate(`select * from ops_wake_from_events(now() - interval '2 days', '[{"kind":"replied"}]'::jsonb)`)) === "22023");

// ── a text reply still wakes, by kind alone (0719's rule, unchanged) ───────────────────────────────────────
const T = await waitingRun("truck-300");
const CT = await comm(T.id, "sms");
await ev(CT, "delivered");
const REP = await ev(CT, "replied");
const tw = await sweep();
ok("a text reply wakes its run by kind alone (an entry without a key), woke = replied; a receipt does not",
  tw.length === 1 && tw[0].event_id === REP && (await wakeSteps(T)).length === 1 && (await wakeSteps(T))[0].detail.woke === "replied", JSON.stringify(tw));

// ── a key narrows; what is never woken ─────────────────────────────────────────────────────────────────────
const K = await waitingRun("truck-501");
await ev(await comm(K.id), "completed", "telnyx:analyzed", { cost: 0.07 });
ok("a completed event under another key (Telnyx's cost) does not wake", (await sweep()).every((w) => w.run_id !== K.id) && (await runRow(K)).due === false);
const NR = await waitingRun("truck-nr");
await callEnds(await comm(null));
ok("a call no run placed wakes no run", (await sweep()).length === 0 && (await runRow(NR)).due === false);
const RUN = await waitingRun("truck-running");
await db.query(`update ops_playbook_runs set state='running', locked_by='ops-runner:other', lease_expires_at=now() + interval '2 minutes' where id=$1`, [RUN.id]);
await callEnds(await comm(RUN.id));
ok("a running run is not woken while it runs", (await sweep()).every((x) => x.run_id !== RUN.id) && (await wakeSteps(RUN)).length === 0);

// ── 0719 stays for the runner production serves ────────────────────────────────────────────────────────────
ok("0719's ops_wake_from_ledger is still there for the deployed runner", (await one(`select count(*)::int n from pg_proc where proname='ops_wake_from_ledger'`)).n === 1);

// ── grants ──────────────────────────────────────────────────────────────────────────────────────────────────
const grants = await all(`select grantee from information_schema.routine_privileges where routine_name = 'ops_wake_from_events' and privilege_type = 'EXECUTE'`);
const who = new Set(grants.map((g) => g.grantee));
ok("ops_wake_from_events is the service role's alone", who.has("service_role") && !who.has("anon") && !who.has("authenticated") && !who.has("PUBLIC"), [...who].join());

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
