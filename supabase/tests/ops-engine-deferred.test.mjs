// Silvicom 360 — a deferred action is not a failure (migration 0704, ORC-K6,
// docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC38).
//
// What these pin: a deferral keeps the action pending with its not-before and clears sent_at (nothing went out,
// so 0703's evidence never counts it as a send); a send before not-before is refused; a deferral past the
// playbook's maxDeferMin — counted from the FIRST deferral, read from the action's own history — ends the
// action expired; cancel settles it without a send; an unverified action can never be deferred, cancelled or
// expired; the CHECKs carry exactly the shared lists.
//
// Run: node supabase/tests/ops-engine-deferred.test.mjs   (needs `pnpm --filter @silvicom/shared build:rn`)
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const { OPS_ACTION_STATUSES, OPS_ACTION_EVENT_TYPES, OPS_ACTION_DECISIONS, OPS_ACTION_HARM_EVENTS, OPS_ACTION_SETTLED } = await import("../../packages/shared/dist/index.js");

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

const listOf = async (conname, rel) => {
  const d = (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conname=$1 and conrelid=$2::regclass`, [conname, rel])).d;
  return [...d.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).sort();
};
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
ok("ops_actions' status CHECK is exactly OPS_ACTION_STATUSES", same(await listOf("ops_actions_status_check", "public.ops_actions"), OPS_ACTION_STATUSES));
ok("ops_action_events' status CHECK is exactly OPS_ACTION_STATUSES", same(await listOf("ops_action_events_status_check", "public.ops_action_events"), OPS_ACTION_STATUSES));
ok("ops_action_events' event CHECK is exactly opened + OPS_ACTION_EVENT_TYPES + decisions + harm events",
  same(await listOf("ops_action_events_event_check", "public.ops_action_events"), ["opened", ...OPS_ACTION_EVENT_TYPES, ...OPS_ACTION_DECISIONS, ...OPS_ACTION_HARM_EVENTS]));
ok("settled_at is set on exactly OPS_ACTION_SETTLED", same(await listOf("ops_actions_check1", "public.ops_actions"), OPS_ACTION_SETTLED));

const run = await one(`select * from ops_start_run($1,'idling',1,'vehicle','truck-765')`, [ORG]);
const R = await one(`select id, created_at from ops_playbook_runs where id = $1`, [run.run_id]);
let n = 0;
const open = async () => (await one(`select * from ops_open_action($1,$2,$3,$4,1,'messaging.message_driver','policy:idling','{}'::jsonb)`, [ORG, R.id, R.created_at, `notify_${++n}`])).action_id;
const act = (id) => one(`select status, not_before, sent_at, settled_at, error from ops_actions where id = $1`, [id]);
const events = async (id) => (await db.query(`select event, status, detail from ops_action_events where action_id = $1 order by created_at, id`, [id])).rows;
const defer = (id, until, reason = "quiet_hours", max = 600) => one(`select ops_defer_action($1,$2,$3::timestamptz,$4,$5) s`, [ORG, id, until, reason, max]);
const move = (id, ev, org = ORG) => sqlstate(`select ops_action_transition($1,$2,$3,null,'why')`, [org, id, ev]);

// ── quiet hours: the executor said "not now" after mark_sent ────────────────────────────────────────
const a1 = await open();
await db.query(`select ops_action_transition($1,$2,'mark_sent')`, [ORG, a1]);
const d1 = await defer(a1, new Date(Date.now() + 60 * 60_000).toISOString());
const r1 = await act(a1);
ok("quiet hours defer without spending the action: it stays pending with its not-before, and sent_at is cleared",
  d1.s === "pending" && r1.status === "pending" && r1.not_before !== null && r1.sent_at === null && r1.settled_at === null, JSON.stringify(r1));
const e1 = await events(a1);
ok("the deferral is on the action's history with its time and reason", e1.at(-1).event === "defer" && e1.at(-1).status === "pending" && e1.at(-1).detail.reason === "quiet_hours" && e1.at(-1).detail.until);
ok("a send before the not-before is refused (OP002)", (await move(a1, "mark_sent")) === "OP002");
ok("the generic transition refuses a deferral: it needs its time and its bound (22023)", (await move(a1, "defer")) === "22023");
await db.query(`update ops_actions set not_before = now() - interval '1 second' where id = $1`, [a1]);
ok("once the not-before has passed the action may be sent", (await move(a1, "mark_sent")) === null && (await act(a1)).status === "sent");

// ── the bound runs from the FIRST deferral ──────────────────────────────────────────────────────────
const a2 = await open();
await defer(a2, new Date(Date.now() + 30 * 60_000).toISOString(), "in_shop", 60);
ok("a later deferral inside maxDeferMin of the first keeps it pending",
  (await defer(a2, new Date(Date.now() + 55 * 60_000).toISOString(), "in_shop", 60)).s === "pending");
const late = await defer(a2, new Date(Date.now() + 61 * 60_000).toISOString(), "in_shop", 60);
const r2 = await act(a2);
ok("a deferral past maxDeferMin of the FIRST one ends the action expired, settled, and says why",
  late.s === "expired" && r2.status === "expired" && r2.settled_at !== null && /deferred past 60 min/.test(r2.error ?? ""), JSON.stringify(r2));
ok("…and its history ends with the expiry", (await events(a2)).at(-1).event === "expire");
ok("an expired action never moves again", (await move(a2, "mark_sent")) === "OP002" && (await sqlstate(`select ops_defer_action($1,$2,now(),'x',60)`, [ORG, a2])) === "OP002");

// ── cancel: the gate holds now, the mode fell, or the driver opted out ───────────────────────────────
const a3 = await open();
ok("a pending action is cancelled without a send", (await move(a3, "cancel")) === null && (await act(a3)).status === "cancelled" && (await act(a3)).settled_at !== null);
const a4 = await open();
await db.query(`select ops_action_transition($1,$2,'mark_sent')`, [ORG, a4]);
ok("an opted-out answer after mark_sent cancels it and clears sent_at: nothing went out",
  (await move(a4, "cancel")) === null && (await act(a4)).status === "cancelled" && (await act(a4)).sent_at === null);

// ── an unverified send stays the reconcile's ────────────────────────────────────────────────────────
const a5 = await open();
await db.query(`select ops_action_transition($1,$2,'mark_sent')`, [ORG, a5]);
await db.query(`select ops_action_transition($1,$2,'mark_unverified')`, [ORG, a5]);
ok("an unverified action is never deferred, cancelled or expired (OP002)",
  (await sqlstate(`select ops_defer_action($1,$2,now(),'x',60)`, [ORG, a5])) === "OP002" && (await move(a5, "cancel")) === "OP002" && (await move(a5, "expire")) === "OP002");

// ── refusals ────────────────────────────────────────────────────────────────────────────────────────
const a6 = await open();
ok("another org cannot defer this action (P0002)", (await sqlstate(`select ops_defer_action($1,$2,now(),'x',60)`, [OTHER, a6])) === "P0002");
ok("a deferral with no reason or no bound is refused (22023)",
  (await sqlstate(`select ops_defer_action($1,$2,now(),' ',60)`, [ORG, a6])) === "22023" && (await sqlstate(`select ops_defer_action($1,$2,now(),'x',0)`, [ORG, a6])) === "22023");
const grants = await one(`select has_function_privilege('anon', f, 'execute') a, has_function_privilege('authenticated', f, 'execute') b
  from (select 'public.ops_defer_action(uuid,uuid,timestamptz,text,integer)'::regprocedure f) x`);
ok("ops_defer_action is not executable by anon or authenticated", grants.a === false && grants.b === false);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
