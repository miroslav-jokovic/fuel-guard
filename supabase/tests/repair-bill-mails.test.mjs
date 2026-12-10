// Silvicom 360 — the repair bill mail ledger (migration 0743, REPAIR-WORKER-PLAN RW-B3a, D-RW23/D-RW35).
//
// What the database promises before the opener is written against it: one row per (org, message, SHA-256), so the
// mover delivering the same file twice settles once (RW-M2's rule 1); the same bytes from another mail are a
// `duplicate` of the first, decided at insert and never later; a settled outcome (duplicate, drafted, attached,
// handed off) is final; the columns naming the file never change; each outcome carries what it means (a work
// order, a reason, an error); a document source of another tenant cannot be named; no browser can touch any of
// it. Every fixture is invented (the repository is public).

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
const code = async (fn) => {
  try { await fn(); return null; } catch (e) { return e.code ?? String(e.message); }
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

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Carrier A') returning id`)).id;
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Carrier B') returning id`)).id;
const CLERK = (await one(`insert into auth.users (email) values ('clerk@example.test') returning id`)).id;
const TRUCK = (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,'T100',150) returning id`, [ORG])).id;
const sha = (c) => c.repeat(64);
const source = async (org, c) =>
  (await one(`insert into document_sources (org_id, origin, origin_ref, storage_path, sha256, mime, byte_size, page_count)
              values ($1,'email',$2,$3,$4,'application/pdf',1000,1) returning id`,
             [org, `<msg-${c}@example.test>`, `${org}/${c}.pdf`, sha(c)])).id;
const SRC_A = await source(ORG, "a");
const SRC_B = await source(ORG, "b");
const THEIR_SRC = await source(OTHER, "e");
const WO = (await one(
  `insert into repair_work_orders (org_id, unit_kind, vehicle_id, source, drafted_by_kind, drafted_by_user)
   values ($1,'truck',$2,'person','user',$3) returning id`, [ORG, TRUCK, CLERK])).id;

const record = async ({ org = ORG, mailbox = "Shop@Example.test", msg, at = "2026-12-01T15:00:00Z", name = "bill.pdf", c, src }) =>
  one(`select * from record_repair_bill_mail($1,$2,$3,$4,$5,$6,$7)`, [org, mailbox, msg, at, name, sha(c), src]);

// ── one row per (org, message, SHA-256): the mover's second delivery settles once ───────────────────
const first = await record({ msg: "<m1@example.test>", c: "a", src: SRC_A });
ok("a new file is recorded as received", first.created === true && first.state === "received" && first.duplicate_of === null,
  JSON.stringify(first));
const again = await record({ msg: "<m1@example.test>", c: "a", src: SRC_A });
ok("the same message and bytes again return the same row, not a new one",
  again.created === false && again.id === first.id && again.state === "received", JSON.stringify(again));
ok("…and exactly one row exists for it",
  (await one(`select count(*)::int n from repair_bill_mails where org_id=$1 and file_sha256=$2`, [ORG, sha("a")])).n === 1);
ok("the mailbox is stored lower-case",
  (await one(`select mailbox from repair_bill_mails where id=$1`, [first.id])).mailbox === "shop@example.test");

// ── the same bytes from another mail: a duplicate of the first, final at once ───────────────────────
const fwd = await record({ msg: "<m2-forwarded@example.test>", c: "a", src: SRC_A });
ok("the same bytes in another mail are a duplicate of the first row",
  fwd.created === true && fwd.state === "duplicate" && fwd.duplicate_of === first.id, JSON.stringify(fwd));
ok("a duplicate is settled at insert",
  (await one(`select settled_at is not null s from repair_bill_mails where id=$1`, [fwd.id])).s === true);
const fwd2 = await record({ msg: "<m3-forwarded@example.test>", c: "a", src: SRC_A });
ok("a third copy points at the first row, never at a duplicate", fwd2.duplicate_of === first.id, JSON.stringify(fwd2));
ok("⚠ a settled duplicate cannot be reopened",
  (await code(() => db.query(`update repair_bill_mails set state='received', duplicate_of=null, settled_at=null where id=$1`, [fwd.id]))) === "RB002");

// ── two bills in one mail are two rows ──────────────────────────────────────────────────────────────
const second = await record({ msg: "<m1@example.test>", c: "b", src: SRC_B, name: "bill-2.pdf" });
ok("a second file in the same mail is its own row", second.created === true && second.state === "received" && second.id !== first.id);

// ── only this org's document source can be named ────────────────────────────────────────────────────
ok("⚠ another organization's document source is refused",
  (await code(() => record({ msg: "<m9@example.test>", c: "e", src: THEIR_SRC }))) === "RB001");
ok("⚠ an unknown document source is refused",
  (await code(() => record({ msg: "<m9@example.test>", c: "f", src: "00000000-0000-4000-8000-000000000000" }))) === "RB001");
const theirs = await record({ org: OTHER, msg: "<m1@example.test>", c: "a", src: (await source(OTHER, "a")) });
ok("the same message and bytes in another organization are that organization's own, not a duplicate",
  theirs.created === true && theirs.state === "received", JSON.stringify(theirs));

// ── each outcome carries what it means ─────────────────────────────────────────────────────────────
const upd = (id, set, params = []) => code(() => db.query(`update repair_bill_mails set ${set} where id=$1`, [id, ...params]));
ok("⚠ failed needs an error", (await upd(first.id, "state='failed'")) === "23514");
ok("failed with an error, tried again later",
  (await upd(first.id, "state='failed', error='read timed out', attempts=attempts+1, last_tried_at=now()")) === null);
ok("failed may move back to received", (await upd(first.id, "state='received', error=null")) === null);
ok("⚠ drafted needs its work order", (await upd(first.id, "state='drafted', settled_at=now()")) === "23514");
ok("⚠ handed_off needs a reason", (await upd(first.id, "state='handed_off', settled_at=now()")) === "23514");
ok("⚠ a settled outcome needs its time", (await upd(first.id, "state='handed_off', hand_off_reason='nothing_open'")) === "23514");
ok("⚠ a work order is named only on drafted or attached",
  (await upd(first.id, "repair_work_order_id=$2", [WO])) === "23514");
ok("⚠ duplicate is never set by an update",
  (await upd(second.id, "state='duplicate', duplicate_of=$2, settled_at=now()", [first.id])) === "RB003");
ok("drafted with its work order settles",
  (await upd(first.id, "state='drafted', repair_work_order_id=$2, settled_at=now()", [WO])) === null);
ok("⚠ a drafted bill cannot become a hand-off afterwards",
  (await upd(first.id, "state='handed_off', repair_work_order_id=null, hand_off_reason='x'")) === "RB002");
ok("handed off with a reason settles",
  (await upd(second.id, "state='handed_off', hand_off_reason='nothing_open', settled_at=now()")) === null);
ok("⚠ a hand-off's reason cannot be rewritten", (await upd(second.id, "hand_off_reason='other'")) === "RB002");

// ── the columns naming the file never change ───────────────────────────────────────────────────────
const open = await record({ msg: "<m4@example.test>", c: "c", src: await source(ORG, "c") });
for (const [col, val] of [
  ["org_id", OTHER], ["mailbox", "x@example.test"], ["internet_message_id", "<other@example.test>"],
  ["file_sha256", sha("d")], ["document_source_id", SRC_B], ["received_at", "2026-01-01T00:00:00Z"],
  ["first_seen_at", "2026-01-01T00:00:00Z"],
]) ok(`⚠ ${col} cannot change`, (await upd(open.id, `${col}=$2`, [val])) === "RB003");
ok("⚠ an open row cannot be turned into a duplicate later", (await upd(open.id, "state='duplicate', settled_at=now()")) === "RB004");
ok("the run id is set once the run opens", (await upd(open.id, "run_id=gen_random_uuid()")) === null);

<<<<<<< HEAD
// ── 0771: a hand-off names the Follow-ups case it went to ─────────────────────────────────────────────
const followUp = async (org) => (await one(
  `insert into follow_ups (org_id, rule_key, category, severity, subject_kind, subject_samsara_id, first_at, last_at)
   values ($1, 'play:repair_bills', 'maintenance', 'normal', 'truck', 'unit-1', now(), now()) returning id`, [org])).id;
const CASE = await followUp(ORG);
const THEIR_CASE = await followUp(OTHER);
const billA = await record({ msg: "<m5@example.test>", c: "1", src: await source(ORG, "1") });
const billB = await record({ msg: "<m6@example.test>", c: "2", src: await source(ORG, "2") });
ok("⚠ only a handed-off row names a case", (await upd(billA.id, "follow_up_id=$2", [CASE])) === "23514");
ok("⚠ another organization's case is refused",
  (await upd(billA.id, "state='handed_off', hand_off_reason='nothing_open', settled_at=now(), follow_up_id=$2", [THEIR_CASE])) === "RB005");
ok("⚠ an unknown case is refused",
  (await upd(billA.id, "state='handed_off', hand_off_reason='nothing_open', settled_at=now(), follow_up_id=$2",
    ["00000000-0000-4000-8000-000000000000"])) === "RB005");
ok("a hand-off names its case in the settling update",
  (await upd(billA.id, "state='handed_off', hand_off_reason='nothing_open', settled_at=now(), follow_up_id=$2", [CASE])) === null);
ok("a second bill on the same case names the same case",
  (await upd(billB.id, "state='handed_off', hand_off_reason='no_match', settled_at=now(), follow_up_id=$2", [CASE])) === null);
ok("⚠ the case a settled bill went to cannot change", (await upd(billA.id, "follow_up_id=null")) === "RB002");
const onCase = await one(`select count(*)::int n from repair_bill_mails where org_id=$1 and follow_up_id=$2`, [ORG, CASE]);
ok("the desk reads one line per bill on the case, neither overwriting the other", onCase.n === 2, JSON.stringify(onCase));
ok("a hand-off without a case still settles (rows before 0771, or no case id recorded)",
  (await one(`select follow_up_id from repair_bill_mails where id=$1`, [second.id])).follow_up_id === null);
=======
// ── 0761: a file intake refused is recorded without a source, and only ever ends with a person ────────
const refused = async ({ org = ORG, msg, c, why = "too_small" }) =>
  one(`select * from record_refused_repair_bill_mail($1,'shop@example.test',$2,'2026-12-02T15:00:00Z','logo.png',$3,$4)`,
    [org, msg, sha(c), why]);
const logo = await refused({ msg: "<r1@example.test>", c: "f" });
const logoRow = await one(`select * from repair_bill_mails where id=$1`, [logo.id]);
ok("a refused file is recorded received, with its refusal and no source",
  logo.created === true && logo.state === "received" && logoRow.document_source_id === null && logoRow.intake_refusal === "too_small",
  JSON.stringify(logoRow));
const logoAgain = await refused({ msg: "<r1@example.test>", c: "f" });
ok("the same refused message and bytes again return the same row", logoAgain.id === logo.id && logoAgain.created === false);
const logoElsewhere = await refused({ msg: "<r2@example.test>", c: "f" });
ok("the same refused bytes in another mail are a duplicate of the first (one logo, one person)",
  logoElsewhere.state === "duplicate" && logoElsewhere.duplicate_of === logo.id, JSON.stringify(logoElsewhere));
ok("⚠ a row cannot carry neither a source nor a refusal",
  (await code(() => db.query(`insert into repair_bill_mails (org_id, mailbox, internet_message_id, received_at, file_sha256)
    values ($1,'a@example.test','<n1@example.test>',now(),$2)`, [ORG, sha("7")]))) === "23514");
ok("⚠ a row cannot carry both a source and a refusal",
  (await code(() => db.query(`insert into repair_bill_mails (org_id, mailbox, internet_message_id, received_at, file_sha256, document_source_id, intake_refusal)
    values ($1,'a@example.test','<n2@example.test>',now(),$2,$3,'too_small')`, [ORG, sha("8"), SRC_B]))) === "23514");
ok("⚠ the refusal is part of the file's name and cannot change", (await upd(logo.id, "intake_refusal='decode_failed'")) === "RB003");
ok("⚠ a refused file is never handed off for another reason",
  (await upd(logo.id, "state='handed_off', hand_off_reason='nothing_open', settled_at=now()")) === "23514");
ok("⚠ a refused file is never drafted",
  (await upd(logo.id, "state='drafted', repair_work_order_id=$2, settled_at=now()", [WO])) === "23514");
ok("a refused file may fail and be tried again", (await upd(logo.id, "state='failed', error='case did not open'")) === null);
ok("a refused file settles handed_off with reason intake_refused",
  (await upd(logo.id, "state='handed_off', hand_off_reason='intake_refused', error=null, settled_at=now()")) === null);
ok("⚠ a refusal is a code, not a sentence",
  (await code(() => refused({ msg: "<r3@example.test>", c: "9", why: "The image is too small" }))) === "23514");
>>>>>>> origin/main

// ── no browser can touch any of it ─────────────────────────────────────────────────────────────────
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
  ok(`⚠ ${role} cannot call record_repair_bill_mail`,
    (await asClient(role, `select * from record_repair_bill_mail($1,'a@example.test','<x>',now(),null,$2,$3)`,
      [ORG, sha("a"), SRC_A])).error === "42501");
  const r = await asClient(role, `select count(*)::int n from repair_bill_mails`);
  ok(`${role} reads nothing from repair_bill_mails`, r.error === null && r.rows[0]?.n === 0, JSON.stringify(r));
}
for (const role of ["anon", "authenticated"]) {
  ok(`⚠ ${role} cannot call record_refused_repair_bill_mail`,
    (await asClient(role, `select * from record_refused_repair_bill_mail($1,'a@example.test','<y>',now(),null,$2,'too_small')`,
      [ORG, sha("a")])).error === "42501");
}
ok("the service role may call record_refused_repair_bill_mail",
  (await asClient("service_role", `select * from record_refused_repair_bill_mail($1,'a@example.test','<svc2@example.test>',now(),null,$2,'too_small')`,
    [ORG, sha("b")])).error === null);
ok("the service role may call record_repair_bill_mail",
  (await asClient("service_role", `select * from record_repair_bill_mail($1,'a@example.test','<svc@example.test>',now(),null,$2,$3)`,
    [ORG, sha("a"), SRC_A])).error === null);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
