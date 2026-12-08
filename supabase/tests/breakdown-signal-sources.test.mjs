// Silvicom 360 — a breakdown opened by a signal (migration 0740, REPAIR-WORKER-PLAN RW-R1, D-RW15).
//
// What the database promises before the detectors (RW-R1b) are written against it: each of the five
// detector origins opens a case, named by its policy and never by a person; a second signal on the unit's
// open case is ONE event on that case, never a second case, and moves neither status nor version; the same
// signal replayed writes nothing; a person cannot claim a detector origin, nor a detector a person's; the
// door refuses another tenant's unit and is closed to every browser.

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
const TRAILER = (await one(`insert into trailers (org_id, unit_number) values ($1,'T-9') returning id`, [ORG])).id;
const THEIR_TRUCK = await truck("9999", OTHER);
const POLICY = "policy:repairs";

const code = async (fn) => { try { await fn(); return null; } catch (e) { return e.code ?? String(e.message); } };
const signal = async (input, org = ORG, policy = POLICY) =>
  (await db.query(`select open_breakdown_as_policy($1::uuid, $2, $3::jsonb) as r`, [org, policy, JSON.stringify(input)])).rows[0].r;
const openAsPerson = async (input) =>
  (await db.query(`select open_breakdown($1::uuid, $2::uuid, $3::jsonb) as r`, [ORG, ANA, JSON.stringify(input)])).rows[0].r;
const act = async (id, version, action, payload) =>
  (await db.query(`select act_on_breakdown($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb) as r`, [ORG, ANA, id, version, action, JSON.stringify(payload)])).rows[0].r;
const events = async (id) => (await db.query(`select kind, from_status, to_status, actor_id, policy, payload from breakdown_events where breakdown_id=$1 order by created_at, id`, [id])).rows;

// The five detector origins, read from the schema rather than restated: 0740's own CHECK names them.
const DETECTOR_ORIGINS = await (async () => {
  const def = (await one(`select pg_get_constraintdef(c.oid) d from pg_constraint c where c.conname = 'breakdowns_detector_origin_is_policy'`))?.d ?? "";
  const list = def.slice(0, def.indexOf("opened_by_policy"));
  return [...list.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).sort();
})();
ok("the detector origins are exactly the five RW-R1 names",
  JSON.stringify(DETECTOR_ORIGINS) === JSON.stringify(["chat", "driver_reply", "dvir", "stop_lamp", "tire_worker"]), JSON.stringify(DETECTOR_ORIGINS));
// RW-R1b: the detectors' list in shared (`repairsSignals.ts`) is 0740's CHECK — a drift fails here.
{
  const shared = read("../packages/shared/src/ops/playbooks/repairsSignals.ts");
  const start = shared.indexOf("DETECTOR_BREAKDOWN_ORIGINS = [") + "DETECTOR_BREAKDOWN_ORIGINS = [".length;
  const list = shared.slice(start, shared.indexOf("]", start)).split(",").map((v) => v.trim().replace(/"/g, "")).filter(Boolean).sort();
  ok("DETECTOR_BREAKDOWN_ORIGINS (shared) is 0740's detector-origin CHECK", JSON.stringify(list) === JSON.stringify(DETECTOR_ORIGINS), JSON.stringify(list));
}

// ── 1. each new origin opens a case, named by its policy ───────────────────────────────────────────
for (const [i, origin] of DETECTOR_ORIGINS.entries()) {
  const t = await truck(`10${i}`);
  const r = await signal({ unit_kind: "truck", vehicle_id: t, opened_from: origin,
    signal: { source_kind: `${origin}_row`, source_id: `k-${i}`, at: "2026-12-07T15:00:00Z", facts: { codes: [{ spn: 520192, fmi: 31 }] } } });
  const row = await one(`select opened_from, opened_by, opened_by_policy, status, version from breakdowns where id=$1`, [r.id]);
  const ev = await events(r.id);
  ok(`${origin}: a signal opens the unit's case, opened by ${POLICY} and by no person`,
    r.created === true && r.recorded === true && row.opened_from === origin && row.opened_by === null
      && row.opened_by_policy === POLICY && row.status === "open" && row.version === 1, JSON.stringify(row));
  ok(`${origin}: its 'opened' event names the policy, no person, and carries the signal`,
    ev.length === 1 && ev[0].kind === "opened" && ev[0].policy === POLICY && ev[0].actor_id === null
      && ev[0].payload.opened_from === origin && ev[0].payload.signal.source_id === `k-${i}`
      && ev[0].payload.signal.facts.codes[0].spn === 520192, JSON.stringify(ev));
}
const trailerCase = await signal({ unit_kind: "trailer", trailer_id: TRAILER, opened_from: "tire_worker", signal: { source_kind: "ops_run", source_id: "run-1" } });
ok("a trailer's case opens from the tire worker", trailerCase.created === true);

// ── 2. a second signal on an open unit is an event, never a second case (D-RW15) ───────────────────
const T = await truck("2001");
const first = await signal({ unit_kind: "truck", vehicle_id: T, opened_from: "stop_lamp", signal: { source_kind: "samsara_warning", source_id: "w-1" } });
const second = await signal({ unit_kind: "truck", vehicle_id: T, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "d-7", facts: { defect: "air leak" } } });
ok("⚠ a second signal on the unit's open case lands on it — never a second case",
  second.created === false && second.recorded === true && second.id === first.id);
ok("the unit still has exactly one case",
  (await one(`select count(*)::int n from breakdowns where vehicle_id=$1`, [T])).n === 1);
let ev = await events(first.id);
// Found by kind, not position: two events in the same microsecond tie on created_at.
const sig = ev.filter((e) => e.kind === "signal");
ok("the second signal is ONE 'signal' event naming its own origin and the policy",
  ev.length === 2 && sig.length === 1 && sig[0].policy === POLICY && sig[0].actor_id === null
    && sig[0].payload.opened_from === "dvir" && sig[0].payload.signal.facts.defect === "air leak", JSON.stringify(ev));
let c = await one(`select status, version, opened_from from breakdowns where id=$1`, [first.id]);
ok("⚠ a signal moves neither the status nor the version — a person's open screen is not refused for it",
  c.status === "open" && c.version === 1 && c.opened_from === "stop_lamp", JSON.stringify(c));
const replay = await signal({ unit_kind: "truck", vehicle_id: T, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "d-7" } });
ok("⚠ the same signal replayed writes nothing — one DVIR is never two signals",
  replay.created === false && replay.recorded === false && replay.id === first.id && (await events(first.id)).length === 2);
const replayFirst = await signal({ unit_kind: "truck", vehicle_id: T, opened_from: "stop_lamp", signal: { source_kind: "samsara_warning", source_id: "w-1" } });
ok("the signal that opened the case, replayed, writes nothing either", replayFirst.recorded === false && (await events(first.id)).length === 2);

// A person's case takes a signal the same way; the person's acts still work after it.
const P = await truck("2002");
const byPerson = await openAsPerson({ unit_kind: "truck", vehicle_id: P, opened_from: "unit_page" });
const onPersons = await signal({ unit_kind: "truck", vehicle_id: P, opened_from: "chat", signal: { source_kind: "chat_message", source_id: "m-1" } });
ok("a signal on a case a person opened is an event on it", onPersons.id === byPerson.id && onPersons.created === false && onPersons.recorded === true);
const noted = await act(byPerson.id, 1, "note", { note: "driver called" });
ok("the person's act at the version they saw still succeeds after the signal", noted.version === 2);

// A closed case is never touched: the next signal opens a new one.
const closed = await act(byPerson.id, 2, "closed", { reason: "not_needed" });
const after = await signal({ unit_kind: "truck", vehicle_id: P, opened_from: "driver_reply", signal: { source_kind: "communication", source_id: "c-1" } });
ok("after the case is closed, the unit's next signal opens a new case",
  closed.status === "closed" && after.created === true && after.id !== byPerson.id);
ok("the closed case took no signal after closing — the new signal is on the new case only",
  (await events(byPerson.id)).filter((e) => e.kind === "signal").length === 1
    && (await events(after.id)).length === 1);

// ── 3. refusals ─────────────────────────────────────────────────────────────────────────────────────
const X = await truck("3001");
ok("⚠ another organization's truck is refused (BD001)",
  (await code(() => signal({ unit_kind: "truck", vehicle_id: THEIR_TRUCK, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "x" } }))) === "BD001");
ok("⚠ a detector cannot claim a person's origin (BD004)",
  (await code(() => signal({ unit_kind: "truck", vehicle_id: X, opened_from: "unit_page", signal: { source_kind: "dvir", source_id: "x" } }))) === "BD004");
ok("a detector with no origin is refused (BD004)",
  (await code(() => signal({ unit_kind: "truck", vehicle_id: X, signal: { source_kind: "dvir", source_id: "x" } }))) === "BD004");
ok("a signal without its source is refused (BD004)",
  (await code(() => signal({ unit_kind: "truck", vehicle_id: X, opened_from: "dvir", signal: { source_kind: "dvir" } }))) === "BD004");
ok("a policy not shaped policy:<playbook> is refused (BD004)",
  (await code(() => signal({ unit_kind: "truck", vehicle_id: X, opened_from: "dvir", signal: { source_kind: "dvir", source_id: "x" } }, ORG, "repairs"))) === "BD004");
ok("a refused signal left no case", (await one(`select count(*)::int n from breakdowns where vehicle_id=$1`, [X])).n === 0);
ok("⚠ the schema refuses a person opening a case 'from the stop lamp'",
  (await code(() => db.query(`insert into breakdowns (org_id, unit_kind, vehicle_id, opened_from, opened_by) values ($1,'truck',$2,'stop_lamp',$3)`, [ORG, X, ANA]))) === "23514");
ok("⚠ the schema refuses a policy opening a case 'from the unit page'",
  (await code(() => db.query(`insert into breakdowns (org_id, unit_kind, vehicle_id, opened_from, opened_by_policy) values ($1,'truck',$2,'unit_page',$3)`, [ORG, X, POLICY]))) === "23514");
ok("the schema refuses an opened_from nobody named",
  (await code(() => db.query(`insert into breakdowns (org_id, unit_kind, vehicle_id, opened_from, opened_by_policy) values ($1,'truck',$2,'samsara',$3)`, [ORG, X, POLICY]))) === "23514");
ok("⚠ an event cannot name both a person and a policy",
  (await code(() => db.query(`insert into breakdown_events (org_id, breakdown_id, kind, to_status, actor_id, policy) values ($1,$2,'signal','open',$3,$4)`, [ORG, first.id, ANA, POLICY]))) === "23514");
ok("a signal event is still append-only (BD005)",
  (await code(() => db.query(`delete from breakdown_events where breakdown_id=$1 and kind='signal'`, [first.id]))) === "BD005");
ok("a signal whose facts exceed 4 KB is refused — 0681's cap holds",
  (await code(() => signal({ unit_kind: "truck", vehicle_id: T, opened_from: "chat", signal: { source_kind: "chat_message", source_id: "big", facts: { text: "x".repeat(5000) } } }))) === "23514");

// ── 4. no client may call the door or its helper ─────────────────────────────────────────────────────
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
  ok(`⚠ ${role} cannot call open_breakdown_as_policy`,
    (await asRole(role, `select open_breakdown_as_policy($1::uuid, 'policy:repairs', '{}'::jsonb)`, [ORG])) === "42501");
for (const role of ["anon", "authenticated", "service_role"])
  ok(`${role} cannot call the helper breakdown_record_signal directly — only the door writes a signal`,
    (await asRole(role, `select breakdown_record_signal($1::uuid, $2::uuid, 'open', 'policy:repairs', 'dvir', 'dvir', 'z', '{}'::jsonb)`, [ORG, first.id])) === "42501");

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
