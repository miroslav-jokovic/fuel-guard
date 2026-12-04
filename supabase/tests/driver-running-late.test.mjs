// Silvicom 360 — "Running late" (migration 0711; DRIVER-APP-ENTERPRISE-PLAN DF-10, S8d, D-DA10).
//
// What must hold: the driver states a new time at an OPEN stop of a load they work now, with a reason from the
// list, as one `running_late` event keyed by the outbox id; a replay writes nothing; a load the driver only holds as
// late evidence, a finished stop, a time in the past or past a week, and a reason off the list are refused; the
// function is service-role only; and 0711's reason list equals `@silvicom/shared` RUNNING_LATE_REASONS.
//
// Run:  node supabase/tests/driver-running-late.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const ALL = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0,
  fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const num = async (q, p = []) => Number((await one(q, p)).n);
const err = (p) => p.then(() => null, (e) => ({ code: e.code ?? "?", msg: e.message }));

// Supabase-managed schemas, shimmed identically to rls.test.mjs.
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
for (const f of ALL) {
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
}

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────
const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Carrier') returning id`)).id;
const SENDER = (await one(`insert into auth.users (email) values ('dispatch@carrier.test') returning id`)).id;
const user = async (email) => (await one(`insert into auth.users (email) values ($1) returning id`, [email])).id;
const driver = async (name, extra = {}) =>
  (await one(
    `insert into drivers (org_id, full_name, status, user_id, driver_type) values ($1,$2,'active',$3,$4) returning id`,
    [ORG, name, extra.user ?? null, extra.type ?? null])).id;
const U_D1 = await user("d1@carrier.test");
const U_CO = await user("co@carrier.test");
const D1 = await driver("Seat Driver", { user: U_D1 });
const CO = await driver("Co Driver", { user: U_CO });
const D2 = await driver("Repower Driver");
const D3 = await driver("Sent Driver");
const NEVER = await driver("Never Dispatched");
const OO = await driver("Owner Operator", { type: "owner_operator" });
const TRUCK = (await one(`insert into vehicles (org_id,unit_number,fuel_type,tank_capacity_gal) values ($1,'214','diesel',120) returning id`, [ORG])).id;

let seq = 0;
/** A McLeod load with two stops, seated as McLeod seats it. */
async function tmsLoad({ status = "in_transit", seat = D1, co = null } = {}) {
  seq++;
  const id = (await one(
    `insert into loads (org_id, ref, status, source, provider, external_id, driver_id, co_driver_id)
     values ($1, $2, $3, 'tms', 'mcleod', $2, $4, $5) returning id`,
    [ORG, `TMS:M${seq}`, status, seat, co])).id;
  const stops = [];
  for (const s of [1, 2]) {
    stops.push((await one(
      `insert into load_stops (org_id, load_id, seq, kind, name, mcleod_stop_id) values ($1,$2,$3,$4,$5,$6) returning id`,
      [ORG, id, s, s === 1 ? "pickup" : "dropoff", s === 1 ? "Shipper" : "Consignee", `S${seq}-${s}`])).id);
  }
  return [id, ...stops];
}
let sentAgo = 1000;
/** The office presses Send. Each later call is a later send. */
const send = async (load, drv) =>
  (await one(
    `insert into load_dispatches (org_id, load_id, driver_id, sent_by, channel, outcome, outcome_reason, body, sent_at)
     values ($1,$2,$3,$4,'app','sent',null,'Load',now() - make_interval(mins => $5)) returning id`,
    [ORG, load, drv, SENDER, sentAgo--])).id;

const call = async (fn, args) => {
  const keys = Object.keys(args);
  const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`;
  return (await db.query(sql, keys.map((k) => args[k]))).rows[0].r;
};
const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
const late = (drv, load, s, over = {}) =>
  call("driver_report_late", {
    p_org: ORG, p_driver: drv, p_load: load, p_stop: s, p_eta: inHours(2), p_reason: "traffic", p_action_id: randomUUID(), ...over,
  });
const lateEvents = (l) => num(`select count(*) n from load_events where load_id=$1 and kind='running_late'`, [l]);
const listIn = (text, open, close) => {
  const start = text.indexOf(open) + open.length;
  return text.slice(start, text.indexOf(close, start)).split(",").map((s) => s.trim().replace(/['"\]]/g, "")).filter(Boolean);
};

{
  const [L, S1, S2] = await tmsLoad({ seat: D1 });
  await send(L, D1);
  const id = randomUUID();
  const r = await late(D1, L, S2, { p_action_id: id, p_reason: "weather" });
  const ev = await one(`select payload, actor_role from load_events where id=$1`, [id]);
  ok("the driver of a sent load records a new time and a reason at an open stop, as one event keyed by the outbox id",
    r?.status === "recorded" && ev?.payload.reason === "weather" && ev?.payload.stop_id === S2 &&
      ev?.payload.driver_id === D1 && ev?.actor_role === "driver",
    JSON.stringify({ r, ev }));
  const again = await late(D1, L, S2, { p_action_id: id, p_reason: "weather" });
  ok("a replay of the same outbox record writes nothing", again?.status === "replayed" && (await lateEvents(L)) === 1, JSON.stringify(again));
  const reused = await err(late(D1, L, S1, { p_action_id: id }));
  ok("an outbox id reused for another stop is refused (DL012)", reused?.code === "DL012", JSON.stringify(reused));
}
{
  const [L, S1] = await tmsLoad({ seat: D1 });
  await send(L, D1);
  await db.query(`update load_stops set status='completed', completed_at=now() where id=$1`, [S1]);
  const r = await err(late(D1, L, S1));
  ok("a finished stop takes no new time (DL016)", r?.code === "DL016", JSON.stringify(r));
}
{
  const [L, , S2] = await tmsLoad({ seat: D1 });
  await send(L, D1);
  const past = await err(late(D1, L, S2, { p_eta: inHours(-1) }));
  const far = await err(late(D1, L, S2, { p_eta: inHours(200) }));
  const off = await err(late(D1, L, S2, { p_reason: "breakdown" }));
  ok("a time in the past or beyond a week, and a reason off the list, are refused (DL017)",
    past?.code === "DL017" && far?.code === "DL017" && off?.code === "DL017" && (await lateEvents(L)) === 0,
    JSON.stringify({ past, far, off }));
}
{
  const [L, , S2] = await tmsLoad({ seat: D1 });
  await send(L, D1);
  const never = await err(late(NEVER, L, S2));
  ok("a driver never sent the load is refused (DL002)", never?.code === "DL002", JSON.stringify(never));
  await send(L, D3);
  const r = await late(D1, L, S2);
  ok("a driver the load was taken from writes nothing (late evidence)",
    r?.status === "late_evidence" && (await lateEvents(L)) === 0, JSON.stringify(r));
}
{
  const acl = await one(
    `select has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
            has_function_privilege('service_role', p.oid, 'execute') svc from pg_proc p where p.proname = 'driver_report_late'`);
  ok("driver_report_late is service-role only", acl && acl.svc && !acl.anon && !acl.auth, JSON.stringify(acl));
  const def = (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'load_events_kind_check'`)).d;
  ok("load_events keeps every earlier kind and learns running_late",
    ["acknowledged", "stop_photo_added", "stop_mirror_refused", "running_late"].every((k) => def.includes(`'${k}'`)), def);
  const shared = listIn(read("../packages/shared/src/runningLate.ts"), "RUNNING_LATE_REASONS = [", "]");
  const sql = listIn(read("migrations/0711_driver_running_late.sql"), "p_reason not in (", ")");
  ok("0711's reason list is exactly @silvicom/shared RUNNING_LATE_REASONS",
    shared.length === 6 && JSON.stringify(shared) === JSON.stringify(sql), JSON.stringify({ shared, sql }));
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
