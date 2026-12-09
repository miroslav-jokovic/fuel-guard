// Silvicom 360 — 360 repair work orders (migrations 0737, 0742, 0752 and 0754, REPAIR-WORKER-PLAN RW-W1, RW-W1b, RW-W1d,
// D-RW24, D-RW33, D-RW52, D-RW53).
//
// What the database promises before any route is written against it: a work order moves only through
// act_on_repair_work_order, versioned and in a legal order; every move is an append-only event naming its
// person or its worker run; approving, rejecting and cancelling are a person's acts; a closed or rejected
// order refuses every move; a bill is one live order, and a bill above what was approved goes back to the
// approver (Q-RW13); FleetPal ids are recorded once; no unit, store, bill or run of another tenant can be
// named; no browser can touch any of it; nothing is approved without the three fields FleetPal requires
// (priority, repair class, start time — 0742, D-RW33); a draft may name its FleetPal work order and purchase order,
// and one FleetPal work order is one live 360 order (0752, D-RW52/53); an order FleetPal already holds can be neither
// edited nor rejected when a bill sends it back, its FleetPal ids are still recorded then, and one breakdown case is one
// live order (0754). Every fixture is invented (the repository is public).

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

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Carrier A') returning id`)).id;
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Carrier B') returning id`)).id;
const ANA = (await one(`insert into auth.users (email) values ('approver@example.test') returning id`)).id;
const BO = (await one(`insert into auth.users (email) values ('clerk@example.test') returning id`)).id;
const TRUCK = (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,'T100',150) returning id`, [ORG])).id;
const TRAILER = (await one(`insert into trailers (org_id, unit_number) values ($1,'TR-1') returning id`, [ORG])).id;
const THEIR_TRUCK = (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,'T900',150) returning id`, [OTHER])).id;
const sha = (c) => c.repeat(64);
const source = async (org, c) =>
  (await one(`insert into document_sources (org_id, origin, storage_path, sha256, mime, byte_size, page_count)
              values ($1,'upload',$2,$3,'application/pdf',1000,1) returning id`, [org, `${org}/${c}.pdf`, sha(c)])).id;
const SRC_A = await source(ORG, "a");
const SRC_B = await source(ORG, "b");
const SRC_C = await source(ORG, "c");
const THEIR_SRC = await source(OTHER, "e");
await db.query(`select ops_start_run($1, 'repair_bills', 1, 'bill', 'probe-1')`, [ORG]);
const RUN = (await one(`select id from ops_playbook_runs where org_id=$1 limit 1`, [ORG])).id;
await db.query(`select ops_start_run($1, 'repair_bills', 1, 'bill', 'probe-2')`, [OTHER]);
const THEIR_RUN = (await one(`select id from ops_playbook_runs where org_id=$1 limit 1`, [OTHER])).id;
const CASE = (await one(`select open_breakdown($1::uuid, $2::uuid, $3::jsonb) r`, [ORG, ANA, JSON.stringify({ unit_kind: "truck", vehicle_id: TRUCK })])).r.id;
// One live order per case (0754): each section that drafts from a case it keeps live gets its own case.
const CASE2 = (await one(`select open_breakdown($1::uuid, $2::uuid, $3::jsonb) r`, [ORG, ANA, JSON.stringify({ unit_kind: "trailer", trailer_id: TRAILER })])).r.id;
const TRUCK3 = (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,'T300',150) returning id`, [ORG])).id;
const CASE3 = (await one(`select open_breakdown($1::uuid, $2::uuid, $3::jsonb) r`, [ORG, ANA, JSON.stringify({ unit_kind: "truck", vehicle_id: TRUCK3 })])).r.id;

const draft = async (input, { org = ORG, actor = ANA, run = null } = {}) =>
  (await db.query(`select draft_repair_work_order($1::uuid, $2::uuid, $3::uuid, $4::jsonb) as r`, [org, actor, run, JSON.stringify(input)])).rows[0].r;
const act = async (id, version, action, payload = {}, { org = ORG, actor = ANA, run = null } = {}) =>
  (await db.query(`select act_on_repair_work_order($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7::jsonb) as r`,
    [org, actor, run, id, version, action, JSON.stringify(payload)])).rows[0].r;
const code = async (fn) => { try { await fn(); return null; } catch (e) { return e.code ?? String(e.message); } };
// FleetPal's three required fields (0742, D-RW33): every approval below needs them.
const FP = { priority: "MEDIUM", repair_priority_class: "NON_SCHEDULED", started: "2026-12-08T14:30:00-06:00" };
const LINES = [{ component_fleetpal_id: "cmp-1", description: "Replace air dryer cartridge", amount: 180.5 }];
const bill = (c, amount, src) => ({ invoice_number: `INV-${c}`, invoice_date: "2026-12-01", amount, sha256: sha(c), document_source_id: src });

// ── 1. both tables are deny-all ────────────────────────────────────────────────────────────────
for (const t of ["repair_work_orders", "repair_work_order_events"]) {
  const meta = await one(`select c.relrowsecurity rls, (select count(*)::int from pg_policies p where p.tablename=c.relname) policies from pg_class c where c.relname=$1`, [t]);
  ok(`${t}: row level security on with no client policy — the API is the only reader`, meta?.rls === true && meta?.policies === 0);
}

// ── 2. drafting ────────────────────────────────────────────────────────────────────────────────
const p = await draft({ source: "person", unit_kind: "truck", vehicle_id: TRUCK });
ok("a person drafts a work order for a truck with nothing else known yet", p.created === true && p.status === "draft" && p.version === 1);
ok("the draft is an event with its person",
  (await one(`select count(*)::int n from repair_work_order_events where work_order_id=$1 and kind='drafted' and actor_id=$2 and run_id is null`, [p.id, ANA])).n === 1);
ok("⚠ another organization's truck is refused (RW001) — the tenant is the parameter",
  (await code(() => draft({ source: "person", unit_kind: "truck", vehicle_id: THEIR_TRUCK }))) === "RW001");
// The store's existence is the API's check through `fleetpal`'s reader (D-ARC3); the database holds the pair whole.
ok("work_place vendor without its vendor location is refused (RW004)",
  (await code(() => draft({ source: "person", unit_kind: "truck", vehicle_id: TRUCK, work_place: "vendor" }))) === "RW004");
ok("our own shop names no vendor location (RW004)",
  (await code(() => draft({ source: "person", unit_kind: "truck", vehicle_id: TRUCK, work_place: "own_shop", fleetpal_vendor_location_id: "loc-a1" }))) === "RW004");
ok("an act naming both a person and a run is refused (RW004)",
  (await code(() => draft({ source: "bill", unit_kind: "truck", vehicle_id: TRUCK, bill: bill("a", 100, SRC_A) }, { run: RUN }))) === "RW004");
ok("an act naming neither a person nor a run is refused (RW004)",
  (await code(() => draft({ source: "person", unit_kind: "truck", vehicle_id: TRUCK }, { actor: null }))) === "RW004");
ok("⚠ another organization's run is refused (RW001)",
  (await code(() => draft({ source: "bill", unit_kind: "truck", vehicle_id: TRUCK, bill: bill("a", 100, SRC_A) }, { actor: null, run: THEIR_RUN }))) === "RW001");
ok("a run cannot draft as a person (source person) (RW003)",
  (await code(() => draft({ source: "person", unit_kind: "truck", vehicle_id: TRUCK }, { actor: null, run: RUN }))) === "RW003");
ok("a case's draft must name its breakdown (RW004)",
  (await code(() => draft({ source: "case", unit_kind: "truck", vehicle_id: TRUCK }))) === "RW004");
ok("a bill's draft must carry the bill (RW004)",
  (await code(() => draft({ source: "bill", unit_kind: "truck", vehicle_id: TRUCK }, { actor: null, run: RUN }))) === "RW004");
ok("⚠ a bill whose SHA-256 is not its source file's is refused (RW004)",
  (await code(() => draft({ source: "bill", unit_kind: "truck", vehicle_id: TRUCK, bill: bill("b", 100, SRC_A) }, { actor: null, run: RUN }))) === "RW004");
ok("⚠ another organization's bill file is refused (RW001)",
  (await code(() => draft({ source: "bill", unit_kind: "truck", vehicle_id: TRUCK, bill: bill("e", 100, THEIR_SRC) }, { actor: null, run: RUN }))) === "RW001");
ok("a negative bill (a credit) is refused — a credit is a hand-off (Q-RW9)",
  (await code(() => draft({ source: "bill", unit_kind: "truck", vehicle_id: TRUCK, bill: bill("a", -5, SRC_A) }, { actor: null, run: RUN }))) === "RW004");
ok("a job line without a description is refused (RW004)",
  (await code(() => draft({ source: "person", unit_kind: "truck", vehicle_id: TRUCK, job_lines: [{ component_fleetpal_id: "cmp-1" }] }))) === "RW004");
ok("submitting at draft needs a whole order: a line with no component is refused (RW004)",
  (await code(() => draft({ source: "person", unit_kind: "truck", vehicle_id: TRUCK, work_place: "own_shop", estimate: 100, job_lines: [{ description: "x" }], submit: true }))) === "RW004");

const b = await draft({ source: "bill", unit_kind: "truck", vehicle_id: TRUCK, work_place: "vendor", fleetpal_vendor_location_id: "loc-a1",
  job_lines: [{ ...LINES[0], vmrs_text: "LICENSED WORDS" }], bill: bill("a", 412.37, SRC_A), submit: true }, { actor: null, run: RUN });
ok("the bills worker's run drafts a whole order straight to awaiting_approval", b.created === true && b.status === "awaiting_approval");
const bRow = await one(`select drafted_by_kind, drafted_by_run, job_lines, bill_amount::text amt from repair_work_orders where id=$1`, [b.id]);
ok("the draft records the run that drafted it and the bill as printed",
  bRow.drafted_by_kind === "run" && bRow.drafted_by_run === RUN && bRow.amt === "412.37");
ok("⚠ a job line keeps only its own keys — no licensed VMRS words ride along (vmrs.ts, D-FP8)",
  JSON.stringify(bRow.job_lines) === JSON.stringify([{ amount: 180.5, description: "Replace air dryer cartridge", component_fleetpal_id: "cmp-1" }]), JSON.stringify(bRow.job_lines));
ok("the run's draft event names the run, not a person",
  (await one(`select count(*)::int n from repair_work_order_events where work_order_id=$1 and run_id=$2 and actor_id is null`, [b.id, RUN])).n === 1);
const bAgain = await draft({ source: "bill", unit_kind: "truck", vehicle_id: TRUCK, bill: bill("a", 412.37, SRC_A) }, { actor: null, run: RUN });
ok("⚠ the same bill drafted again lands on its live order — never a duplicate (D-RW3)", bAgain.created === false && bAgain.id === b.id);
ok("the schema refuses a second live order on one bill",
  (await code(() => db.query(`insert into repair_work_orders (org_id, unit_kind, vehicle_id, source, drafted_by_kind, drafted_by_user,
     bill_invoice_number, bill_invoice_date, bill_amount, bill_sha256, document_source_id)
     values ($1,'truck',$2,'bill','user',$3,'X','2026-12-01',1,$4,$5)`, [ORG, TRUCK, ANA, sha("a"), SRC_A]))) === "23505");
ok("the schema refuses a truck order that names a trailer",
  (await code(() => db.query(`insert into repair_work_orders (org_id, unit_kind, vehicle_id, trailer_id, source, drafted_by_kind, drafted_by_user)
     values ($1,'truck',$2,$3,'person','user',$4)`, [ORG, TRUCK, TRAILER, ANA]))) === "23514");
ok("the schema refuses an approved order with no approver",
  (await code(() => db.query(`insert into repair_work_orders (org_id, unit_kind, vehicle_id, source, drafted_by_kind, drafted_by_user, status)
     values ($1,'truck',$2,'person','user',$3,'approved')`, [ORG, TRUCK, ANA]))) === "23514");
const c = await draft({ source: "case", breakdown_id: CASE, unit_kind: "trailer", trailer_id: TRAILER }, { actor: null, run: RUN });
ok("the repairs worker drafts from a case, naming its breakdown", c.created === true && c.status === "draft");

// ── 3. person draft → edit → submit → approve → FleetPal → completed ────────────────────────────
let v = p.version;
ok("⚠ a stale version is refused (RW002) — a second screen cannot overwrite the first",
  (await code(() => act(p.id, 0, "note", { note: "x" }))) === "RW002");
ok("submitting an incomplete order is refused (RW004)", (await code(() => act(p.id, v, "submitted"))) === "RW004");
ok("approving a draft is refused — it must be submitted first (RW003)", (await code(() => act(p.id, v, "approved"))) === "RW003");
const edited = await act(p.id, v, "edited", { work_place: "own_shop", job_lines: LINES, estimate: 250, ...FP });
ok("editing moves the version, not the status", edited.status === "draft" && edited.version === v + 1);
v = edited.version;
const submitted = await act(p.id, v, "submitted", {}, { actor: BO });
ok("submitting a whole order moves it to awaiting_approval", submitted.status === "awaiting_approval");
v = submitted.version;
ok("⚠ approving is a person's act: a run cannot approve (RW003)",
  (await code(() => act(p.id, v, "approved", {}, { actor: null, run: RUN }))) === "RW003");
ok("an edit that would leave an awaiting order incomplete is refused (RW004)",
  (await code(() => act(p.id, v, "edited", { job_lines: [] }))) === "RW004");
const approved = await act(p.id, v, "approved");
const pa = await one(`select approved_by, approved_at is not null at, approved_amount::text amt from repair_work_orders where id=$1`, [p.id]);
ok("approving records the person, the time and the amount approved", approved.status === "approved" && pa.approved_by === ANA && pa.at && pa.amt === "250.00", JSON.stringify(pa));
v = approved.version;
ok("an approved order cannot be edited (RW003) — a change needs a new approval", (await code(() => act(p.id, v, "edited", { estimate: 9 }))) === "RW003");
ok("completing before FleetPal holds it is refused (RW003)", (await code(() => act(p.id, v, "completed", {}, { actor: null, run: RUN }))) === "RW003");
ok("recording nothing is refused (RW004)", (await code(() => act(p.id, v, "fleetpal_recorded", {}, { actor: null, run: RUN }))) === "RW004");
ok("a job id for a line that does not exist is refused (RW004)",
  (await code(() => act(p.id, v, "fleetpal_recorded", { job_ids: { 3: "job-x" } }, { actor: null, run: RUN }))) === "RW004");
const po = await act(p.id, v, "fleetpal_recorded", { purchase_order_id: "po-1" }, { actor: null, run: RUN });
ok("recording an id without the work order keeps it approved", po.status === "approved");
v = po.version;
const wo = await act(p.id, v, "fleetpal_recorded", { work_order_id: "wo-1", job_ids: { 0: "job-1" } }, { actor: null, run: RUN });
ok("recording the FleetPal work order moves it to in_fleetpal", wo.status === "in_fleetpal");
v = wo.version;
ok("cancelling once FleetPal holds the order is refused (RW003)", (await code(() => act(p.id, v, "cancelled"))) === "RW003");
ok("⚠ a DIFFERENT FleetPal work order id is refused (RW006) — two FleetPal records for one order is the duplicate lookup-first prevents",
  (await code(() => act(p.id, v, "fleetpal_recorded", { work_order_id: "wo-2" }, { actor: null, run: RUN }))) === "RW006");
ok("⚠ a different job id for a recorded line is refused (RW006)",
  (await code(() => act(p.id, v, "fleetpal_recorded", { job_ids: { 0: "job-2" } }, { actor: null, run: RUN }))) === "RW006");
const same = await act(p.id, v, "fleetpal_recorded", { work_order_id: "wo-1" }, { actor: null, run: RUN });
ok("the same id again is accepted (a retry after a timeout)", same.status === "in_fleetpal");
v = same.version;
const ids = await one(`select fleetpal_work_order_id w, fleetpal_purchase_order_id po, fleetpal_job_ids j from repair_work_orders where id=$1`, [p.id]);
ok("the FleetPal ids are kept", ids.w === "wo-1" && ids.po === "po-1" && ids.j["0"] === "job-1", JSON.stringify(ids));
const done = await act(p.id, v, "completed", {}, { actor: null, run: RUN });
ok("completing moves it to completed and stamps the close", done.status === "completed" &&
  (await one(`select closed_at is not null c from repair_work_orders where id=$1`, [p.id])).c);
ok("⚠ a completed order refuses every act, a note included (RW003)", (await code(() => act(p.id, done.version, "note", { note: "x" }))) === "RW003");
const kinds = (await db.query(`select kind, actor_id, run_id from repair_work_order_events where work_order_id=$1 order by created_at, id`, [p.id])).rows;
ok("every accepted act is exactly one event — the refused ones left none",
  JSON.stringify(kinds.map((k) => k.kind)) === JSON.stringify(["drafted", "edited", "submitted", "approved", "fleetpal_recorded", "fleetpal_recorded", "fleetpal_recorded", "completed"]),
  JSON.stringify(kinds.map((k) => k.kind)));
ok("⚠ every event names exactly one of its person or its run",
  kinds.every((k) => (k.actor_id === null) !== (k.run_id === null)) && kinds.find((k) => k.kind === "submitted").actor_id === BO);

// ── 4. reject and cancel ───────────────────────────────────────────────────────────────────────
v = b.version;
ok("rejecting needs a reason (RW004)", (await code(() => act(b.id, v, "rejected", {}))) === "RW004");
ok("⚠ rejecting is a person's act (RW003)", (await code(() => act(b.id, v, "rejected", { reason: "x" }, { actor: null, run: RUN }))) === "RW003");
const rej = await act(b.id, v, "rejected", { reason: "Wrong unit on the bill" });
const rr = await one(`select status, rejected_reason, closed_by from repair_work_orders where id=$1`, [b.id]);
ok("rejecting keeps the reason and the person", rej.status === "rejected" && rr.rejected_reason === "Wrong unit on the bill" && rr.closed_by === ANA);
ok("⚠ a rejected order refuses every move (RW003)", (await code(() => act(b.id, rej.version, "submitted"))) === "RW003");
const redraft = await draft({ source: "bill", unit_kind: "trailer", trailer_id: TRAILER, bill: bill("a", 412.37, SRC_A) }, { actor: null, run: RUN });
ok("a rejected bill is released: a corrected re-draft opens a new order", redraft.created === true && redraft.id !== b.id);
const can = await act(c.id, c.version, "cancelled", {});
ok("a draft can be cancelled by a person, with no reason needed", can.status === "cancelled");
ok("a cancelled order refuses every move (RW003)", (await code(() => act(c.id, can.version, "edited", { estimate: 1 }))) === "RW003");

// ── 5. a bill after approval (Q-RW13, 0% tolerance) ────────────────────────────────────────────
const s = await draft({ source: "case", breakdown_id: CASE, unit_kind: "truck", vehicle_id: TRUCK, work_place: "vendor",
  fleetpal_vendor_location_id: "loc-a1", job_lines: LINES, estimate: 300, ...FP, submit: true }, { actor: null, run: RUN });
let sv = (await act(s.id, s.version, "approved")).version;
sv = (await act(s.id, sv, "fleetpal_recorded", { work_order_id: "wo-9" }, { actor: null, run: RUN })).version;
ok("⚠ a bill already on another live order cannot be attached (RW007)",
  (await code(() => act(s.id, sv, "bill_attached", bill("a", 300, SRC_A), { actor: null, run: RUN }))) === "RW007");
const atOrBelow = await act(s.id, sv, "bill_attached", bill("b", 300, SRC_B), { actor: null, run: RUN });
ok("a bill at the approved amount attaches with no second approval", atOrBelow.status === "in_fleetpal");
ok("a second bill on one order is refused (RW003)",
  (await code(() => act(s.id, atOrBelow.version, "bill_attached", bill("c", 1, SRC_C), { actor: null, run: RUN }))) === "RW003");
const t = await draft({ source: "person", unit_kind: "truck", vehicle_id: TRUCK, work_place: "own_shop", job_lines: LINES, estimate: 300, ...FP, submit: true });
let tv = (await act(t.id, t.version, "approved")).version;
const above = await act(t.id, tv, "bill_attached", bill("c", 300.01, SRC_C), { actor: null, run: RUN });
const ta = await one(`select approved_amount::text a, bill_amount::text b from repair_work_orders where id=$1`, [t.id]);
ok("⚠ a bill one cent above what was approved goes back to the approver, both figures kept",
  above.status === "awaiting_approval" && ta.a === "300.00" && ta.b === "300.01", JSON.stringify(ta));
const reapproved = await act(t.id, above.version, "approved");
ok("approving again approves the larger figure",
  reapproved.status === "approved" && (await one(`select approved_amount::text a from repair_work_orders where id=$1`, [t.id])).a === "300.01");

// ── 6. events are append-only, and isolation ───────────────────────────────────────────────────
ok("⚠ an event cannot be changed (RW005)", (await code(() => db.query(`update repair_work_order_events set kind='note' where work_order_id=$1`, [p.id]))) === "RW005");
ok("⚠ an event cannot be deleted (RW005)", (await code(() => db.query(`delete from repair_work_order_events where work_order_id=$1`, [p.id]))) === "RW005");
ok("⚠ an order cannot be acted on from another organization (RW001)",
  (await code(() => act(t.id, reapproved.version, "note", { note: "x" }, { org: OTHER }))) === "RW001");
ok("an order cannot be moved to another organization",
  (await code(() => db.query(`update repair_work_orders set org_id=$1 where id=$2`, [OTHER, t.id]))) !== null);

// ── 7. FleetPal's three required fields (0742, D-RW33) ─────────────────────────────────────────
// Value sets are FleetPal's live-spec enums: WorkOrderPriorityEnum, RepairPriorityClassEnum (read 2026-12-08).
const WHOLE = { source: "person", unit_kind: "truck", vehicle_id: TRUCK, work_place: "own_shop", job_lines: LINES, estimate: 120 };
const f = await draft({ ...WHOLE, submit: true });
ok("an order may be submitted with none of the three — submitting does not need them", f.status === "awaiting_approval");
const refusal = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
const noneErr = await refusal(() => act(f.id, f.version, "approved"));
ok("⚠ approving is refused (RW004) while priority, repair class and start time are all empty",
  noneErr?.code === "RW004" && /priority, repair_priority_class, started/.test(noneErr.message), noneErr?.message);
ok("the refused approval left the order waiting, with no event and no approver",
  (await one(`select status, approved_by from repair_work_orders where id=$1`, [f.id])).status === "awaiting_approval" &&
  (await one(`select count(*)::int n from repair_work_order_events where work_order_id=$1 and kind='approved'`, [f.id])).n === 0);
let fv = (await act(f.id, f.version, "edited", { priority: "HIGH" })).version;
const twoErr = await refusal(() => act(f.id, fv, "approved"));
ok("⚠ with only the priority set, approving is still refused and names the two still empty",
  twoErr?.code === "RW004" && /FleetPal's repair_priority_class, started/.test(twoErr.message), twoErr?.message);
for (const [label, payload] of [
  ["a priority outside WorkOrderPriorityEnum (URGENT)", { priority: "URGENT" }],
  ["a lower-case priority (high) — the enum is exact", { priority: "high" }],
  ["a repair class outside RepairPriorityClassEnum (ROADSIDE)", { repair_priority_class: "ROADSIDE" }],
  ["a start date with no time", { started: "2026-12-08" }],
  ["a start time with no offset — never read in the server's zone", { started: "2026-12-08T14:30:00" }],
  ["a start time that is not a real date (30 February)", { started: "2026-02-30T10:00:00Z" }],
  ["a start time that is not a time at all", { started: "this morning" }],
]) ok(`⚠ an edit with ${label} is refused (RW004)`, (await code(() => act(f.id, fv, "edited", payload))) === "RW004");
for (const [label, input] of [
  ["a priority outside the enum", { priority: "CRITICAL" }],
  ["a repair class outside the enum", { repair_priority_class: "URGENT" }],
  ["a start time with no offset", { started: "2026-12-08 08:00" }],
]) ok(`⚠ a draft proposing ${label} is refused (RW004)`, (await code(() => draft({ ...WHOLE, ...input }))) === "RW004");
fv = (await act(f.id, fv, "edited", { repair_priority_class: "SCHEDULED", started: "2026-12-08T14:30:00-06:00" })).version;
const fOk = await act(f.id, fv, "approved");
const fRow = await one(`select priority, repair_priority_class, started = '2026-12-08T20:30:00Z'::timestamptz same_instant from repair_work_orders where id=$1`, [f.id]);
ok("with all three set the order is approved, the start time kept as the instant it names",
  fOk.status === "approved" && fRow.priority === "HIGH" && fRow.repair_priority_class === "SCHEDULED" && fRow.same_instant === true, JSON.stringify(fRow));
ok("an approved order's three fields cannot be edited (RW003) — a change needs a new approval",
  (await code(() => act(f.id, fOk.version, "edited", { priority: "LOW" }))) === "RW003");

const g = await draft({ source: "case", breakdown_id: CASE2, unit_kind: "truck", vehicle_id: TRUCK, work_place: "vendor",
  fleetpal_vendor_location_id: "loc-a1", job_lines: LINES, estimate: 900, repair_priority_class: "EMERGENCY", submit: true }, { actor: null, run: RUN });
const gRow = await one(`select priority, repair_priority_class, started from repair_work_orders where id=$1`, [g.id]);
ok("a breakdown's draft PROPOSES EMERGENCY and nothing else — no default fills the other two",
  gRow.repair_priority_class === "EMERGENCY" && gRow.priority === null && gRow.started === null, JSON.stringify(gRow));
ok("the drafted event records what was proposed",
  (await one(`select payload->>'repair_priority_class' c from repair_work_order_events where work_order_id=$1 and kind='drafted'`, [g.id])).c === "EMERGENCY");
ok("⚠ a proposal is not an approval: the breakdown's order is refused until the approver fills the rest",
  (await code(() => act(g.id, g.version, "approved"))) === "RW004");
let gv = (await act(g.id, g.version, "edited", { ...FP, repair_priority_class: "EMERGENCY" })).version;
gv = (await act(g.id, gv, "edited", { priority: "" })).version;
ok("an approver can clear a proposed field before approving, and approval is refused again",
  (await one(`select priority from repair_work_orders where id=$1`, [g.id])).priority === null &&
  (await code(() => act(g.id, gv, "approved"))) === "RW004");
ok("the schema refuses a priority outside the enum when written around the functions",
  (await code(() => db.query(`update repair_work_orders set priority='URGENT' where id=$1`, [g.id]))) === "23514");
ok("the schema refuses a repair class outside the enum when written around the functions",
  (await code(() => db.query(`update repair_work_orders set repair_priority_class='emergency' where id=$1`, [g.id]))) === "23514");

// ── 8. FleetPal ids at draft (0752, D-RW52, D-RW53) ────────────────────────────────────────────
const FPWHOLE = { ...WHOLE, ...FP };
const h = await draft({ ...FPWHOLE, fleetpal_work_order_id: " wo-at-draft ", fleetpal_purchase_order_id: "po-at-draft", submit: true });
const hRow = await one(`select fleetpal_work_order_id w, fleetpal_purchase_order_id po, status from repair_work_orders where id=$1`, [h.id]);
ok("a draft naming FleetPal's work order and purchase order stores both, trimmed",
  h.created === true && hRow.w === "wo-at-draft" && hRow.po === "po-at-draft" && hRow.status === "awaiting_approval", JSON.stringify(hRow));
ok("the drafted event records the two ids",
  (await one(`select payload->>'fleetpal_work_order_id' w, payload->>'fleetpal_purchase_order_id' po from repair_work_order_events where work_order_id=$1 and kind='drafted'`, [h.id])).po === "po-at-draft");
const dupErr = await refusal(() => draft({ ...WHOLE, fleetpal_work_order_id: "wo-at-draft" }));
ok("⚠ a second live draft on the same FleetPal work order is refused (RW007) and names it",
  dupErr?.code === "RW007" && /FleetPal work order wo-at-draft/.test(dupErr.message), dupErr?.message);
ok("another organization may hold the same FleetPal id — the index is per organization",
  (await draft({ source: "person", unit_kind: "truck", vehicle_id: THEIR_TRUCK, fleetpal_work_order_id: "wo-at-draft" }, { org: OTHER })).created === true);
ok("only the FleetPal work order is one-per-order: a purchase order id alone may repeat",
  (await draft({ ...WHOLE, fleetpal_purchase_order_id: "po-at-draft" })).created === true);
for (const [label, input] of [
  ["an empty work order id", { fleetpal_work_order_id: "" }],
  ["a blank work order id", { fleetpal_work_order_id: "   " }],
  ["a blank purchase order id", { fleetpal_purchase_order_id: " " }],
  ["a work order id that is a number, not text", { fleetpal_work_order_id: 123 }],
]) ok(`⚠ a draft with ${label} is refused (RW004)`, (await code(() => draft({ ...WHOLE, ...input }))) === "RW004");
const nul = await draft({ ...WHOLE, fleetpal_work_order_id: null, fleetpal_purchase_order_id: null });
ok("a JSON null id is \"not known\": the draft is created with neither",
  nul.created === true && (await one(`select fleetpal_work_order_id w, fleetpal_purchase_order_id po from repair_work_orders where id=$1`, [nul.id])).w === null);
const hRej = await act(h.id, h.version, "rejected", { reason: "Wrong truck on the bill" });
const freed = await draft({ ...WHOLE, fleetpal_work_order_id: "wo-at-draft" });
ok("a rejected order frees its FleetPal work order: a corrected draft takes it", hRej.status === "rejected" && freed.created === true);
const k = await draft({ ...FPWHOLE, submit: true });
const kv = (await act(k.id, k.version, "approved")).version;
const recErr = await refusal(() => act(k.id, kv, "fleetpal_recorded", { work_order_id: "wo-at-draft" }, { actor: null, run: RUN }));
ok("⚠ recording a FleetPal work order that another live order holds is refused (RW007), named as FleetPal's — not as a bill",
  recErr?.code === "RW007" && /FleetPal work order/.test(recErr.message) && !/bill/.test(recErr.message), recErr?.message);
ok("the refused record left the order approved, with no FleetPal id and no event",
  (await one(`select status, fleetpal_work_order_id w from repair_work_orders where id=$1`, [k.id])).w === null &&
  (await one(`select count(*)::int n from repair_work_order_events where work_order_id=$1 and kind='fleetpal_recorded'`, [k.id])).n === 0);
ok("an approved order with an id stored at draft still moves to in_fleetpal only when FleetPal's id is recorded",
  (await one(`select status from repair_work_orders where id=$1`, [freed.id])).status === "draft");
ok("the schema refuses a second live order on one FleetPal work order when written around the functions",
  (await code(() => db.query(`insert into repair_work_orders (org_id, unit_kind, vehicle_id, source, drafted_by_kind, drafted_by_user, fleetpal_work_order_id)
     values ($1,'truck',$2,'person','user',$3,'wo-at-draft')`, [ORG, TRUCK, ANA]))) === "23505");

// ── 9. an order FleetPal holds stays in step; one live order per case (0754, audit W#3, W#8, W#10) ────────
const BY_RUN = { actor: null, run: RUN };
const SRC_D = await source(ORG, "d");
const SRC_F = await source(ORG, "f");
const m = await draft({ ...FPWHOLE, estimate: 200, submit: true });
let mv = (await act(m.id, m.version, "approved")).version;
mv = (await act(m.id, mv, "fleetpal_recorded", { work_order_id: "wo-held" }, BY_RUN)).version;
const back = await act(m.id, mv, "bill_attached", bill("d", 250, SRC_D), BY_RUN);
const mRow = await one(`select status, fleetpal_work_order_id w, approved_amount::text a, bill_amount::text b from repair_work_orders where id=$1`, [m.id]);
ok("⚠ a bill above what was approved sends an in-FleetPal order back to the approver, its FleetPal work order and both figures kept",
  back.status === "awaiting_approval" && mRow.w === "wo-held" && mRow.a === "200.00" && mRow.b === "250.00", JSON.stringify(mRow));
const heldReject = await refusal(() => act(m.id, back.version, "rejected", { reason: "Too much" }));
ok("⚠ an order sent back from FleetPal cannot be rejected (RW003) — FleetPal would keep it open, and its work order would be freed",
  heldReject?.code === "RW003" && /already open in FleetPal/.test(heldReject.message), heldReject?.message);
ok("⚠ nor edited (RW003) — FleetPal holds the unit and lines as first approved",
  (await code(() => act(m.id, back.version, "edited", { estimate: 260 }))) === "RW003");
ok("⚠ nor cancelled (RW003) — before 0754 only an APPROVED order with a FleetPal work order refused it", (await code(() => act(m.id, back.version, "cancelled"))) === "RW003");
ok("the refused acts left the order waiting, with no edit, rejection or cancellation on its record",
  (await one(`select status from repair_work_orders where id=$1`, [m.id])).status === "awaiting_approval" &&
  (await one(`select count(*)::int n from repair_work_order_events where work_order_id=$1 and kind in ('edited','rejected','cancelled')`, [m.id])).n === 0);
const rec = await act(m.id, back.version, "fleetpal_recorded", { work_order_id: "wo-held", job_ids: { "0": "job-held" } }, BY_RUN);
ok("FleetPal's ids are still recorded while it waits — the same work order again, a new job id — and it keeps waiting",
  rec.status === "awaiting_approval" && (await one(`select fleetpal_job_ids->>'0' j from repair_work_orders where id=$1`, [m.id])).j === "job-held");
ok("⚠ a different FleetPal work order is still refused there (RW006)",
  (await code(() => act(m.id, rec.version, "fleetpal_recorded", { work_order_id: "wo-other" }, BY_RUN))) === "RW006");
const re = await act(m.id, rec.version, "approved");
ok("re-approving approves the bill's figure and leaves the order approved with its FleetPal work order, for lane F to finish",
  re.status === "approved" && (await one(`select approved_amount::text a from repair_work_orders where id=$1`, [m.id])).a === "250.00");
ok("recording FleetPal's work order again moves it back to in_fleetpal",
  (await act(m.id, re.version, "fleetpal_recorded", { work_order_id: "wo-held" }, BY_RUN)).status === "in_fleetpal");

const n = await draft({ ...FPWHOLE, estimate: 100, submit: true });
const nv = (await act(n.id, n.version, "approved")).version;
const nBack = await act(n.id, nv, "bill_attached", bill("f", 100.01, SRC_F), BY_RUN);
const nRec = await act(n.id, nBack.version, "fleetpal_recorded", { work_order_id: "wo-late" }, BY_RUN);
ok("⚠ a FleetPal work order written just before a bill sent the order back is still recorded (W#10), and the order keeps waiting",
  nBack.status === "awaiting_approval" && nRec.status === "awaiting_approval" &&
  (await one(`select fleetpal_work_order_id w from repair_work_orders where id=$1`, [n.id])).w === "wo-late");
ok("once recorded, that order can no longer be rejected either (RW003)",
  (await code(() => act(n.id, nRec.version, "rejected", { reason: "x" }))) === "RW003");
const never = await draft({ ...FPWHOLE, submit: true });
ok("⚠ an order never approved cannot record a FleetPal work order (RW003)",
  (await code(() => act(never.id, never.version, "fleetpal_recorded", { work_order_id: "wo-never" }, BY_RUN))) === "RW003");
const o = await draft({ ...WHOLE, fleetpal_work_order_id: "wo-shop", submit: true });
const oe = await act(o.id, o.version, "edited", FP);
ok("a waiting order that carries the shop's own FleetPal work order (D-RW52, never approved) is still the approver's to edit and reject",
  oe.status === "awaiting_approval" && (await act(o.id, oe.version, "rejected", { reason: "Not our repair" })).status === "rejected");

const caseDraft = (extra = {}) => draft({ source: "case", breakdown_id: CASE3, unit_kind: "truck", vehicle_id: TRUCK3, ...extra }, BY_RUN);
const q1 = await caseDraft();
const q2 = await caseDraft({ job_lines: LINES });
ok("⚠ a second draft of one breakdown case lands on the first (created false) — one live order per case",
  q1.created === true && q2.created === false && q2.id === q1.id);
const SRC_1 = await source(ORG, "1");
const q3 = await draft({ source: "bill", breakdown_id: CASE3, unit_kind: "truck", vehicle_id: TRUCK3, bill: bill("1", 50, SRC_1) }, BY_RUN);
ok("a bill's draft naming a case that has an order lands on that order, for the bill to be attached to it",
  q3.created === false && q3.id === q1.id &&
  (await one(`select count(*)::int n from repair_work_orders where bill_sha256=$1`, [sha("1")])).n === 0);
ok("⚠ the schema refuses a second live order on one case when written around the functions",
  (await code(() => db.query(`insert into repair_work_orders (org_id, unit_kind, vehicle_id, source, breakdown_id, drafted_by_kind, drafted_by_user)
     values ($1,'truck',$2,'case',$3,'user',$4)`, [ORG, TRUCK3, CASE3, ANA]))) === "23505");
await act(q1.id, q1.version, "cancelled");
ok("a cancelled order frees its case: the next draft opens a new order", (await caseDraft()).created === true);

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
  ok(`⚠ ${role} cannot call draft_repair_work_order`,
    (await asClient(role, `select draft_repair_work_order($1::uuid, $2::uuid, null, '{}'::jsonb)`, [ORG, ANA])).error === "42501");
  ok(`⚠ ${role} cannot call act_on_repair_work_order`,
    (await asClient(role, `select act_on_repair_work_order($1::uuid, $2::uuid, null, $3::uuid, 1, 'note', '{}'::jsonb)`, [ORG, ANA, t.id])).error === "42501");
  for (const [fn, call] of [
    ["repair_wo_check_fleetpal_fields", `select repair_wo_check_fleetpal_fields('HIGH', 'SCHEDULED')`],
    ["repair_wo_started", `select repair_wo_started('2026-12-08T14:30:00Z')`],
    ["repair_wo_assert_fleetpal_fields", `select repair_wo_assert_fleetpal_fields('HIGH', 'SCHEDULED', now())`],
    ["repair_wo_fleetpal_id", `select repair_wo_fleetpal_id('{"fleetpal_work_order_id":"wo-1"}'::jsonb, 'fleetpal_work_order_id')`],
  ]) ok(`⚠ ${role} cannot call ${fn}`, (await asClient(role, call)).error === "42501");
  for (const t of ["repair_work_orders", "repair_work_order_events"]) {
    const r = await asClient(role, `select count(*)::int n from ${t}`);
    ok(`${role} reads nothing from ${t}`, r.error === null && r.rows[0]?.n === 0, JSON.stringify(r));
  }
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
