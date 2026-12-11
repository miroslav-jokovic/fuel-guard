// Silvicom 360 — the road worker chooses a shop and, after a person approved the work order, sends the driver
// (migration 0772, REPAIR-WORKER-PLAN RW-R4; MAIN's board orders-v 10, D-RW75–D-RW78).
//
// What the database promises before any caller merges: a policy chooses only on an open case, at the version its run
// decided on, with no person searching or calling, and only one of the org's own unblocked shops with a FleetPal
// store; it sends the driver only from shop_chosen and only once a person approved a 360 work order for the case at
// that shop's store; a PERSON links an approved order to the case (no status change), once per order. Each act names
// its policy or its person. Only the service role reaches the doors.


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
// A 360 work order for the case, as lane W's doors leave it (0737): drafted by the run, then approved by a person.
const orderFor = async (id, vehicle, store, status = "approved") =>
  (await one(`insert into repair_work_orders (org_id, unit_kind, vehicle_id, work_place, fleetpal_vendor_location_id, source, breakdown_id,
      drafted_by_kind, drafted_by_run, status, approved_by, approved_at, approved_amount)
    values ($1,'truck',$2,'vendor',$3,'case',$4,'run',$5,$6,$7,$8,$9) returning id`,
    [ORG, vehicle, store, id, RUN, status, status === "approved" ? ANA : null, status === "approved" ? new Date().toISOString() : null, status === "approved" ? 400 : null])).id;
const act = async (id, version, action, payload) =>
  (await db.query(`select act_on_breakdown($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb) as r`, [ORG, ANA, id, version, action, JSON.stringify(payload)])).rows[0].r;
const events = async (id) => (await db.query(`select kind, actor_id, policy, payload from breakdown_events where breakdown_id=$1 order by created_at, id`, [id])).rows;

// ── 1. choosing: an open case, one of our shops with a FleetPal store ───────────────────────────────────
const SHOP = await shopOf();
const A = await truck("7001");
const a = await open(A);
const v0 = await ver(a.id);
const c = await choose(a.id, v0, SHOP);
const after = await row(a.id);
ok("an open case moves to shop_chosen with the shop, and its version moves", c.status === "shop_chosen" && c.version === v0 + 1 && after.status === "shop_chosen" && after.chosen_shop_id === SHOP, JSON.stringify({ c, after }));
const ev = (await events(a.id)).at(-1);
ok("⚠ the chosen event names its policy and run, no person, the shop, and the worker's reason",
  ev.kind === "chosen" && ev.policy === POLICY && ev.actor_id === null && ev.payload.shop_id === SHOP && ev.payload.run_id === RUN && ev.payload.why === "Used before for this; 4 miles.", JSON.stringify(ev));
ok("⚠ a policy never re-chooses: a chosen case is refused (BD003)", (await code(async () => choose(a.id, await ver(a.id), await shopOf()))) === "BD003");
ok("a stale version is refused (BD002)", (await code(() => choose(a.id, v0, SHOP))) === "BD002");

// ── 2. what a policy may NOT choose (D-ORC8, D-RW77) ────────────────────────────────────────────────────
const B = await truck("7002");
const b = await open(B);
const vb = await ver(b.id);
const OLD_RUN = (await one(`insert into ops_playbook_runs (org_id, playbook_key, playbook_version, subject_kind, subject_id, created_at) values ($1,'repairs',1,'breakdown','x', now() - interval '1 hour') returning id`, [ORG])).id;
await db.query(`select open_breakdown_as_policy($1::uuid, $2, $3::jsonb)`, [ORG, POLICY, signal(B, "w-second")]);
ok("⚠ a case that took a new signal after the run started is refused, even at the same version (BD002)", (await code(() => choose(b.id, vb, SHOP, null, { run: OLD_RUN }))) === "BD002");
ok("… and stays open", (await row(b.id)).status === "open");

for (const [kind, payload] of [["searched", {}], ["called", null]]) {
  const T = await truck(`71${kind.length}`);
  const t = await open(T);
  await act(t.id, await ver(t.id), kind, payload ?? { shop_id: SHOP });
  ok(`⚠ a case a person ${kind} a shop for is refused (BD003)`, (await code(async () => choose(t.id, await ver(t.id), SHOP))) === "BD003");
}
const N = await truck("7003");
const n = await open(N);
await act(n.id, await ver(n.id), "note", { note: "Driver says it pulls left" });
ok("a person's note does not block: it is what the worker decides from", (await choose(n.id, await ver(n.id), SHOP)).status === "shop_chosen");

const P = await truck("7004");
const p = (await db.query(`select open_breakdown($1::uuid, $2::uuid, $3::jsonb) as r`, [ORG, ANA, JSON.stringify({ unit_kind: "truck", vehicle_id: P, opened_from: "unit_page" })])).rows[0].r;
ok("a case a person reported may be chosen for (the driver's report is the worker's input)", (await choose(p.id, await ver(p.id), SHOP)).status === "shop_chosen");

const C = await truck("7005");
const cc = await open(C);
ok("⚠ a shop with no FleetPal store is refused (BD004, D-RW77)", (await code(async () => choose(cc.id, await ver(cc.id), await shopOf({ store: null })))) === "BD004");
ok("⚠ a blocked shop is refused (BD003)", (await code(async () => choose(cc.id, await ver(cc.id), await shopOf({ blocked: true })))) === "BD003");
ok("⚠ a shop archived in FleetPal is refused (BD003)", (await code(async () => choose(cc.id, await ver(cc.id), await shopOf({ archived: new Date().toISOString() })))) === "BD003");
ok("⚠ another organization's shop is refused (BD001)", (await code(async () => choose(cc.id, await ver(cc.id), await shopOf({ org: OTHER })))) === "BD001");
ok("a reason over 400 characters is refused (BD004)", (await code(async () => choose(cc.id, await ver(cc.id), SHOP, "x".repeat(401)))) === "BD004");
ok("… and after all that the case is still open", (await row(cc.id)).status === "open");

// ── 3. sending the driver: only after a person approved an order at the chosen shop (D-RW24, D-RW78) ────
// 0737 keeps one live 360 order per case (`uq_repair_work_orders_live_breakdown`), so each refusal is its own case.
const chosenCase = async (n) => { const T = await truck(n); const t = await open(T); await choose(t.id, await ver(t.id), SHOP); return [T, t]; };
const [, s0] = await chosenCase("7016");
ok("⚠ no work order: refused (BD003)", (await code(async () => send(s0.id, await ver(s0.id)))) === "BD003");
const [S1, s1] = await chosenCase("7026");
await orderFor(s1.id, S1, await storeOf(SHOP), "draft");
ok("⚠ a draft nobody approved: refused (BD003)", (await code(async () => send(s1.id, await ver(s1.id)))) === "BD003");
const [S2, s2] = await chosenCase("7036");
await orderFor(s2.id, S2, "fp-somewhere-else");
ok("⚠ an approved order at ANOTHER store (the approver changed it): refused (BD003)", (await code(async () => send(s2.id, await ver(s2.id)))) === "BD003");
ok("… and the case stays shop_chosen", (await row(s2.id)).status === "shop_chosen");
const [S, s] = await chosenCase("7006");
const ORDER = await orderFor(s.id, S, await storeOf(SHOP));
const vs = await ver(s.id);
const sent = await send(s.id, vs);
ok("an approved order at the chosen shop's store: the case moves to driver_sent", sent.status === "driver_sent" && sent.version === vs + 1 && sent.repairWorkOrderId === ORDER && (await row(s.id)).status === "driver_sent", JSON.stringify(sent));
const sev = (await events(s.id)).at(-1);
ok("⚠ the sent_to_driver event names its policy, run and order, and no person",
  sev.kind === "sent_to_driver" && sev.policy === POLICY && sev.actor_id === null && sev.payload.run_id === RUN && sev.payload.repair_work_order_id === ORDER, JSON.stringify(sev));
ok("a second send is refused (BD003: already driver_sent)", (await code(async () => send(s.id, await ver(s.id)))) === "BD003");
const O = await truck("7007");
const o = await open(O);
await orderFor(o.id, O, await storeOf(SHOP));
ok("⚠ an open case (no shop chosen) is refused even with an approved order (BD003)", (await code(async () => send(o.id, await ver(o.id)))) === "BD003");

// ── 3b. a person links the approved order (BLACK Q8 a): the event that starts the worker's next run ──────
const link = async (id, order, o = {}) =>
  (await db.query(`select link_breakdown_repair_work_order($1::uuid, $2::uuid, $3::uuid, $4::uuid) as r`, [o.org ?? ORG, o.actor === undefined ? ANA : o.actor, id, order])).rows[0].r;
const [L, l] = await chosenCase("7046");
const LORDER = await orderFor(l.id, L, await storeOf(SHOP));
const vl = await ver(l.id);
const linked = await link(l.id, LORDER);
ok("a person links the approved order: the version moves, the status does not", linked.linked === true && linked.version === vl + 1 && linked.status === "shop_chosen" && (await row(l.id)).status === "shop_chosen", JSON.stringify(linked));
const lev = (await events(l.id)).at(-1);
ok("⚠ the event names the person and the 360 order, no policy and no FleetPal id",
  lev.kind === "linked_repair_work_order" && lev.actor_id === ANA && lev.policy === null && lev.payload.repair_work_order_id === LORDER && !("work_order_id" in lev.payload), JSON.stringify(lev));
const again = await link(l.id, LORDER);
ok("a retried link writes nothing and says so", again.linked === false && (await ver(l.id)) === vl + 1 && (await events(l.id)).filter((e) => e.kind === "linked_repair_work_order").length === 1);
ok("… and the worker's next run may then send the driver at the new version", (await send(l.id, await ver(l.id))).status === "driver_sent");
ok("⚠ no person: refused (BD004)", (await code(() => link(l.id, LORDER, { actor: null }))) === "BD004");
const [, lx] = await chosenCase("7056");
ok("⚠ an order drafted for ANOTHER case: refused (BD001)", (await code(() => link(lx.id, LORDER))) === "BD001");
ok("⚠ another organization naming our case: refused (BD001)", (await code(() => link(l.id, LORDER, { org: OTHER }))) === "BD001");
const LC = await truck("7066");
const lc = await open(LC);
const LCORDER = await orderFor(lc.id, LC, await storeOf(SHOP));
await act(lc.id, await ver(lc.id), "closed", { reason: "not_needed" });
ok("⚠ a closed case: refused (BD003)", (await code(() => link(lc.id, LCORDER))) === "BD003");

// ── 4. the caller's shape ───────────────────────────────────────────────────────────────────────────────
const G = await truck("7008");
const g = await open(G);
ok("⚠ another organization's run is refused (BD001)", (await code(() => choose(g.id, 1, SHOP, null, { run: THEIR_RUN }))) === "BD001");
ok("⚠ our case named under another organization is refused (BD001)", (await code(() => choose(g.id, 1, SHOP, null, { org: OTHER, run: THEIR_RUN }))) === "BD001");
ok("a policy not shaped policy:<playbook> is refused (BD004)", (await code(() => choose(g.id, 1, SHOP, null, { policy: "repairs" }))) === "BD004");
ok("a missing run is refused (BD004)", (await code(() => send(g.id, 1, { run: null }))) === "BD004");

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
const H = await truck("7009");
const h = await open(H);
for (const role of ["anon", "authenticated"]) {
  ok(`⚠ ${role} cannot choose as a policy`, (await asRole(role, `select choose_breakdown_shop_as_policy($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, 1, $4::uuid, null)`, [ORG, RUN, h.id, SHOP])) === "42501");
  ok(`⚠ ${role} cannot send as a policy`, (await asRole(role, `select send_breakdown_driver_as_policy($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, 1)`, [ORG, RUN, h.id])) === "42501");
}
for (const role of ["anon", "authenticated"])
  ok(`⚠ ${role} cannot link an order`, (await asRole(role, `select link_breakdown_repair_work_order($1::uuid, $2::uuid, $3::uuid, $4::uuid)`, [ORG, ANA, h.id, h.id])) === "42501");
ok("service_role can choose", (await asRole("service_role", `select choose_breakdown_shop_as_policy($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, $4, $5::uuid, null)`, [ORG, RUN, h.id, await ver(h.id), SHOP])) === null);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
