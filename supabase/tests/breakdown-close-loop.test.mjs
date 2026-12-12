// Silvicom 360 — the road worker's closing loop (migration 0774, REPAIR-WORKER-PLAN RW-R5; MAIN's board orders-v 15
// and v16, D-RW80–D-RW82).
//
// The database promises before any caller merges: a policy closes a case `repaired_in_shop` only once a 360 order
// drafted for THAT case is completed, and only a case that went to a shop; it reopens only a case closed as repaired,
// with a reason, while the unit has no other case open; it names a repeat only between two cases of the same unit, the
// prior one a repair closed in the last 30 days, once per pair, never moving status or version. Each act names its
// policy and no person. Only the service role reaches the doors.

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
const row = async (id) => one(`select status, version, chosen_shop_id from breakdowns where id=$1`, [id]);
const ver = async (id) => (await row(id)).version;
const choose = async (id, version, shop, why = "Used before for this; 4 miles.", o = {}) =>
  (await db.query(`select choose_breakdown_shop_as_policy($1::uuid, $2, $3::uuid, $4::uuid, $5, $6::uuid, $7) as r`,
    [o.org ?? ORG, o.policy ?? POLICY, o.run === undefined ? RUN : o.run, id, version, shop, why])).rows[0].r;
const send = async (id, version, o = {}) =>
  (await db.query(`select send_breakdown_driver_as_policy($1::uuid, $2, $3::uuid, $4::uuid, $5) as r`,
    [o.org ?? ORG, o.policy ?? POLICY, o.run === undefined ? RUN : o.run, id, version])).rows[0].r;
const shopOf = async (o = {}) =>
  (await one(`insert into repair_shops (org_id, display_name, fleetpal_location_id, blocked, blocked_reason, fleetpal_archived_at) values ($1,$2,$3,$4,$5,$6) returning id`,
    [o.org ?? ORG, o.name ?? "Shop", o.store === undefined ? `fp-${Math.random().toString(36).slice(2)}` : o.store, o.blocked ?? false, o.blocked ? "Overcharged twice" : null, o.archived ?? null])).id;
const storeOf = async (shop) => (await one(`select fleetpal_location_id from repair_shops where id=$1`, [shop])).fleetpal_location_id;
// A 360 work order for the case, as lane W's doors leave it (0737): approved, or completed in FleetPal (closed_at set).
const orderFor = async (id, vehicle, store, status = "completed") => {
  const done = status === "completed";
  return (await one(`insert into repair_work_orders (org_id, unit_kind, vehicle_id, work_place, fleetpal_vendor_location_id, source, breakdown_id,
      drafted_by_kind, drafted_by_run, status, approved_by, approved_at, approved_amount, fleetpal_work_order_id, closed_at)
    values ($1,'truck',$2,'vendor',$3,'case',$4,'run',$5,$6,$7,now(),400,$8,$9) returning id`,
    [ORG, vehicle, store, id, RUN, status, ANA, done ? `fp-wo-${Math.random().toString(36).slice(2)}` : null, done ? new Date().toISOString() : null])).id;
};
const act = async (id, version, action, payload) =>
  (await db.query(`select act_on_breakdown($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb) as r`, [ORG, ANA, id, version, action, JSON.stringify(payload)])).rows[0].r;
const events = async (id) => (await db.query(`select kind, actor_id, policy, payload from breakdown_events where breakdown_id=$1 order by created_at, id`, [id])).rows;


const closeDone = async (id, version, order, o = {}) =>
  (await db.query(`select close_breakdown_on_completed_order_as_policy($1::uuid, $2, $3::uuid, $4::uuid, $5, $6::uuid) as r`,
    [o.org ?? ORG, o.policy ?? POLICY, o.run === undefined ? RUN : o.run, id, version, order])).rows[0].r;
const reopen = async (id, version, why = "Driver says the lamp is back on.", o = {}) =>
  (await db.query(`select reopen_breakdown_as_policy($1::uuid, $2, $3::uuid, $4::uuid, $5, $6) as r`,
    [o.org ?? ORG, o.policy ?? POLICY, o.run === undefined ? RUN : o.run, id, version, why])).rows[0].r;
const repeat = async (id, prior, system = "017", o = {}) =>
  (await db.query(`select link_breakdown_repeat_as_policy($1::uuid, $2, $3::uuid, $4::uuid, $5) as r`,
    [o.org ?? ORG, o.policy ?? POLICY, id, prior, system])).rows[0].r;
const full = async (id) => one(`select status, version, close_reason, closed_at, chosen_shop_id from breakdowns where id=$1`, [id]);
const SHOP = await shopOf();
// A case that went to a shop: opened, shop chosen; `send` moves it on to driver_sent once an order is approved.
const atShop = async (n) => { const T = await truck(n); const t = await open(T); await choose(t.id, await ver(t.id), SHOP); return [T, t]; };

// ── 1. close on completion (slice 1) ───────────────────────────────────────────────────────────────────
const [A, a] = await atShop("7401");
const AORDER = await orderFor(a.id, A, await storeOf(SHOP));
const va = await ver(a.id);
const closed = await closeDone(a.id, va, AORDER);
const ar = await full(a.id);
ok("a completed order for the case closes it repaired_in_shop; the version moves", closed.status === "closed" && closed.version === va + 1 && ar.status === "closed" && ar.close_reason === "repaired_in_shop" && ar.closed_at !== null, JSON.stringify({ closed, ar }));
const aev = (await events(a.id)).at(-1);
ok("⚠ the closed event names its policy, run and order, and no person",
  aev.kind === "closed" && aev.policy === POLICY && aev.actor_id === null && aev.payload.reason === "repaired_in_shop" && aev.payload.run_id === RUN && aev.payload.repair_work_order_id === AORDER, JSON.stringify(aev));
ok("a second close is refused (BD003: already closed)", (await code(async () => closeDone(a.id, await ver(a.id), AORDER))) === "BD003");

const [B, b] = await atShop("7402");
await orderFor(b.id, B, await storeOf(SHOP));
const [, b2] = await atShop("7412");
ok("⚠ an order completed for ANOTHER case closes nothing (BD001)", (await code(async () => closeDone(b2.id, await ver(b2.id), AORDER))) === "BD001");
ok("… and that case stays at the shop", (await row(b2.id)).status === "shop_chosen");
const [C, c] = await atShop("7403");
const CORDER = await orderFor(c.id, C, await storeOf(SHOP), "approved");
ok("⚠ an approved order not yet completed is refused (BD003)", (await code(async () => closeDone(c.id, await ver(c.id), CORDER))) === "BD003");
ok("… and the case stays at the shop", (await row(c.id)).status === "shop_chosen");
const D = await truck("7404");
const d = await open(D);
const DORDER = await orderFor(d.id, D, await storeOf(SHOP));
ok("⚠ an open case (no shop) is refused even with a completed order (BD003)", (await code(async () => closeDone(d.id, await ver(d.id), DORDER))) === "BD003");
const [E, e] = await atShop("7405");
const EORDER = await orderFor(e.id, E, await storeOf(SHOP));
ok("a stale version is refused (BD002)", (await code(async () => closeDone(e.id, (await ver(e.id)) - 1, EORDER))) === "BD002");
const OLD_RUN = (await one(`insert into ops_playbook_runs (org_id, playbook_key, playbook_version, subject_kind, subject_id, created_at) values ($1,'repairs',1,'breakdown','x', now() - interval '1 hour') returning id`, [ORG])).id;
// A second source on the same unit lands on its case that is not closed (0740), as a `signal` event.
await open(E, "w-late");
ok("(setup) the late source landed on the case at the shop as a signal", (await events(e.id)).some((x) => x.kind === "signal"));
ok("⚠ a case that took a new signal after the run started is refused (BD002)", (await code(async () => closeDone(e.id, await ver(e.id), EORDER, { run: OLD_RUN }))) === "BD002");
// The newer signal starts a new run (the run starter's source is the case at its `updated_at`): that run may close.
await new Promise((r) => setTimeout(r, 5));
const NEW_RUN = await runOf();
ok("a run started after the newest signal closes it", (await closeDone(e.id, await ver(e.id), EORDER, { run: NEW_RUN })).status === "closed");

// ── 2. reopen on the driver's "not fixed" (slice 2) ───────────────────────────────────────────────────────
const vra = await ver(a.id);
const re = await reopen(a.id, vra);
const rr = await full(a.id);
ok("a case closed as repaired reopens: open, close cleared, version moves, the shop kept",
  re.status === "open" && re.version === vra + 1 && rr.status === "open" && rr.close_reason === null && rr.closed_at === null && rr.chosen_shop_id === SHOP, JSON.stringify({ re, rr }));
const rev = (await events(a.id)).at(-1);
ok("⚠ the reopened event names its policy, run, reason and the close it undid, and no person",
  rev.kind === "reopened" && rev.policy === POLICY && rev.actor_id === null && rev.payload.run_id === RUN && rev.payload.undid === "repaired_in_shop" && rev.payload.why === "Driver says the lamp is back on.", JSON.stringify(rev));
ok("an open case is refused (BD003)", (await code(async () => reopen(a.id, await ver(a.id)))) === "BD003");

const F = await truck("7406");
const f = await open(F);
await act(f.id, await ver(f.id), "closed", { reason: "not_needed" });
ok("⚠ a case closed not_needed is no repair to doubt: refused (BD003)", (await code(async () => reopen(f.id, await ver(f.id)))) === "BD003");
ok("⚠ no reason: refused (BD004)", (await code(async () => reopen(e.id, await ver(e.id), "  "))) === "BD004");
ok("a reason over 400 characters is refused (BD004)", (await code(async () => reopen(e.id, await ver(e.id), "x".repeat(401)))) === "BD004");
const enew = await open(E, "w-new-onset");
ok("⚠ the unit has another case open since: refused (BD003) — the problem lives there now", (await code(async () => reopen(e.id, await ver(e.id)))) === "BD003");
ok("… and the closed case stays closed", (await row(e.id)).status === "closed");
ok("a stale version is refused (BD002)", (await code(async () => reopen(e.id, (await ver(e.id)) - 1))) === "BD002");

// ── 3. a repeat names the repair before it (slice 3, D-RW81) ─────────────────────────────────────────────
const linkedNew = await repeat(enew.id, e.id, "017");
ok("a new case on the same unit names the repair closed before it, with its VMRS system", linkedNew.linked === true, JSON.stringify(linkedNew));
const pev = (await events(enew.id)).at(-1);
ok("⚠ the repeat_of event names the prior case, the system and the policy; status and version do not move",
  pev.kind === "repeat_of" && pev.policy === POLICY && pev.actor_id === null && pev.payload.prior_breakdown_id === e.id && pev.payload.vmrs_system === "017", JSON.stringify(pev));
const venew = await ver(enew.id);
ok("⚠ the link moved neither status nor version", venew === 1 && (await row(enew.id)).status === "open", JSON.stringify(await row(enew.id)));
ok("a retried link writes nothing and says so", (await repeat(enew.id, e.id, "017")).linked === false && (await events(enew.id)).filter((x) => x.kind === "repeat_of").length === 1 && (await ver(enew.id)) === venew);
// An unmapped signal links on the unit alone: a fresh pair, system null, kept off the payload.
const K = await truck("7410");
const [, kOld] = await (async () => { const t = await open(K, "w-k-old"); return [K, t]; })();
const KORDER = await orderFor(kOld.id, K, await storeOf(SHOP));
await choose(kOld.id, await ver(kOld.id), SHOP);
await closeDone(kOld.id, await ver(kOld.id), KORDER);
const kNew = await open(K, "w-k-new");
ok("an unmapped signal links on the unit alone (system null)", (await repeat(kNew.id, kOld.id, null)).linked === true && !("vmrs_system" in (await events(kNew.id)).at(-1).payload));
const G = await truck("7407");
const g = await open(G);
ok("⚠ a case of ANOTHER unit: refused (BD003)", (await code(() => repeat(g.id, e.id))) === "BD003");
ok("⚠ a prior case not closed as repaired: refused (BD003)", (await code(() => repeat(g.id, g.id))) === "BD003");
const H = await truck("7408");
const [, hOld] = await (async () => { const t = await open(H, "w-old"); return [H, t]; })();
const HORDER = await orderFor(hOld.id, H, await storeOf(SHOP));
await choose(hOld.id, await ver(hOld.id), SHOP);
await closeDone(hOld.id, await ver(hOld.id), HORDER);
await db.query(`update breakdowns set closed_at = now() - interval '31 days' where id = $1`, [hOld.id]);
const hNew = await open(H, "w-new");
ok("⚠ a repair closed more than 30 days ago: refused (BD003)", (await code(() => repeat(hNew.id, hOld.id))) === "BD003");
ok("a VMRS system that is not three digits is refused (BD004)", (await code(() => repeat(enew.id, e.id, "17"))) === "BD004");
ok("a policy not shaped policy:<playbook> is refused (BD004)", (await code(() => repeat(enew.id, e.id, "017", { policy: "tires" }))) === "BD004");
ok("⚠ another organization naming our cases: refused (BD001)", (await code(() => repeat(enew.id, e.id, "017", { org: OTHER }))) === "BD001");

// ── 4. the caller's shape ───────────────────────────────────────────────────────────────────────────────
const [I, i] = await atShop("7409");
const IORDER = await orderFor(i.id, I, await storeOf(SHOP));
ok("⚠ another organization's run is refused (BD001)", (await code(async () => closeDone(i.id, await ver(i.id), IORDER, { run: THEIR_RUN }))) === "BD001");
ok("a policy not shaped policy:<playbook> is refused (BD004)", (await code(async () => closeDone(i.id, await ver(i.id), IORDER, { policy: "repairs" }))) === "BD004");
ok("a missing run is refused (BD004)", (await code(async () => reopen(a.id, await ver(a.id), "x", { run: null }))) === "BD004");

// ── 5. who may call them ────────────────────────────────────────────────────────────────────────────────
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
for (const role of ["anon", "authenticated"]) {
  ok(`⚠ ${role} cannot close on a completed order`, (await asRole(role, `select close_breakdown_on_completed_order_as_policy($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, 1, $4::uuid)`, [ORG, RUN, i.id, IORDER])) === "42501");
  ok(`⚠ ${role} cannot reopen`, (await asRole(role, `select reopen_breakdown_as_policy($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, 1, 'x')`, [ORG, RUN, i.id])) === "42501");
  ok(`⚠ ${role} cannot link a repeat`, (await asRole(role, `select link_breakdown_repeat_as_policy($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, null)`, [ORG, i.id, i.id])) === "42501");
}
ok("service_role can close on a completed order", (await asRole("service_role", `select close_breakdown_on_completed_order_as_policy($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, $4, $5::uuid)`, [ORG, RUN, i.id, await ver(i.id), IORDER])) === null);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
