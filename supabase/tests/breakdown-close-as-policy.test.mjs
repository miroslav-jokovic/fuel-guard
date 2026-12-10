// Silvicom 360 — the road worker closes a case it judged not a repair (migration 0762, REPAIR-WORKER-PLAN RW-R6;
// MAIN's audit rulings 2026-12-09, lane R R#2).
//
// What the database promises before any caller merges: a policy closes `not_needed` ONLY an open case a policy opened,
// at the version its run decided on, that no person has acted on and with no FleetPal issue waiting; the close is the
// same row change as a person's, names its policy on the `closed` event, and stands against the same source (0746).
// Only the service role reaches the door.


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
await db.query(`insert into memberships (org_id, user_id, role) values ($1,$2,'admin')`, [ORG, ANA]);
const truck = async (n, org = ORG) =>
  (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,$2,150) returning id`, [org, n])).id;
const runOf = async (org = ORG) =>
  (await one(`insert into ops_playbook_runs (org_id, playbook_key, playbook_version, subject_kind, subject_id) values ($1,'repairs',1,'breakdown','x') returning id`, [org])).id;
const POLICY = "policy:repairs";
const RUN = await runOf();
const THEIR_RUN = await runOf(OTHER);

const code = async (fn) => { try { await fn(); return null; } catch (e) { return e.code ?? String(e.message); } };
const signal = (vehicle, src = `w-${vehicle}`) =>
  JSON.stringify({ unit_kind: "truck", vehicle_id: vehicle, opened_from: "stop_lamp", signal: { source_kind: "samsara_warning", source_id: src } });
const open = async (vehicle, src) => (await db.query(`select open_breakdown_as_policy($1::uuid, $2, $3::jsonb) as r`, [ORG, POLICY, signal(vehicle, src)])).rows[0].r;
const row = async (id) => one(`select status, version, close_reason, closed_at, closed_by from breakdowns where id=$1`, [id]);
const ver = async (id) => (await row(id)).version;
const close = async (id, version, why = "The STOP lamp cleared within minutes and no code repeated.", o = {}) =>
  (await db.query(`select close_breakdown_as_policy($1::uuid, $2, $3::uuid, $4::uuid, $5, $6) as r`,
    [o.org ?? ORG, o.policy ?? POLICY, o.run === undefined ? RUN : o.run, id, version, why])).rows[0].r;
const act = async (id, version, action, payload) =>
  (await db.query(`select act_on_breakdown($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb) as r`, [ORG, ANA, id, version, action, JSON.stringify(payload)])).rows[0].r;
const events = async (id) => (await db.query(`select kind, actor_id, policy, payload from breakdown_events where breakdown_id=$1 order by created_at, id`, [id])).rows;

// ── 1. the close: an untouched case a policy opened ─────────────────────────────────────────────────────
const A = await truck("6001");
const a = await open(A);
const v0 = await ver(a.id);
const c = await close(a.id, v0);
const after = await row(a.id);
ok("an untouched policy case closes not_needed and its version moves", c.status === "closed" && c.version === v0 + 1 && after.status === "closed" && after.close_reason === "not_needed" && after.closed_at !== null, JSON.stringify({ c, after }));
ok("closed_by stays null: the policy is named on the event, never a person", after.closed_by === null);
const ev = (await events(a.id)).at(-1);
ok("⚠ the closed event names its policy and run, no person, and keeps the worker's reason",
  ev.kind === "closed" && ev.policy === POLICY && ev.actor_id === null && ev.payload.reason === "not_needed" && ev.payload.run_id === RUN
    && ev.payload.why === "The STOP lamp cleared within minutes and no code repeated.", JSON.stringify(ev));
ok("⚠ the same lamp after the policy's close returns the closed case and writes nothing (0746 holds)",
  JSON.stringify(await open(A)) === JSON.stringify({ id: a.id, created: false, recorded: false }) && (await ver(a.id)) === v0 + 1);
ok("a new source on the unit opens a NEW case", (await open(A, "w-new")).created === true);
ok("a second close of the closed case is refused (BD002 at the old version, BD003 at the new)",
  (await code(() => close(a.id, v0))) === "BD002" && (await code(() => close(a.id, v0 + 1))) === "BD003");

// ── 2. what a policy may NOT close (D-ORC8) ─────────────────────────────────────────────────────────────
const B = await truck("6002");
const b = await open(B);
const vb = await ver(b.id);
const OLD_RUN = (await one(`insert into ops_playbook_runs (org_id, playbook_key, playbook_version, subject_kind, subject_id, created_at) values ($1,'repairs',1,'breakdown','x', now() - interval '1 hour') returning id`, [ORG])).id;
await db.query(`select open_breakdown_as_policy($1::uuid, $2, $3::jsonb)`, [ORG, POLICY, signal(B, "w-second")]);
ok("a signal moves no version (0740) — why the door needs more than the version", (await ver(b.id)) === vb);
ok("⚠ a case that took a new signal after the run started is refused, even at the same version (BD002)", (await code(() => close(b.id, vb, null, { run: OLD_RUN }))) === "BD002");
ok("… and stays open", (await row(b.id)).status === "open");
const NEW_RUN = (await one(`insert into ops_playbook_runs (org_id, playbook_key, playbook_version, subject_kind, subject_id, created_at) values ($1,'repairs',1,'breakdown','x', now() + interval '1 second') returning id`, [ORG])).id;
ok("… and a run started after that signal may close it", (await close(b.id, vb, null, { run: NEW_RUN })).status === "closed");

const C = await truck("6003");
const cc = await open(C);
await act(cc.id, await ver(cc.id), "note", { note: "Driver called, says it pulls left" });
ok("⚠ a case a person has acted on (a note) is refused (BD003)", (await code(async () => close(cc.id, await ver(cc.id)))) === "BD003");
ok("… and stays open", (await row(cc.id)).status === "open");

const D = await truck("6004");
const d = await open(D);
await act(d.id, await ver(d.id), "chosen", { shop_id: (await one(`insert into repair_shops (org_id, display_name) values ($1,'Shop') returning id`, [ORG])).id });
ok("⚠ a case somebody moved on (a shop chosen) is refused (BD003)", (await code(async () => close(d.id, await ver(d.id)))) === "BD003");

const E = await truck("6005");
const e = (await db.query(`select open_breakdown($1::uuid, $2::uuid, $3::jsonb) as r`, [ORG, ANA, JSON.stringify({ unit_kind: "truck", vehicle_id: E, opened_from: "unit_page" })])).rows[0].r;
ok("⚠ a case a person reported is refused (BD003)", (await code(async () => close(e.id, await ver(e.id)))) === "BD003");

const F = await truck("6006");
const f = await open(F);
await db.query(`select propose_breakdown_issue($1::uuid, $2, $3::uuid, $4::uuid, $5, $6::jsonb)`, [ORG, POLICY, RUN, f.id, await ver(f.id),
  JSON.stringify({ name: "Check sensor", description: "", priority: "LOW", component: "fp-comp-1" })]);
ok("⚠ a case with a FleetPal issue waiting for approval is refused (BD003)", (await code(async () => close(f.id, await ver(f.id)))) === "BD003");

// ── 3. the caller's shape ───────────────────────────────────────────────────────────────────────────────
const G = await truck("6007");
const g = await open(G);
ok("⚠ another organization's run is refused (BD001)", (await code(() => close(g.id, 1, null, { run: THEIR_RUN }))) === "BD001");
ok("⚠ our case named under another organization is refused (BD001)", (await code(() => close(g.id, 1, null, { org: OTHER, run: THEIR_RUN }))) === "BD001");
ok("a policy not shaped policy:<playbook> is refused (BD004)", (await code(() => close(g.id, 1, null, { policy: "repairs" }))) === "BD004");
ok("a missing run is refused (BD004)", (await code(() => close(g.id, 1, null, { run: null }))) === "BD004");
ok("a reason over 400 characters is refused (BD004)", (await code(async () => close(g.id, await ver(g.id), "x".repeat(401)))) === "BD004");
ok("no reason is fine, and none is stored", (await close(g.id, await ver(g.id), "  ")).status === "closed" && !("why" in (await events(g.id)).at(-1).payload));

// ── 4. who may call it ──────────────────────────────────────────────────────────────────────────────────
async function asRole(role, sql, params = []) {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}`);
    await db.query(sql, params);
    await db.exec("rollback");
    return null;
  } catch (err) {
    await db.exec("rollback");
    return err.code ?? String(err.message);
  }
}
const H = await truck("6008");
const h = await open(H);
for (const role of ["anon", "authenticated"])
  ok(`⚠ ${role} cannot close as a policy`, (await asRole(role, `select close_breakdown_as_policy($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, 1, null)`, [ORG, RUN, h.id])) === "42501");
ok("service_role can", (await asRole("service_role", `select close_breakdown_as_policy($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, $4, null)`, [ORG, RUN, h.id, await ver(h.id)])) === null);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
