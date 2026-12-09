// Silvicom 360 — the detectors' door v2 (migration 0746, REPAIR-WORKER-PLAN RW-R1c, D-RW38, D-RW45).
//
// What the database promises before RW-R1b's detectors are wired (D-RW38): a signal whose source_kind +
// source_id is already on ANY of the unit's cases — open or closed — returns that case
// {created:false, recorded:false} and writes nothing, so a person's close stands against a DVIR or stop
// lamp that Samsara keeps re-sending. A NEW source after a close still opens a new case (0740 stands);
// the lookup is per unit and per organization; the door's refusals and grants are 0740's.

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
  else { fail++; console.log(`  FAIL  ${name}  ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];

await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (
    id text primary key, name text, public boolean default false, file_size_limit bigint,
    allowed_mime_types text[], owner uuid, created_at timestamptz default now(),
    updated_at timestamptz default now()
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz default now()
  );
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text)
  returns text[] language sql immutable as $fn$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
  $fn$;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create role supabase_auth_admin nologin;
  create role authenticated nologin;
  create role anon nologin;
  create role service_role nologin bypassrls;
`);
await db.exec(
  "grant usage on schema public, storage to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on tables to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;" +
    "alter default privileges in schema storage grant all on tables to anon, authenticated, service_role;",
);
for (const f of MIGRATIONS)
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Silvicom') returning id`)).id;
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Other') returning id`)).id;
const ANA = (await one(`insert into auth.users (email) values ('ana@silvicom.test') returning id`)).id;
const truck = async (n, org = ORG) =>
  (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,$2,150) returning id`, [org, n])).id;
const POLICY = "policy:repairs";

const code = async (fn) => { try { await fn(); return null; } catch (e) { return e.code ?? String(e.message); } };
const signal = async (input, org = ORG, policy = POLICY) =>
  (await db.query(`select open_breakdown_as_policy($1::uuid, $2, $3::jsonb) as r`, [org, policy, JSON.stringify(input)])).rows[0].r;
const act = async (id, version, action, payload) =>
  (await db.query(`select act_on_breakdown($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb) as r`, [ORG, ANA, id, version, action, JSON.stringify(payload)])).rows[0].r;
const events = async (id) => (await db.query(`select kind, from_status, to_status, actor_id, policy, payload from breakdown_events where breakdown_id=$1 order by created_at, id`, [id])).rows;

const caseRow = async (id) => one(`select status, version, updated_at, close_reason from breakdowns where id=$1`, [id]);
const casesOf = async (col, id) => (await one(`select count(*)::int n from breakdowns where ${col}=$1`, [id])).n;

// ── 1. a person's close stands against the source that opened the case ──────────────────────────────
const A = await truck("4001");
const lamp = { unit_kind: "truck", vehicle_id: A, opened_from: "stop_lamp",
  signal: { source_kind: "samsara_warning", source_id: "w-41", facts: { codes: [{ spn: 520192, fmi: 31 }] } } };
const opened = await signal(lamp);
const v1 = (await caseRow(opened.id)).version;
const closedA = await act(opened.id, v1, "closed", { reason: "not_needed" });
const beforeA = await caseRow(opened.id);
const evBeforeA = (await events(opened.id)).length;
const again = await signal(lamp);
const afterA = await caseRow(opened.id);
ok("⚠ the same stop lamp after a person closed its case returns that closed case — created:false, recorded:false",
  closedA.status === "closed" && again.id === opened.id && again.created === false && again.recorded === false, JSON.stringify(again));
ok("⚠ no second case is opened for it", (await casesOf("vehicle_id", A)) === 1);
ok("⚠ the closed case stays closed, its reason and version untouched — the close stands",
  afterA.status === "closed" && afterA.close_reason === "not_needed" && afterA.version === beforeA.version, JSON.stringify(afterA));
ok("nothing is written on the closed case: no event, no updated_at",
  (await events(opened.id)).length === evBeforeA && afterA.updated_at.getTime() === beforeA.updated_at.getTime());
const five = [];
for (let i = 0; i < 5; i++) five.push(await signal(lamp));
ok("five more passes of the warning desk change nothing — one fault, one decision",
  five.every((r) => r.id === opened.id && r.recorded === false) && (await casesOf("vehicle_id", A)) === 1);

// ── 2. a source that arrived as a SECOND signal is recognised on the closed case too ──────────────────
const B = await truck("4002");
const bOpen = await signal({ unit_kind: "truck", vehicle_id: B, opened_from: "stop_lamp", signal: { source_kind: "samsara_warning", source_id: "w-50" } });
const dvir = { unit_kind: "truck", vehicle_id: B, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "d-51", facts: { defect: "air leak" } } };
const bSig = await signal(dvir);
await act(bOpen.id, (await caseRow(bOpen.id)).version, "closed", { reason: "repaired_on_road" });
const bAgain = await signal(dvir);
ok("⚠ a DVIR defect that was a 'signal' event on a closed case returns that case, writing nothing",
  bSig.recorded === true && bAgain.id === bOpen.id && bAgain.created === false && bAgain.recorded === false
    && (await casesOf("vehicle_id", B)) === 1, JSON.stringify(bAgain));

// ── 3. a NEW source after the close still opens a new case (0740 stands) ──────────────────────────────
const fresh = await signal({ unit_kind: "truck", vehicle_id: A, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "d-42" } });
ok("⚠ a different source on the same unit after the close opens a NEW case",
  fresh.created === true && fresh.recorded === true && fresh.id !== opened.id && (await casesOf("vehicle_id", A)) === 2);
// The unit now has a closed case holding w-41 and an open case holding d-42.
const evFresh = (await events(fresh.id)).length;
const oldOnOpenUnit = await signal(lamp);
ok("⚠ the old source while the unit has another open case returns the CLOSED case — it is not a new signal on the open one",
  oldOnOpenUnit.id === opened.id && oldOnOpenUnit.recorded === false && (await events(fresh.id)).length === evFresh);
const freshReplay = await signal({ unit_kind: "truck", vehicle_id: A, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "d-42" } });
ok("a replay on the open case still returns it, writing nothing (0740's dedup holds)",
  freshReplay.id === fresh.id && freshReplay.created === false && freshReplay.recorded === false);
const second = await signal({ unit_kind: "truck", vehicle_id: A, opened_from: "chat", signal: { source_kind: "chat_message", source_id: "m-43" } });
ok("a new source on the unit's open case is still ONE event on it (D-RW15)",
  second.id === fresh.id && second.created === false && second.recorded === true && (await events(fresh.id)).length === evFresh + 1);
ok("same source_id under a different source_kind is a different source",
  (await signal({ unit_kind: "truck", vehicle_id: A, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "w-41" } })).recorded === true);

// ── 4. a source on two cases (only 0740-era cases can be) → the open one wins ──────────────────────────
const C = await truck("4003");
const cOld = await signal({ unit_kind: "truck", vehicle_id: C, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "d-60" } });
await act(cOld.id, (await caseRow(cOld.id)).version, "closed", { reason: "not_needed" });
const cNew = await signal({ unit_kind: "truck", vehicle_id: C, opened_from: "stop_lamp", signal: { source_kind: "samsara_warning", source_id: "w-61" } });
// What 0740's door wrote for d-60 after the close: the same source as a signal on the new open case.
await db.query(`insert into breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values ($1,$2,'signal','open','open',$3::jsonb,$4)`, [ORG, cNew.id, JSON.stringify({ opened_from: "dvir", signal: { source_kind: "dvir", source_id: "d-60" } }), POLICY]);
const cBoth = await signal({ unit_kind: "truck", vehicle_id: C, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "d-60" } });
ok("a source on both a closed and the open case returns the OPEN case", cBoth.id === cNew.id && cBoth.recorded === false);

// ── 5. the lookup is per unit and per organization ─────────────────────────────────────────────────────
const D = await truck("4004");
const dSame = await signal({ ...lamp, vehicle_id: D });
ok("⚠ the same source id on ANOTHER unit opens that unit's own case — the lookup is the unit's cases only",
  dSame.created === true && dSame.id !== opened.id);
const THEIRS = await truck("4005", OTHER);
const theirs = await signal({ ...lamp, vehicle_id: THEIRS }, OTHER);
ok("⚠ another organization with the same source id opens its own case — never answered with ours",
  theirs.created === true && theirs.id !== opened.id);
ok("⚠ our org naming their truck is still refused (BD001) before any lookup",
  (await code(() => signal({ ...lamp, vehicle_id: THEIRS }))) === "BD001");

// ── 6. a trailer's streak (D-RW42 key <trailerId>:<kind>:<first day true>) ─────────────────────────────
const TR = (await one(`insert into trailers (org_id, unit_number) values ($1,'T-77') returning id`, [ORG])).id;
const streak = (day) => ({ unit_kind: "trailer", trailer_id: TR, opened_from: "tire_worker",
  signal: { source_kind: "trailer_air_streak", source_id: `${TR}:trailer_leak:${day}` } });
const s1 = await signal(streak("2026-12-01"));
await act(s1.id, (await caseRow(s1.id)).version, "closed", { reason: "not_needed" });
const s1Again = await signal(streak("2026-12-01"));
ok("⚠ the same trailer streak after a person closed its case returns the closed case",
  s1Again.id === s1.id && s1Again.recorded === false && (await casesOf("trailer_id", TR)) === 1);
const s2 = await signal(streak("2026-12-09"));
ok("a streak that went false and came back (a new first day) opens a new case",
  s2.created === true && s2.id !== s1.id && (await casesOf("trailer_id", TR)) === 2);

// ── 7. 0740's refusals and grants still hold on the replaced body ──────────────────────────────────────
ok("a signal without its source is still refused (BD004)",
  (await code(() => signal({ unit_kind: "truck", vehicle_id: A, opened_from: "dvir", signal: { source_kind: "dvir" } }))) === "BD004");
ok("a policy not shaped policy:<playbook> is still refused (BD004) — even for a source already on a case",
  (await code(() => signal(lamp, ORG, "repairs"))) === "BD004");
ok("a person's origin is still refused (BD004) — even for a source already on a case",
  (await code(() => signal({ ...lamp, opened_from: "unit_page" }))) === "BD004");
async function asRole(role, sql, params = []) {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}`);
    await db.query(sql, params);
    await db.exec("rollback");
    return null;
  } catch (e) {
    await db.exec("rollback");
    return e.code ?? String(e.message);
  }
}
for (const role of ["anon", "authenticated"])
  ok(`⚠ ${role} still cannot call open_breakdown_as_policy`,
    (await asRole(role, `select open_breakdown_as_policy($1::uuid, 'policy:repairs', '{}'::jsonb)`, [ORG])) === "42501");
ok("service_role can call the door",
  (await asRole("service_role", `select open_breakdown_as_policy($1::uuid, 'policy:repairs', $2::jsonb)`, [ORG, JSON.stringify(lamp)])) === null);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
