// Silvicom 360 — the FleetPal repair record (migration 0349, FLEETPAL-INTEGRATION-PLAN F6), and the
// vendor locations a purchase order names (0672, REPAIR-SEARCH-PLAN RS1).
//
// 0334's matrix pinned the ground: the credential, the watermark, the identity resolution. This one
// pins what stands on it — eight staging tables and the nine set-based functions that fill them —
// and it exists for five failures that all look like a successful sweep:
//
//   1. **A RE-RUN DOUBLES THE HISTORY.** The sweep is at-least-once by design (a retried window, a
//      restarted worker, a backfill run twice). If staging were an INSERT, every repeat would add a
//      second copy of a repair, and the per-truck cost this integration exists to produce would be
//      wrong by exactly the number of times anybody re-ran it.
//   2. **A PAYLOAD CHOOSES ITS OWN TENANT.** The rows come from a vendor. If `org_id` were read out
//      of the payload rather than from the parameter, one carrier's repair history could be written
//      into another's by a field nobody looks at.
//   3. **A BROWSER CAN CALL THE INGEST.** Postgres grants EXECUTE to PUBLIC by default, so without
//      the revokes in 0349 anyone holding the anon key could write a carrier's repair record
//      through PostgREST — straight past the deny-all RLS these tables carry.
//   4. **MONEY LOSES A CENT, OR A METER OVERFLOWS.** The five-way split must add up to what the
//      vendor sent, and `odometer` reaches 663,000,000 metres on this fleet — which is why it is
//      bigint and why a float anywhere here would be a slow, plausible lie.
//   5. **A CHILD WITHOUT ITS PARENT IS REFUSED.** It must NOT be: the sweep pages each resource
//      separately, so a job whose work order did not change in this window arrives alone. A foreign
//      key here would turn the ordinary case into a failed sweep (0349's header says so at length),
//      and this matrix is what would fail if somebody "tidied" one in.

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
const USER = (await one(`insert into auth.users (email) values ('shop@silvicom.test') returning id`)).id;

const STAGING = [
  "fleetpal_vendors",
  "fleetpal_shops",
  "fleetpal_work_orders",
  "fleetpal_jobs",
  "fleetpal_job_items",
  "fleetpal_service_history",
  "fleetpal_meters",
  "fleetpal_pm_schedules",
  "fleetpal_pm_intervals",
  // F7's bounded-re-read tier (migration 0350). Same module, same deny-all posture, same ingest
  // shape — so they are asserted here rather than in a second matrix that would re-apply all 350
  // migrations to say the same things.
  "fleetpal_defects",
  "fleetpal_issues",
  "fleetpal_expirations",
  // F9's invoice bridge (migration 0351) — same module, same deny-all posture, same set-based
  // ingest, so likewise asserted here rather than in a third matrix.
  "fleetpal_purchase_orders",
  "fleetpal_po_invoices",
  // The money control's payments and order lines (migration 0424, MAINTENANCE-MONEY-CONTROL C1).
  "fleetpal_po_payments",
  "fleetpal_po_items",
  // Vendor locations (migration 0672, REPAIR-SEARCH-PLAN RS1) — the store a purchase order names.
  "fleetpal_vendor_locations",
];

const stage = (fn, org, rows) => db.query(`select ${fn}($1::uuid, $2::jsonb) as n`, [org, JSON.stringify(rows)]);
const count = async (table, org) =>
  (await one(`select count(*)::int n from ${table} where org_id=$1`, [org])).n;

// ── 1. every table exists, is org-scoped, and is deny-all ──────────────────────────────────────
for (const t of STAGING) {
  const meta = await one(
    `select c.relrowsecurity as rls,
            (select count(*)::int from pg_policies p where p.tablename = c.relname) as policies,
            (select count(*)::int from information_schema.columns col
              where col.table_name = c.relname and col.column_name = 'org_id') as has_org
       from pg_class c where c.relname = $1`,
    [t],
  );
  ok(`${t}: row level security is on with no client policy — deny-all on purpose (D-SEP1)`,
    meta?.rls === true && meta?.policies === 0, JSON.stringify(meta));
  ok(`${t}: carries its own org_id — the API reads with the service role and bypasses RLS`,
    meta?.has_org === 1);
}

// ── 2. the ingest is idempotent on (org_id, fleetpal_id) ───────────────────────────────────────
const WO = [{
  fleetpal_id: "dAP6VYUL", number: 5331, reference_number: "WO-5331", status: "CLOSED",
  priority: "LOW", repair_priority_class: "EMERGENCY", unit_fleetpal_id: "zeabsRcL",
  shop_fleetpal_id: "farh5tje", description: "CHECK TRUCK JUMP START",
  scheduled_start: null, expected_completion: null,
  started: "2026-09-20T17:00:00Z", completed: "2026-09-20T21:30:00Z",
  cancellation_reason: "", vendor_created_at: "2026-09-21T20:36:38Z",
  vendor_updated_at: "2026-09-21T21:30:29Z",
}];

await stage("stage_fleetpal_work_orders", ORG, WO);
const afterFirst = await one(`select id, reference_number, status from fleetpal_work_orders where org_id=$1`, [ORG]);
await stage("stage_fleetpal_work_orders", ORG, WO);
const afterSecond = await one(`select id, reference_number, status from fleetpal_work_orders where org_id=$1`, [ORG]);

ok("⚠ staging the same page twice leaves ONE row — the sweep is at-least-once by design",
  (await count("fleetpal_work_orders", ORG)) === 1);
ok("and it is the SAME row, not a replacement — the primary key a later table might reference is stable",
  afterFirst.id === afterSecond.id);

// A changed field must actually land: an idempotent write that ignored updates would be a sweep
// that never sees a work order close.
await stage("stage_fleetpal_work_orders", ORG, [{ ...WO[0], status: "CANCELED", cancellation_reason: "duplicate" }]);
const changed = await one(`select status, cancellation_reason from fleetpal_work_orders where org_id=$1`, [ORG]);
ok("a re-stage with a changed field updates in place — idempotent is not inert",
  changed.status === "CANCELED" && changed.cancellation_reason === "duplicate");

// ── 3. the tenant comes from the parameter, never from the payload ─────────────────────────────
await stage("stage_fleetpal_work_orders", OTHER, [{ ...WO[0], org_id: ORG }]);
ok("⚠ an `org_id` inside the payload is ignored — the tenant is the parameter",
  (await count("fleetpal_work_orders", OTHER)) === 1 && (await count("fleetpal_work_orders", ORG)) === 1);
ok("so the same vendor id in two carriers is two rows, not a conflict",
  (await one(`select count(distinct org_id)::int n from fleetpal_work_orders where fleetpal_id='dAP6VYUL'`)).n === 2);

ok("and the org of a staged row cannot be moved afterwards (forbid_org_change)",
  (await sqlstate(`update fleetpal_work_orders set org_id=$1 where org_id=$2`, [OTHER, ORG])) !== null);

// ── 4. a child without its parent is accepted — the design, not an oversight ───────────────────
ok("⚠ a job whose work order has never been staged is accepted — the sweep pages resources separately",
  (await sqlstate(
    `select stage_fleetpal_jobs($1::uuid, $2::jsonb)`,
    [ORG, JSON.stringify([{ fleetpal_id: "GjWnqMVH", work_order_fleetpal_id: "NEVER-SEEN", name: "Alternator", total: 512.5 }])],
  )) === null);
ok("and a line item whose job has never been staged, likewise",
  (await sqlstate(
    `select stage_fleetpal_job_items($1::uuid, $2::jsonb)`,
    [ORG, JSON.stringify([{ fleetpal_id: "azZ8CUN8", job_fleetpal_id: "NEVER-SEEN", item_type: "TAX", quantity: 1, price: 33.76, total: 33.76 }])],
  )) === null);

// ── 5. money keeps its cents and a meter does not overflow ─────────────────────────────────────
await stage("stage_fleetpal_service_history", ORG, [{
  fleetpal_id: "SH1", work_order_fleetpal_id: "dAP6VYUL", work_order_reference: "WO-5331",
  unit_fleetpal_id: "zeabsRcL", total: 1808.10, total_parts: 1200.05, total_labor: 500.00,
  total_fees: 50.00, total_tax: 33.76, total_services: 24.29, total_labor_hours: 4.5,
  // 663 million metres is 412,000 miles — the real top of this fleet's odometer range, and the
  // reason this column is bigint. An `integer` would have taken it at 2.1 billion, so the failure
  // would have arrived years later on one truck.
  odometer: 663_000_000, hubometer: 12_000_000, engine_hours: 21000.5, apu_hours: 900.25,
  started: "2026-09-20T17:00:00Z", completed: "2026-09-20T21:30:00Z",
}]);
const sh = await one(
  `select total, total_parts + total_labor + total_fees + total_tax + total_services as split,
          odometer, total_labor_hours
     from fleetpal_service_history where org_id=$1 and fleetpal_id='SH1'`,
  [ORG],
);
ok("the five-way split adds up to the total, to the cent — numeric, never a float (D-FP9)",
  Number(sh.total) === 1808.10 && Number(sh.split) === 1808.10, JSON.stringify(sh));
ok("an odometer of 663,000,000 metres survives — canonical metres, bigint",
  Number(sh.odometer) === 663_000_000);
ok("and labour hours keep their half-hour", Number(sh.total_labor_hours) === 4.5);

// ── 6. a PM schedule and its intervals ─────────────────────────────────────────────────────────
await stage("stage_fleetpal_pm_schedules", ORG, [{
  fleetpal_id: "PM1", unit_fleetpal_id: "zeabsRcL", name: "A Service", auto_create_wo: true,
  last_done: "2026-08-01T00:00:00Z",
}]);
await stage("stage_fleetpal_pm_intervals", ORG, [
  { fleetpal_id: "IV1", pm_schedule_fleetpal_id: "PM1", interval_type: "METER", order_index: 0,
    value_int: 40233600, threshold_int: 1609344, last_done_meter_value: 600000000 },
  { fleetpal_id: "IV2", pm_schedule_fleetpal_id: "PM1", interval_type: "TIME", order_index: 1,
    value_int: 6, value_time_type: "MONTH", threshold_int: 14, threshold_time_type: "DAY" },
]);
const intervals = await db.query(
  `select interval_type, value_int, value_time_type from fleetpal_pm_intervals
    where org_id=$1 and pm_schedule_fleetpal_id='PM1' order by order_index`, [ORG]);
ok("a meter interval keeps its metres and a time interval keeps its COUNT — reading the two the same way is how a truck comes due every six metres",
  Number(intervals.rows[0].value_int) === 40233600 && intervals.rows[0].value_time_type === null &&
  Number(intervals.rows[1].value_int) === 6 && intervals.rows[1].value_time_type === "MONTH");

await stage("stage_fleetpal_pm_intervals", ORG, [
  { fleetpal_id: "IV1", pm_schedule_fleetpal_id: "PM1", interval_type: "METER", order_index: 0,
    value_int: 40233600, threshold_int: 1609344, last_done_meter_value: 640000000 },
]);
ok("re-staging an interval updates it rather than adding a second trigger to the same schedule",
  (await count("fleetpal_pm_intervals", ORG)) === 2 &&
  Number((await one(`select last_done_meter_value v from fleetpal_pm_intervals where org_id=$1 and fleetpal_id='IV1'`, [ORG])).v) === 640000000);

// ── 7. an empty page is a no-op, not an error ──────────────────────────────────────────────────
ok("staging an empty page writes nothing and does not raise — a sweep with no changes is the normal case",
  (await sqlstate(`select stage_fleetpal_meters($1::uuid, '[]'::jsonb)`, [ORG])) === null &&
  (await count("fleetpal_meters", ORG)) === 0);
ok("and a null page is treated the same, rather than reaching jsonb_to_recordset with nothing",
  (await sqlstate(`select stage_fleetpal_meters($1::uuid, null)`, [ORG])) === null);


// ── 9. the bounded-re-read tier (0350, F7) ─────────────────────────────────────────────────────
//
// The failure these guard is the one the tier exists for: a defect that was REPAIRED between two
// sweeps. `is_resolved=false` alone never returns it again, so our copy would show it open for
// ever; the ingest's second half re-reads by detection date to catch exactly that, and the staging
// function has to let the flag flip in place rather than keeping the first answer it saw.

await stage("stage_fleetpal_defects", ORG, [{
  fleetpal_id: "DF1", unit_fleetpal_id: "zeabsRcL", name: "Air leak", severity: "MAJOR",
  component: "013", complaint: "AB", detected_on: "2026-09-01T10:00:00Z", is_resolved: false,
  resolved_on: null, driver_comment: "hissing at the gladhand", repair_note: null,
  dvir_fleetpal_ids: ["DV1", "DV2"],
}]);
ok("a defect's DVIR ids are stored as the opaque array they are — no endpoint resolves them",
  (await one(`select array_length(dvir_fleetpal_ids,1) n from fleetpal_defects where org_id=$1 and fleetpal_id='DF1'`, [ORG])).n === 2);

await stage("stage_fleetpal_defects", ORG, [{
  fleetpal_id: "DF1", unit_fleetpal_id: "zeabsRcL", name: "Air leak", severity: "MAJOR",
  component: "013", complaint: "AB", detected_on: "2026-09-01T10:00:00Z", is_resolved: true,
  resolved_on: "2026-09-20T14:00:00Z", driver_comment: "hissing at the gladhand",
  repair_note: "replaced gladhand seal", dvir_fleetpal_ids: ["DV1", "DV2"],
}]);
const resolved = await one(
  `select is_resolved, resolved_on, repair_note from fleetpal_defects where org_id=$1 and fleetpal_id='DF1'`, [ORG]);
ok("⚠ a defect that resolved between sweeps flips IN PLACE — the whole reason the tier re-reads by detection date",
  resolved.is_resolved === true && resolved.repair_note === "replaced gladhand seal",
  JSON.stringify(resolved));
ok("and it is still one row, not a second copy of the same defect",
  (await count("fleetpal_defects", ORG)) === 1);

await stage("stage_fleetpal_expirations", ORG, [{
  fleetpal_id: "EX1", unit_fleetpal_id: "zeabsRcL", name: "Registration",
  expiration_date: "2026-12-31T00:00:00Z", threshold_value: 30, threshold_type: "DAY",
  alters_unit_status: true, target_status: "roJGhzCu", is_completed: false, status: "PLANNED",
}]);
ok("an expiration keeps the vendor's own derived status rather than one we recomputed",
  (await one(`select status from fleetpal_expirations where org_id=$1 and fleetpal_id='EX1'`, [ORG])).status === "PLANNED");
ok("⚠ and `target_status` is stored as the opaque unit-status id it is — nothing exposes those ids (§2.10.5)",
  (await one(`select target_status from fleetpal_expirations where org_id=$1 and fleetpal_id='EX1'`, [ORG])).target_status === "roJGhzCu");

await stage("stage_fleetpal_issues", ORG, [{
  fleetpal_id: "IS1", unit_fleetpal_id: "zeabsRcL", name: "Vibration at speed",
  priority: "HIGH", status: "OPEN", reported: "2026-09-18T00:00:00Z",
  vendor_created_at: "2026-09-18T00:00:00Z", vendor_updated_at: "2026-09-18T00:00:00Z",
}]);
ok("an issue stages and stays one row across a re-run, like everything else in this collector",
  (await count("fleetpal_issues", ORG)) === 1);

// ── 10. the invoice bridge (0351, F9) ──────────────────────────────────────────────────────────
//
// The coverage ratio D-FP4 binds to every cost figure is computed from these two tables, so the
// failures below are failures of the ratio rather than of a staging table:
//
//   * A COLLAPSED VENDOR PAIR. `payable_to` is null on 81.5% of the live account and the vendor of
//     record is `coalesce(payable_to, vendor_location)` — computed at READ. If the ingest had
//     collapsed it, "the payee is the supplier" and "the payee was never recorded" would be one row
//     and the distinction could never be recovered.
//   * A UNIQUE CONSTRAINT ON THE INVOICE NUMBER. There must not be one. The number is not unique
//     across vendors (the vendor's own documentation says so), and a collision is the fact the
//     bound is made OF — it is counted at read and reported, never rejected at write. A unique
//     index here would turn the honest answer into a failed sweep.
//   * A NEGATED CREDIT. The vendor sends a CREDIT with a POSITIVE amount and the type as the sign.

await stage("stage_fleetpal_purchase_orders", ORG, [
  { fleetpal_id: "htogZmNa", number: 3991, reference_number: "PO-3991", po_type: "WORK_ORDER",
    status: "CLOSED", shop_fleetpal_id: "farh5tje", vendor_location_fleetpal_id: "oe7DPadx",
    payable_to_fleetpal_id: null, work_order_fleetpal_id: "dAP6VYUL", invoices_count: 1,
    total_invoices: 1808.10, payments_count: 0, total_payments: null, total_items: 0 },
  { fleetpal_id: "tT3VgAWx", number: 3990, reference_number: "PO-3990", po_type: "WORK_ORDER",
    status: "CLOSED", shop_fleetpal_id: "farh5tje", vendor_location_fleetpal_id: "BuRxy8Zc",
    payable_to_fleetpal_id: "i2KFJmdU", work_order_fleetpal_id: "xgaLuofk", invoices_count: 1,
    total_invoices: 795.00, payments_count: 0, total_payments: null, total_items: 0 },
]);
const vendorOfRecord = await db.query(
  `select fleetpal_id, coalesce(payable_to_fleetpal_id, vendor_location_fleetpal_id) as vendor,
          payable_to_fleetpal_id is null as payee_unrecorded
     from fleetpal_purchase_orders where org_id=$1 order by fleetpal_id`, [ORG]);
ok("⚠ both vendor columns survive staging, so the read can coalesce them AND still see which it used",
  vendorOfRecord.rows[0].vendor === "oe7DPadx" && vendorOfRecord.rows[0].payee_unrecorded === true &&
  vendorOfRecord.rows[1].vendor === "i2KFJmdU" && vendorOfRecord.rows[1].payee_unrecorded === false,
  JSON.stringify(vendorOfRecord.rows));
ok("⚠ a null `total_payments` stays null rather than becoming a zero nobody asserted (D-FIN10)",
  (await one(`select total_payments from fleetpal_purchase_orders where org_id=$1 and fleetpal_id='htogZmNa'`, [ORG])).total_payments === null);

// ⚠ Staged through `sqlstate` rather than `stage`, because the failure this guards is a CONSTRAINT
// and an uncaught one kills the process before the RESULT line — which `run-tests.mjs` reads as
// "did not execute" rather than as this assertion going red. Proved by adding `unique` to
// `idx_fleetpal_po_invoices_org_number` and watching the whole matrix die at nbtinsert.c:673.
const collided = await sqlstate(`select stage_fleetpal_po_invoices($1::uuid, $2::jsonb)`, [ORG, JSON.stringify([
  { fleetpal_id: "fVN5wBtF", purchase_order_fleetpal_id: "htogZmNa", invoice_type: "STANDARD",
    invoice_number: "WI012764", invoice_date: "2026-09-21T00:00:00Z", amount: 1808.10,
    payable_to_fleetpal_id: null },
  // ⚠ The SAME invoice number from a different purchase order. This is the collision Q9 accepts and
  // the whole reason the ratio is a bound rather than a figure.
  { fleetpal_id: "qtJTjjuX", purchase_order_fleetpal_id: "cSjbGNG7", invoice_type: "STANDARD",
    invoice_number: "WI012764", invoice_date: "2026-08-04T00:00:00Z", amount: 802.01,
    payable_to_fleetpal_id: null },
])]);
ok("⚠ two invoices may share a number — it is NOT unique across vendors, and a constraint here would fail the sweep over the fact the bound is made of",
  collided === null &&
  (await one(`select count(*)::int n from fleetpal_po_invoices where org_id=$1 and invoice_number='WI012764'`, [ORG])).n === 2,
  String(collided));

// The credit is staged in its OWN call rather than riding the batch above. A batch is atomic, so
// one rolled-back page would take every later assertion's data with it and they would die reading
// `undefined` instead of reporting — which is what the unique-index mutation did on the first
// version of this block, and a matrix that cannot reach its RESULT line reads as "did not execute".
await stage("stage_fleetpal_po_invoices", ORG, [
  { fleetpal_id: "CR001", purchase_order_fleetpal_id: "htogZmNa", invoice_type: "CREDIT",
    invoice_number: "WI012764-C", invoice_date: "2026-09-22T00:00:00Z", amount: 250.50,
    payable_to_fleetpal_id: null },
]);
const credit = await one(`select amount, invoice_type from fleetpal_po_invoices where org_id=$1 and fleetpal_id='CR001'`, [ORG]);
ok("⚠ a CREDIT keeps its POSITIVE amount and says so in its type — the sign is the type, and summing without reading it overstates spend by twice every credit note",
  Number(credit?.amount) === 250.50 && credit?.invoice_type === "CREDIT", JSON.stringify(credit));
ok("an invoice whose purchase order has never been staged is accepted, like every other child in this collector",
  (await sqlstate(`select stage_fleetpal_po_invoices($1::uuid, $2::jsonb)`,
    [ORG, JSON.stringify([{ fleetpal_id: "ORPHAN", purchase_order_fleetpal_id: "NEVER-SEEN", invoice_type: "STANDARD", invoice_number: "X1", amount: 1 }])])) === null);

await stage("stage_fleetpal_po_invoices", ORG, [
  { fleetpal_id: "fVN5wBtF", purchase_order_fleetpal_id: "htogZmNa", invoice_type: "STANDARD",
    invoice_number: "WI012764", invoice_date: "2026-09-21T00:00:00Z", amount: 1750.00,
    payable_to_fleetpal_id: null },
]);
const restaged = await one(`select amount from fleetpal_po_invoices where org_id=$1 and fleetpal_id='fVN5wBtF'`, [ORG]);
ok("re-staging a corrected invoice updates it in place — a re-run cannot double the numerator of the ratio",
  Number(restaged?.amount) === 1750.00 &&
  (await one(`select count(*)::int n from fleetpal_po_invoices where org_id=$1 and fleetpal_id='fVN5wBtF'`, [ORG])).n === 1);

// ── 10b. an invoice keeps its third decimal, and the rounded ones are re-read (0425, C1b) ─────────
// The two live invoices with three decimals (2 of 4,095, 2026-10-04), by their real ids. Before 0425
// the column and the recordset were (14,2) and both were stored rounded in production.
await stage("stage_fleetpal_po_invoices", ORG, [
  { fleetpal_id: "cqUW4Msw", purchase_order_fleetpal_id: "PO-C1B", invoice_type: "STANDARD",
    invoice_number: "X101239989:01", invoice_date: "2025-12-31T00:00:00Z", amount: 108.489 },
]);
const invAmount = async (id) =>
  (await one(`select amount::text a from fleetpal_po_invoices where org_id=$1 and fleetpal_id=$2`, [ORG, id]))?.a;
ok("⚠ an invoice amount keeps its third decimal — 108.489, not 108.49 (0425; the control sums to the cent)",
  (await invAmount("cqUW4Msw")) === "108.489", String(await invAmount("cqUW4Msw")));
// The production case: a row already stored rounded is corrected by the next stage of the same id.
await db.query(`update fleetpal_po_invoices set amount = 188.77 where org_id=$1 and fleetpal_id='cqUW4Msw'`, [ORG]);
await stage("stage_fleetpal_po_invoices", ORG, [
  { fleetpal_id: "cqUW4Msw", purchase_order_fleetpal_id: "PO-C1B", invoice_type: "STANDARD",
    invoice_number: "X101239989:01", invoice_date: "2025-12-31T00:00:00Z", amount: 108.489 },
]);
ok("a row stored rounded before 0425 is rewritten with the vendor's three decimals when it is staged again",
  (await invAmount("cqUW4Msw")) === "108.489", String(await invAmount("cqUW4Msw")));

// The re-read itself. 0425 is written to be re-applied safely, so the matrix seeds the positions
// production holds and runs the file again: only `purchase-order-invoices` may lose its watermark.
// A clear that also reset jobs or meters would re-walk 35,121 + 135,631 rows for two cents.
const C1B = MIGRATIONS.find((f) => f.startsWith("0425_"));
await db.query(
  `insert into fleetpal_sync_state (org_id, resource, watermark, window_end) values
     ($1,'purchase-order-invoices','2026-10-03T18:00:38Z',null),
     ($1,'purchase-order-payments','2026-10-03T18:00:00Z',null),
     ($1,'jobs','2026-10-03T17:00:00Z',null),
     ($2,'purchase-order-invoices','2026-10-02T00:00:00Z',null),
     ($1,'defects',null,'2026-10-04T15:37:00Z')`,
  [ORG, OTHER],
);
await db.exec(read(join("migrations", C1B)));
const wm = async (org, resource) =>
  (await one(`select watermark, window_end from fleetpal_sync_state where org_id=$1 and resource=$2`, [org, resource]));
ok("0425 clears the invoice watermark, so the next sweep re-walks every invoice and re-stages the two rounded ones",
  (await wm(ORG, "purchase-order-invoices"))?.watermark === null &&
  (await wm(OTHER, "purchase-order-invoices"))?.watermark === null);
ok("⚠ 0425 leaves every other resource's position alone — no re-walk of jobs, payments or a window",
  (await wm(ORG, "purchase-order-payments"))?.watermark !== null &&
  (await wm(ORG, "jobs"))?.watermark !== null &&
  (await wm(ORG, "defects"))?.window_end !== null);
ok("re-applying 0425 keeps the amounts it widened", (await invAmount("cqUW4Msw")) === "108.489");

// ── 11. payments and order lines (0424, MAINTENANCE-MONEY-CONTROL-PLAN.md C1) ─────────────────────
// Rows shaped from the fixtures recorded 2026-10-04. Each assertion names the measured edge case it
// keeps: a check number's zeros, an empty number that is not null, a payment settling two invoices,
// three decimals, and the $9.1bn amount the vendor really holds.
const PAY = [
  { fleetpal_id: "dqTnnTMB", purchase_order_fleetpal_id: "PO1", payment_number: "009455", paid_on: "2026-07-14",
    amount: 695.65, method: "CHECK", payable_to_fleetpal_id: null, invoice_fleetpal_ids: ["INV1"], notes: "" },
  { fleetpal_id: "sFpCjMoW", purchase_order_fleetpal_id: "PO2", payment_number: "", paid_on: "2026-07-15",
    amount: 511.22, method: "NATIONAL_ACCOUNT", payable_to_fleetpal_id: null, invoice_fleetpal_ids: ["INV2"], notes: "" },
  { fleetpal_id: "XzuQ7qvd", purchase_order_fleetpal_id: "PO3", payment_number: "009360", paid_on: "2026-07-16",
    amount: 150, method: "CHECK", payable_to_fleetpal_id: null, invoice_fleetpal_ids: ["INV3", "INV4"], notes: "" },
  { fleetpal_id: "hWGnsHNn", purchase_order_fleetpal_id: "PO4", payment_number: "1434296225", paid_on: "2026-07-17",
    amount: 150, method: "EFS_CHECK", payable_to_fleetpal_id: null, invoice_fleetpal_ids: [], notes: "" },
  { fleetpal_id: "EK8KY7kv", purchase_order_fleetpal_id: "PO5", payment_number: "", paid_on: "2026-07-18",
    amount: 1384.322, method: "CARD", payable_to_fleetpal_id: null, invoice_fleetpal_ids: ["INV5"], notes: "redacted note" },
];
await stage("stage_fleetpal_po_payments", ORG, PAY);
await stage("stage_fleetpal_po_payments", ORG, PAY);
ok("re-staging the same payments writes no second copy — a re-run cannot double what the control counts",
  (await count("fleetpal_po_payments", ORG)) === PAY.length);
const payRow = async (id) => one(
  `select payment_number, amount::text amount, invoice_fleetpal_ids, method from fleetpal_po_payments where org_id=$1 and fleetpal_id=$2`, [ORG, id]);
ok("⚠ a check number keeps its leading zeros — `009455`, byte-exact (D-MMC2)",
  (await payRow("dqTnnTMB"))?.payment_number === "009455");
ok("⚠ an empty payment number stays '' and is not turned into null — the vendor sent the field (615 of 2,840)",
  (await payRow("sFpCjMoW"))?.payment_number === "");
ok("a payment settling two invoices keeps both ids",
  JSON.stringify((await payRow("XzuQ7qvd"))?.invoice_fleetpal_ids) === JSON.stringify(["INV3", "INV4"]));
ok("a payment settling no invoice stages with an empty list, not a failure (43 of 2,840)",
  JSON.stringify((await payRow("hWGnsHNn"))?.invoice_fleetpal_ids) === "[]");
ok("⚠ a three-decimal amount keeps its third decimal — numeric(14,3), because the control sums to the cent",
  (await payRow("EK8KY7kv"))?.amount === "1384.322", JSON.stringify(await payRow("EK8KY7kv")));
const huge = await sqlstate(`select stage_fleetpal_po_payments($1::uuid, $2::jsonb)`, [ORG, JSON.stringify([
  { fleetpal_id: "5eZEkt7N", payment_number: "", paid_on: "2026-07-27", amount: 9146990499, method: "ON_ACCOUNT", invoice_fleetpal_ids: ["INV6"], notes: "" }])]);
ok("⚠ the $9,146,990,499 payment the live account holds stages as sent — flagging it is the control's job (D-MMC5), not a failed sweep",
  huge === null && (await payRow("5eZEkt7N"))?.amount === "9146990499.000", String(huge));
ok("a null payment method stays null (20 of 2,840)",
  (await sqlstate(`select stage_fleetpal_po_payments($1::uuid, $2::jsonb)`, [ORG, JSON.stringify([
    { fleetpal_id: "MAQn6SN4", payment_number: "", amount: 1129.89, method: null, invoice_fleetpal_ids: ["INV7"], notes: "" }])])) === null &&
  (await payRow("MAQn6SN4"))?.method === null);
await stage("stage_fleetpal_po_payments", OTHER, [{ ...PAY[0] }]);
ok("the payment's tenant is the parameter — the same vendor id under another org is another row",
  (await count("fleetpal_po_payments", OTHER)) === 1 && (await count("fleetpal_po_payments", ORG)) === PAY.length + 2);

const ITEMS = [
  { fleetpal_id: "vMQkEkzv", purchase_order_fleetpal_id: "PO1", item_type: "PART", description: "BRAKE CHAMBER",
    part_fleetpal_id: "P1", part_number: "3030", universal_product_code: "", manufacturer_fleetpal_id: null,
    manufacturer_part_number: "", component_fleetpal_id: "hovDtcRc", unit_of_measure: "ea",
    quantity: 2, price: 41.125, total: 82.25 },
  { fleetpal_id: "vRmcxxJ9", purchase_order_fleetpal_id: "PO1", item_type: "FEE", description: "SHIPPING",
    part_fleetpal_id: null, part_number: null, universal_product_code: null, manufacturer_fleetpal_id: null,
    manufacturer_part_number: "", component_fleetpal_id: null, unit_of_measure: null,
    quantity: 1, price: 12.5, total: 12.5 },
];
await stage("stage_fleetpal_po_items", ORG, ITEMS);
await stage("stage_fleetpal_po_items", ORG, ITEMS);
ok("re-staging the same order lines writes no second copy", (await count("fleetpal_po_items", ORG)) === ITEMS.length);
const part = await one(`select price::text price, item_type, component_fleetpal_id from fleetpal_po_items where org_id=$1 and fleetpal_id='vMQkEkzv'`, [ORG]);
ok("⚠ a three-decimal price keeps its third decimal (64 of 2,106 prices)",
  part?.price === "41.125" && part?.item_type === "PART" && part?.component_fleetpal_id === "hovDtcRc", JSON.stringify(part));
const fee = await one(`select part_fleetpal_id, part_number, component_fleetpal_id from fleetpal_po_items where org_id=$1 and fleetpal_id='vRmcxxJ9'`, [ORG]);
ok("a FEE line with no part and no component stages with those columns null",
  fee?.part_fleetpal_id === null && fee?.part_number === null && fee?.component_fleetpal_id === null);
ok("forbid_org_change guards the payments table like every other fleetpal_* table",
  (await sqlstate(`update fleetpal_po_payments set org_id=$1 where org_id=$2 and fleetpal_id='dqTnnTMB'`, [OTHER, ORG])) !== null);

// ── 12. vendor LOCATIONS (0672, REPAIR-SEARCH-PLAN RS1, D-IRS1) ─────────────────────────────────
// The store a purchase order names. The owner's ruling (Q-IRS3) keeps a repair shop's phone, street
// and website and nothing more, and only for a store that does repairs; the schema holds it to that.
const LOC = {
  fleetpal_id: "LovGulf1", vendor_fleetpal_id: "Vlove001", name: "Love's 0595 Gulfport",
  kinds: ["REPAIR_SERVICES", "PARTS_SUPPLY"], phone: " (228) 555-0100 ", address: "9351 Canal Rd",
  address_2: "", website: "https://www.loves.com", city: "Gulfport", state: "MS", zip_code: "39503",
  country: "USA", archived_at: null, vendor_created_at: "2025-01-02T10:00:00Z",
  vendor_updated_at: "2026-11-20T10:00:00Z",
};
const PARTS_ONLY = {
  ...LOC, fleetpal_id: "FpPart01", vendor_fleetpal_id: "Vparts01", name: "FleetPride Chicago",
  kinds: ["PARTS_SUPPLY"], phone: "773-555-0101", address: "1 Parts Way", website: "https://parts.example",
  city: "Chicago", state: "IL", zip_code: "60601",
};
await stage("stage_fleetpal_vendor_locations", ORG, [LOC, PARTS_ONLY]);
await stage("stage_fleetpal_vendor_locations", ORG, [LOC, PARTS_ONLY]);
ok("⚠ re-staging the same stores leaves one row each — the sweep is at-least-once",
  (await count("fleetpal_vendor_locations", ORG)) === 2);

const repairStore = await one(`select phone, address, address_2, website, city, kinds from fleetpal_vendor_locations where org_id=$1 and fleetpal_id='LovGulf1'`, [ORG]);
ok("a repair store keeps its business phone, street and website (D-IRS1) — trimmed, a blank second line is null",
  repairStore?.phone === "(228) 555-0100" && repairStore?.address === "9351 Canal Rd" &&
  repairStore?.address_2 === null && repairStore?.website === "https://www.loves.com" &&
  repairStore?.city === "Gulfport", JSON.stringify(repairStore));

const partsStore = await one(`select phone, address, website, city, state from fleetpal_vendor_locations where org_id=$1 and fleetpal_id='FpPart01'`, [ORG]);
ok("⚠ a parts-only store keeps its name and town but NOT its phone, street or website — the ruling is for repair shops",
  partsStore?.phone === null && partsStore?.address === null && partsStore?.website === null &&
  partsStore?.city === "Chicago" && partsStore?.state === "IL", JSON.stringify(partsStore));

ok("⚠ the schema refuses a phone on a parts-only store written by hand — the CHECK holds the ruling, not just the stager",
  (await sqlstate(`insert into fleetpal_vendor_locations (org_id, fleetpal_id, kinds, phone) values ($1, 'Hand0001', '{PARTS_SUPPLY}', '555')`, [ORG])) === "23514");

await stage("stage_fleetpal_vendor_locations", ORG, [{ ...LOC, kinds: ["PARTS_SUPPLY"] }]);
const demoted = await one(`select phone, address, website from fleetpal_vendor_locations where org_id=$1 and fleetpal_id='LovGulf1'`, [ORG]);
ok("a store that stops doing repairs loses the contact data on its next sweep — nothing outlives the ruling's reason",
  demoted?.phone === null && demoted?.address === null && demoted?.website === null, JSON.stringify(demoted));

await stage("stage_fleetpal_vendor_locations", ORG, [{ ...LOC, archived_at: "2026-11-29T00:00:00Z" }]);
ok("an archived store updates in place with its archive date — kept, because an old purchase order still names it",
  (await one(`select archived_at is not null a from fleetpal_vendor_locations where org_id=$1 and fleetpal_id='LovGulf1'`, [ORG]))?.a === true);

await stage("stage_fleetpal_vendor_locations", OTHER, [{ ...LOC, org_id: ORG }]);
ok("⚠ an org_id inside the payload is ignored — the tenant is the parameter",
  (await count("fleetpal_vendor_locations", OTHER)) === 1 && (await count("fleetpal_vendor_locations", ORG)) === 2);
ok("forbid_org_change guards vendor locations like every other fleetpal_* table",
  (await sqlstate(`update fleetpal_vendor_locations set org_id=$1 where org_id=$2`, [OTHER, ORG])) !== null);
ok("an empty page stages nothing and is not an error",
  (await stage("stage_fleetpal_vendor_locations", ORG, [])).rows[0]?.n === 0);

// ── 13. "used before near here" (0674, REPAIR-SEARCH-PLAN RS3, D-IRS3) ─────────────────────────────
// Its own org, so the repairs it counts are exactly the ones staged here. A repair belongs to a store when a
// WORK_ORDER purchase order at that store points at it — the service history stopped naming the vendor in
// November 2026 (0674's header), so the purchase order is the only place the store is recorded.
const SHOPORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Used before') returning id`)).id;
const wo = (id, unit, completed, status = "CLOSED") => ({
  fleetpal_id: id, number: 1, reference_number: `WO-${id}`, status, priority: "LOW", repair_priority_class: "EMERGENCY",
  unit_fleetpal_id: unit, shop_fleetpal_id: "shop1", description: "", scheduled_start: null, expected_completion: null,
  started: null, completed, cancellation_reason: "", vendor_created_at: "2026-01-01T00:00:00Z", vendor_updated_at: "2026-01-01T00:00:00Z",
});
const job = (id, woId, component) => ({
  fleetpal_id: id, work_order_fleetpal_id: woId, name: "job", description: "", component, complaint: null,
  reason_for_repair: null, source: "MANUAL", defect_fleetpal_id: null, issue_fleetpal_id: null, pm_schedule_fleetpal_id: null,
  billable: false, items_count: 1, total: 10, vendor_created_at: "2026-01-01T00:00:00Z", vendor_updated_at: "2026-01-01T00:00:00Z",
});
const po = (id, loc, woId, invoices, items = 0) => ({
  fleetpal_id: id, number: 1, reference_number: `PO-${id}`, po_type: "WORK_ORDER", status: "CLOSED", shop_fleetpal_id: "shop1",
  vendor_location_fleetpal_id: loc, payable_to_fleetpal_id: null, work_order_fleetpal_id: woId, invoices_count: 1,
  total_invoices: invoices, payments_count: 0, total_payments: null, total_items: items,
});
await stage("stage_fleetpal_work_orders", SHOPORG, [
  wo("WOa", "UNIT1", "2026-10-01T12:00:00Z"),       // brakes at KNI
  wo("WOb", "UNIT1", "2026-10-20T12:00:00Z"),       // brakes again 19 days later, our own shop — a comeback
  wo("WOc", "UNIT2", "2026-09-01T12:00:00Z"),       // tires at KNI, nothing after
  wo("WOd", "UNIT1", "2026-12-15T12:00:00Z"),       // 75 days later — outside the window
  wo("WOe", "UNIT2", "2025-01-01T12:00:00Z"),       // before `since`
  wo("WOf", "UNIT3", null, "OPEN"),                 // not finished
]);
await stage("stage_fleetpal_jobs", SHOPORG, [
  job("Ja", "WOa", "COMP_BRAKE"), job("Ja2", "WOa", "COMP_LAMP"),
  job("Jb", "WOb", "COMP_BRAKE"),
  job("Jc", "WOc", "COMP_TIRE"),
  job("Jd", "WOd", "COMP_HUB"),   // a different component, so a missing window shows up as an extra one
  job("Je", "WOe", "COMP_TIRE"),
  job("Jf", "WOf", "COMP_TIRE"),
]);
await stage("stage_fleetpal_purchase_orders", SHOPORG, [
  po("Pa1", "LOC_KNI", "WOa", 400), po("Pa2", "LOC_KNI", "WOa", 240),  // two orders, one repair
  po("Pc", "LOC_KNI", "WOc", null, 310),                              // no invoice yet: the ordered items
  po("Pe", "LOC_KNI", "WOe", 99),
  po("Pf", "LOC_KNI", "WOf", 50),
  po("Pz", "LOC_OTHER", "WOd", 70),
]);
const used = (await db.query(
  `select * from fleetpal_repairs_at_locations($1::uuid, $2::text[], $3::timestamptz, $4)`,
  [SHOPORG, ["LOC_KNI"], "2026-03-01T00:00:00Z", 30],
)).rows;
ok("only finished repairs at the asked store, since the asked date — not the open one, not last year's, not another store's",
  used.map((r) => r.work_order_id).sort().join(",") === "WOa,WOc", JSON.stringify(used.map((r) => r.work_order_id)));
const a = used.find((r) => r.work_order_id === "WOa");
ok("⚠ two purchase orders on one repair are ONE repair, and its money is both invoices (what we paid that store)",
  Number(a?.amount) === 640, JSON.stringify(a));
ok("a repair carries every component worked on it",
  JSON.stringify(a?.component_ids) === JSON.stringify(["COMP_BRAKE", "COMP_LAMP"]));
ok("⚠ the unit's work in the next 30 days is returned so the caller can tell a comeback — and only within 30 days",
  JSON.stringify(a?.later_component_ids) === JSON.stringify(["COMP_BRAKE"]), JSON.stringify(a?.later_component_ids));
const c = used.find((r) => r.work_order_id === "WOc");
ok("no invoice yet → the ordered items are the amount", Number(c?.amount) === 310, JSON.stringify(c));
ok("nothing after a repair → no later components", JSON.stringify(c?.later_component_ids) === "[]");
ok("⚠ another org's store id answers nothing — the tenant is the parameter",
  (await db.query(`select * from fleetpal_repairs_at_locations($1::uuid, $2::text[], $3::timestamptz, $4)`,
    [ORG, ["LOC_KNI"], "2026-03-01T00:00:00Z", 30])).rows.length === 0);

// ── 8. no client may call the ingest or read what it wrote ─────────────────────────────────────
// ⚠ Inside a transaction, because `set local role` lasts for the transaction and PGlite runs each
// statement in its own when there is none — which silently leaves the query running as the OWNER.
// The first version of this file did exactly that and reported the browser reading a carrier's
// repair history, which was the test being wrong rather than the database.
async function asClient(role, sql, params = []) {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}`);
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: USER, org_id: ORG, user_role: "admin", role }),
    ]);
    const res = await db.query(sql, params);
    await db.exec("rollback");
    return { rows: res.rows, error: null };
  } catch (e) {
    await db.exec("rollback");
    return { rows: [], error: e.code ?? String(e.message) };
  }
}

for (const role of ["anon", "authenticated"]) {
  for (const fn of [
    "stage_fleetpal_vendors", "stage_fleetpal_shops", "stage_fleetpal_work_orders",
    "stage_fleetpal_jobs", "stage_fleetpal_job_items", "stage_fleetpal_service_history",
    "stage_fleetpal_meters", "stage_fleetpal_pm_schedules", "stage_fleetpal_pm_intervals",
    "stage_fleetpal_defects", "stage_fleetpal_issues", "stage_fleetpal_expirations",
    "stage_fleetpal_purchase_orders", "stage_fleetpal_po_invoices",
    "stage_fleetpal_po_payments", "stage_fleetpal_po_items", "stage_fleetpal_vendor_locations",
  ]) {
    const r = await asClient(role, `select ${fn}($1::uuid, '[]'::jsonb)`, [ORG]);
    ok(`⚠ ${role} cannot call ${fn} — EXECUTE is granted to PUBLIC by default, so the revoke is the whole defence`,
      r.error === "42501", JSON.stringify(r));
  }
  const fn = await asClient(role, `select * from fleetpal_repairs_at_locations($1::uuid, '{}'::text[], now(), 30)`, [ORG]);
  ok(`⚠ ${role} cannot call fleetpal_repairs_at_locations — it reads a carrier's repair history`, fn.error === "42501", JSON.stringify(fn));
  for (const t of STAGING) {
    const sel = await asClient(role, `select count(*)::int n from ${t} where org_id=$1`, [ORG]);
    ok(`${role} reads nothing from ${t} — the web goes through the maintenance endpoints`,
      sel.error === null && sel.rows[0]?.n === 0, JSON.stringify(sel));
  }
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
