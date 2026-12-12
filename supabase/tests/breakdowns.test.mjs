// Silvicom 360 — breakdowns (migration 0681, REPAIR-SEARCH-PLAN RS5a, D-IRS2).
//
// What the database promises before any route is written against it: one open case per unit (a second
// "Report breakdown" lands on the first); a case moves only through act_on_breakdown, versioned and in a
// legal order, with every act an append-only event naming its person; no case or shop of another tenant
// can be named; a closed case is closed; no payload holds more than 4 KB; no browser can touch any of it.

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
const sqlstate = async (q, p = []) => {
  try { await db.query(q, p); return null; } catch (e) { return e.code ?? String(e.message); }
};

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
const TRUCK = (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,'1234',150) returning id`, [ORG])).id;
const TRUCK2 = (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,'1235',150) returning id`, [ORG])).id;
const TRAILER = (await one(`insert into trailers (org_id, unit_number) values ($1,'T-9') returning id`, [ORG])).id;
const THEIR_TRUCK = (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,'9999',150) returning id`, [OTHER])).id;
const FOLLOW = (await one(`insert into follow_ups (org_id, rule_key, category, severity, subject_kind, subject_samsara_id, first_at, last_at)
  values ($1,'lamp_stop','maintenance','urgent','truck','281474976710655',now(),now()) returning id`, [ORG])).id;
const SHOP = (await one(`insert into repair_shops (org_id, display_name) values ($1,'KNI Truck Repair') returning id`, [ORG])).id;
const THEIR_SHOP = (await one(`insert into repair_shops (org_id, display_name) values ($1,'Elsewhere') returning id`, [OTHER])).id;

const open = async (input, org = ORG, actor = ANA) =>
  (await db.query(`select open_breakdown($1::uuid, $2::uuid, $3::jsonb) as r`, [org, actor, JSON.stringify(input)])).rows[0].r;
const act = async (id, version, action, payload = {}, org = ORG, actor = ANA) =>
  (await db.query(`select act_on_breakdown($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb) as r`, [org, actor, id, version, action, JSON.stringify(payload)])).rows[0].r;
const code = async (fn) => { try { await fn(); return null; } catch (e) { return e.code ?? String(e.message); } };

// ── 1. both tables are deny-all ────────────────────────────────────────────────────────────────
for (const t of ["breakdowns", "breakdown_events"]) {
  const meta = await one(`select c.relrowsecurity rls, (select count(*)::int from pg_policies p where p.tablename=c.relname) policies from pg_class c where c.relname=$1`, [t]);
  ok(`${t}: row level security on with no client policy — the API is the only reader`, meta?.rls === true && meta?.policies === 0);
}

// ── 2. opening ─────────────────────────────────────────────────────────────────────────────────
const first = await open({ unit_kind: "truck", vehicle_id: TRUCK, opened_from: "follow_up", follow_up_id: FOLLOW });
ok("a breakdown opens for a truck, from its follow-up", first.created === true);
const again = await open({ unit_kind: "truck", vehicle_id: TRUCK, opened_from: "unit_page" });
ok("⚠ opening again for the same truck lands on the open case — never a duplicate", again.created === false && again.id === first.id);
ok("the open is recorded with its person and where it came from",
  (await one(`select count(*)::int n from breakdown_events where breakdown_id=$1 and kind='opened' and actor_id=$2 and payload->>'follow_up_id'=$3`, [first.id, ANA, FOLLOW])).n === 1);
ok("a trailer opens its own case", (await open({ unit_kind: "trailer", trailer_id: TRAILER })).created === true);
ok("⚠ another organization's truck is refused (BD001) — the tenant is the parameter",
  (await code(() => open({ unit_kind: "truck", vehicle_id: THEIR_TRUCK }))) === "BD001");
ok("a breakdown with no person is refused", (await code(() => open({ unit_kind: "truck", vehicle_id: TRUCK2 }, ORG, null))) === "BD004");
ok("the schema refuses a truck case that names a trailer",
  (await code(() => db.query(`insert into breakdowns (org_id, unit_kind, vehicle_id, trailer_id, opened_from) values ($1,'truck',$2,$3,'list')`, [ORG, TRUCK2, TRAILER]))) === "23514");
ok("the schema refuses 'from a follow-up' without the follow-up",
  (await code(() => db.query(`insert into breakdowns (org_id, unit_kind, vehicle_id, opened_from) values ($1,'truck',$2,'follow_up')`, [ORG, TRUCK2]))) === "23514");

// ── 3. acting: version, status, payload ────────────────────────────────────────────────────────
let v = 1;
const located = await act(first.id, v, "located", { lat: 41.52, lng: -88.08, source: "samsara_stored", at: "2026-11-30T20:00:00Z" });
ok("locating moves the version, not the status", located.version === 2 && located.status === "open");
v = located.version;
ok("⚠ a stale version is refused (BD002) — a second screen cannot overwrite the first",
  (await code(() => act(first.id, 1, "note", { note: "x" }))) === "BD002");
ok("a location without its source is refused", (await code(() => act(first.id, v, "located", { lat: 41, lng: -88 }))) === "BD004");
const described = await act(first.id, v, "described", { chips: ["brakes"], can_move: false, loaded: true, hazmat: false, reefer_running: true, note: "air leak" });
v = described.version;
const row = await one(`select problem_chips, can_move, loaded, reefer_running, problem_note, origin_source from breakdowns where id=$1`, [first.id]);
ok("the problem and the two questions are kept as answered",
  JSON.stringify(row.problem_chips) === '["brakes"]' && row.can_move === false && row.loaded === true && row.reefer_running === true && row.problem_note === "air leak" && row.origin_source === "samsara_stored", JSON.stringify(row));
ok("sending to the driver before a shop is chosen is refused (BD003)", (await code(() => act(first.id, v, "sent_to_driver", { channel: "copied" }))) === "BD003");
ok("⚠ choosing another organization's shop is refused (BD001)", (await code(() => act(first.id, v, "chosen", { shop_id: THEIR_SHOP }))) === "BD001");
const called = await act(first.id, v, "called", { shop_id: SHOP, result: "can_do" });
v = called.version;
const chosen = await act(first.id, v, "chosen", { shop_id: SHOP, rank: 1, reasons: ["used_before"] });
ok("choosing a shop moves the case to shop_chosen", chosen.status === "shop_chosen");
v = chosen.version;
const sent = await act(first.id, v, "sent_to_driver", { channel: "copied" });
ok("sending moves it to driver_sent", sent.status === "driver_sent");
v = sent.version;
ok("linking a work order needs its id", (await code(() => act(first.id, v, "linked_work_order", {}))) === "BD004");
const linked = await act(first.id, v, "linked_work_order", { work_order_id: "dAP6VYUL" });
ok("linking the FleetPal work order moves it to in_repair", linked.status === "in_repair");
v = linked.version;
ok("closing needs a reason", (await code(() => act(first.id, v, "closed", {}))) === "BD004");
const closed = await act(first.id, v, "closed", { reason: "repaired_in_shop" });
const c = await one(`select status, close_reason, closed_by, closed_at is not null closed from breakdowns where id=$1`, [first.id]);
ok("closing records the reason, the person and the time in one step", closed.status === "closed" && c.close_reason === "repaired_in_shop" && c.closed_by === ANA && c.closed);
ok("a closed case takes no further act (BD003)", (await code(() => act(first.id, closed.version, "note", { note: "x" }))) === "BD003");
ok("after closing, the truck can open a new case", (await open({ unit_kind: "truck", vehicle_id: TRUCK })).created === true);
const kinds = (await db.query(`select kind from breakdown_events where breakdown_id=$1 order by created_at, id`, [first.id])).rows.map((r) => r.kind);
ok("every accepted act is exactly one event — the refused ones left none",
  kinds.length === 8 && ["opened", "located", "described", "called", "chosen", "sent_to_driver", "linked_work_order", "closed"].every((k) => kinds.includes(k)), JSON.stringify(kinds));

// ── 4. events are evidence ─────────────────────────────────────────────────────────────────────
const ev = (await one(`select id from breakdown_events where breakdown_id=$1 limit 1`, [first.id])).id;
ok("⚠ an event cannot be edited — not even by the service role", (await code(() => db.query(`update breakdown_events set kind='note' where id=$1`, [ev]))) === "BD005");
ok("⚠ an event cannot be deleted", (await code(() => db.query(`delete from breakdown_events where id=$1`, [ev]))) === "BD005");
const big = await open({ unit_kind: "truck", vehicle_id: TRUCK2 });
ok("⚠ a payload over 4 KB is refused — a pasted result page does not fit (D-IRS4)",
  (await code(() => act(big.id, 1, "note", { note: "x".repeat(5000) }))) === "23514");
ok("forbid_org_change guards breakdowns", (await code(() => db.query(`update breakdowns set org_id=$1 where id=$2`, [OTHER, first.id]))) !== null);

// ── 5. no client may call either function or read either table ────────────────────────────────
async function asClient(role, sql, params = []) {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}`);
    const res = await db.query(sql, params);
    await db.exec("rollback");
    return { rows: res.rows, error: null };
  } catch (e) {
    await db.exec("rollback");
    return { rows: [], error: e.code ?? String(e.message) };
  }
}
for (const role of ["anon", "authenticated"]) {
  ok(`⚠ ${role} cannot call open_breakdown`, (await asClient(role, `select open_breakdown($1::uuid, $2::uuid, '{}'::jsonb)`, [ORG, ANA])).error === "42501");
  ok(`⚠ ${role} cannot call act_on_breakdown`, (await asClient(role, `select act_on_breakdown($1::uuid, $2::uuid, $3::uuid, 1, 'note', '{}'::jsonb)`, [ORG, ANA, first.id])).error === "42501");
  for (const t of ["breakdowns", "breakdown_events"]) {
    const r = await asClient(role, `select count(*)::int n from ${t}`);
    ok(`${role} reads nothing from ${t}`, r.error === null && r.rows[0]?.n === 0, JSON.stringify(r));
  }
}

// RS5b: the API's lists (`packages/shared/src/roadRepair/breakdownContract.ts`) are 0681's — a drift fails here.
{
  const shared = read("../packages/shared/src/roadRepair/breakdownContract.ts");
  const listOf = (name) => {
    const start = shared.indexOf(`${name} = [`) + name.length + 4;
    return shared.slice(start, shared.indexOf("]", start)).split(",").map((v) => v.trim().replace(/"/g, "")).filter(Boolean).sort();
  };
  const checkValues = async (table, column) => {
    const def = (await db.query(
      `select pg_get_constraintdef(c.oid) d from pg_constraint c join pg_class t on t.oid = c.conrelid
        where t.relname = $1 and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%' || $2 || '%' || 'ANY%'
        order by (c.conname = $1 || '_' || $2 || '_check') desc`, [table, column])).rows[0]?.d ?? ""; // 0740: the column's own CHECK first
    return [...def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).sort();
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const statuses = await checkValues("breakdowns", "status");
  ok("BREAKDOWN_STATUSES is 0681's status CHECK", statuses.length > 0 && same(listOf("BREAKDOWN_STATUSES"), statuses), JSON.stringify(statuses));
  const reasons = await checkValues("breakdowns", "close_reason");
  ok("BREAKDOWN_CLOSE_REASONS is 0681's close_reason CHECK", reasons.length > 0 && same(listOf("BREAKDOWN_CLOSE_REASONS"), reasons), JSON.stringify(reasons));
  // 0740 (RW-R1): `signal` is a detector's event, never a person's act. 0753 (RW-R3): the `issue_*` kinds have their own
  // doors (propose / approve / record_breakdown_issue), so they are not `act_on_breakdown` actions either; nor is 0772's
  // `linked_repair_work_order`, written only by `link_breakdown_repair_work_order` when a person approves the order;
  // nor 0774's `reopened` and `repeat_of` (RW-R5), written only by the road worker's policy doors
  // (`reopen_breakdown_as_policy`, `link_breakdown_repeat_as_policy`) — a person reopens by opening a new case.
  const POLICY_ONLY = ["linked_repair_work_order", "reopened", "repeat_of"];
  const kinds = (await checkValues("breakdown_events", "kind")).filter((k) => k !== "opened" && k !== "signal" && !k.startsWith("issue_") && !POLICY_ONLY.includes(k));
  ok("BREAKDOWN_ACTIONS is breakdown_events' kinds less `opened`, `signal` (0740), the issue doors' kinds (0753), 0772's link and 0774's policy kinds", kinds.length > 0 && same(listOf("BREAKDOWN_ACTIONS"), kinds), JSON.stringify(kinds));
  // 0740 (RW-R1): the detectors' origins are no office's to pick — read from their own CHECK, not restated.
  const detectorDef = (await db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'breakdowns_detector_origin_is_policy'`)).rows[0]?.d ?? "";
  const detector = [...detectorDef.slice(0, detectorDef.indexOf("opened_by_policy")).matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]);
  const origins = (await checkValues("breakdowns", "opened_from")).filter((o) => o !== "driver_app" && !detector.includes(o));
  ok("OFFICE_BREAKDOWN_ORIGINS is opened_from less `driver_app` and the detectors' origins (0740)", origins.length > 0 && same(listOf("OFFICE_BREAKDOWN_ORIGINS"), origins), JSON.stringify(origins));
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
