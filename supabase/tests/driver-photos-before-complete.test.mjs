// Silvicom 360 — a stop's papers posted before Complete (migration 0716; LOAD-WIZARD-PLAN Q-LW8, owner ruling 2026-12-04).
//
// What must hold: an ARRIVED stop now takes photos, so the reader can run while the driver is at the dock; a stop
// not yet arrived, or skipped, still takes none; a completed stop keeps 0645's 14-day window; and Complete, sent
// later with the same photo ids, adds nothing twice and counts the early pages toward its required photos.
//
// Run:  node supabase/tests/driver-photos-before-complete.test.mjs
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

const prefix = `${ORG}/${D1}/`;
const photos = (ids, slot = "bol") => JSON.stringify(ids.map((id) => ({ id, slot, storage_path: `${prefix}${id}.jpg` })));
const add = (load, stop, ids, slot) =>
  call("driver_add_stop_photos", { p_org: ORG, p_driver: D1, p_load: load, p_stop: stop, p_photos: photos(ids, slot) });
const photoCount = (stop) => num(`select count(*) n from load_stop_photos where stop_id=$1`, [stop]);

{
  const [L, S1] = await tmsLoad();
  await send(L, D1);
  const early = await err(add(L, S1, [randomUUID()]));
  ok("a stop the driver has not arrived at takes no photos (DL003)", early?.code === "DL003", JSON.stringify(early));

  await db.query(`update load_stops set status='arrived', arrived_at=now() where id=$1`, [S1]);
  const a = randomUUID(), b = randomUUID();
  const n = await add(L, S1, [a, b]);
  ok("an arrived stop takes the pages as they are photographed", n === 2 && (await photoCount(S1)) === 2, String(n));
  const status = (await one(`select status from load_stops where id=$1`, [S1])).status;
  ok("posting pages does not move the stop", status === "arrived", status);
  const again = await add(L, S1, [a]);
  ok("a resend of the same page adds nothing", again === 0 && (await photoCount(S1)) === 2, String(again));

  await db.query(`update load_stops set required_photos = array['bol'] where id=$1`, [S1]);
  const done = await call("driver_complete_stop", {
    p_org: ORG, p_driver: D1, p_load: L, p_stop: S1, p_status: "completed",
    p_photos: photos([a, b]), p_action_id: randomUUID(),
  });
  ok("Complete with the same photo ids adds none twice, and counts the early pages as its required BOL",
    done?.status !== undefined && (await photoCount(S1)) === 2 &&
      (await one(`select status from load_stops where id=$1`, [S1])).status === "completed",
    JSON.stringify(done));
}
{
  const [L, S1] = await tmsLoad();
  await send(L, D1);
  await db.query(`update load_stops set status='skipped' where id=$1`, [S1]);
  const r = await err(add(L, S1, [randomUUID()]));
  ok("a skipped stop takes no photos (DL003)", r?.code === "DL003", JSON.stringify(r));
}
{
  const [L, S1] = await tmsLoad();
  await send(L, D1);
  await db.query(`update load_stops set status='completed', completed_at=now() - interval '15 days' where id=$1`, [S1]);
  const r = await err(add(L, S1, [randomUUID()]));
  ok("a stop finished more than 14 days ago still refuses (DL007)", r?.code === "DL007", JSON.stringify(r));
  await db.query(`update load_stops set completed_at=now() - interval '1 day' where id=$1`, [S1]);
  ok("a stop finished yesterday still takes a late page", (await add(L, S1, [randomUUID()])) === 1);
}
{
  const acl = await one(
    `select has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
            has_function_privilege('service_role', p.oid, 'execute') svc from pg_proc p where p.proname = 'driver_add_stop_photos'`);
  ok("driver_add_stop_photos stays service-role only", acl && acl.svc && !acl.anon && !acl.auth, JSON.stringify(acl));
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
