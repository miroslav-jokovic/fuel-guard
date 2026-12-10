// Silvicom 360 — migration 0770 (lane M audit #2, #5; MAIN's "RED answers" Q1–Q3, 2026-12-09):
// a repair bill that keeps failing is given up on after ten tries and kept; a file the gateway can never store is
// skipped on its third timeout; and a dispatcher's own address can never be read for repair bills.
//
// What this proves, case by case:
//   · the strip: rows the old door allowed (repair_bills on a dispatcher's address) lose that purpose when 0770
//     applies — deleted when nothing remains — each with one `changed` event and NO actor; other rows untouched;
//   · the door now refuses repair_bills on any address the roster derives (22023), and still adds maintenance's;
//   · `mail_attachment_inbox_note_failure`: counts, keeps the reason, sets given_up_at at the 10th failure and not
//     before, names its org (another org's row is not touched), and is the service role's only;
//   · `mailgw_note_attachment_skip`: skip false, false, then true on the 3rd timeout of the same attachment, per
//     attachment; refused for a mailbox not read for repair bills; the gateway's only;
//   · the new table is closed to browsers (RLS, no policy) and the gateway has no table privilege on it.
// Fixtures are invented (the repository is public).
//
// Run:  node supabase/tests/mail-bill-inbox-attempts.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const THIS = "0770_bill_inbox_attempts_and_skips.sql";
const MIGRATIONS = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();
if (!MIGRATIONS.includes(THIS)) { console.error(`${THIS} not found`); process.exit(1); }

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;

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
  create schema if not exists extensions; create schema if not exists partman;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`);
const apply = async (f) => {
  try { await db.exec(readFileSync(join(SUPA, "migrations", f), "utf8").replace(/create extension if not exists pgcrypto;?/gi, "")); }
  catch (e) { console.error(`migration ${f} failed: ${e.message}`); process.exit(1); }
};
const before = MIGRATIONS.filter((f) => f < THIS);
const after = MIGRATIONS.filter((f) => f > THIS);
for (const f of before) await apply(f);

const as = (role) => async (sql, params = []) => {
  await db.exec(`set role ${role}`);
  try { return { rows: (await db.query(sql, params)).rows }; }
  catch (e) { return { error: e.code ?? e.message, message: e.message }; }
  finally { await db.exec("reset role"); }
};
const gw = as("mail_gateway");
const sr = as("service_role");
const au = as("authenticated");

const ORG = "00000000-0000-0000-0000-00000000a001";
const OTHER = "00000000-0000-0000-0000-00000000b001";
const U = { ann: "00000000-0000-0000-0000-0000000000a1", bob: "00000000-0000-0000-0000-0000000000b2",
            tom: "00000000-0000-0000-0000-0000000000f1", adm: "00000000-0000-0000-0000-0000000000ad",
            oli: "00000000-0000-0000-0000-0000000000c3" };
await db.exec(`
  insert into organizations (id, name) values ('${ORG}', 'Carrier'), ('${OTHER}', 'Other carrier');
  insert into auth.users (id, email) values ('${U.ann}', 'ann@carrier.com'), ('${U.bob}', 'bob@carrier.com'),
    ('${U.tom}', 'tom@carrier.com'), ('${U.adm}', 'admin@carrier.com'), ('${U.oli}', 'oli@other.com');
  insert into memberships (org_id, user_id, role) values
    ('${ORG}', '${U.ann}', 'dispatcher'), ('${ORG}', '${U.bob}', 'dispatcher'), ('${ORG}', '${U.tom}', 'dispatcher'),
    ('${ORG}', '${U.adm}', 'admin'), ('${OTHER}', '${U.oli}', 'admin');
  insert into tms_dispatchers (org_id, provider, external_id, user_id, is_system, is_active) values
    ('${ORG}', 'mcleod', 'ann', '${U.ann}', false, true), ('${ORG}', 'mcleod', 'bob', '${U.bob}', false, true);
  insert into mail_gateway_config (org_id, enabled, mail_domains) values ('${ORG}', true, '{carrier.com}');
  -- What the OLD door allowed (0738's matrix pinned it): repair_bills on two dispatchers' own addresses, and
  -- maintenance's mailbox, which is no dispatcher's.
  insert into mail_gateway_list (org_id, mailbox, kind, purposes, owner_user_id, updated_by) values
    ('${ORG}', 'ann@carrier.com', 'added', '{repair_bills}', null, '${U.adm}'),
    ('${ORG}', 'bob@carrier.com', 'added', '{broker_mail,repair_bills}', '${U.bob}', '${U.adm}'),
    ('${ORG}', 'bills@carrier.com', 'added', '{repair_bills}', null, '${U.adm}');
`);
await apply(THIS);
for (const f of after) await apply(f);

// ── 1. the strip ────────────────────────────────────────────────────────────────────────────────
console.log("\nthe strip: repair_bills leaves a dispatcher's own address, logged with no actor");
const list = await all(`select mailbox, purposes from mail_gateway_list where org_id = $1 order by mailbox`, [ORG]);
ok("a dispatcher's row left with nothing is deleted; one with broker_mail keeps only that; maintenance's is untouched",
  JSON.stringify(list) === JSON.stringify([
    { mailbox: "bills@carrier.com", purposes: ["repair_bills"] },
    { mailbox: "bob@carrier.com", purposes: ["broker_mail"] },
  ]), JSON.stringify(list));
const ev = await all(`select mailbox, action, purposes, owner_user_id, actor_user_id from mail_gateway_list_events order by mailbox`);
ok("one `changed` event per stripped row, purposes = what remains, actor NULL (no person did it)",
  JSON.stringify(ev) === JSON.stringify([
    { mailbox: "ann@carrier.com", action: "changed", purposes: [], owner_user_id: null, actor_user_id: null },
    { mailbox: "bob@carrier.com", action: "changed", purposes: ["broker_mail"], owner_user_id: U.bob, actor_user_id: null },
  ]), JSON.stringify(ev));

// ── 2. the door ─────────────────────────────────────────────────────────────────────────────────
console.log("\nthe admin's door refuses repair_bills on a dispatcher's address");
const setMb = (mailbox, purposes, owner = null, actor = U.adm, org = ORG) =>
  sr(`select mail_gateway_set_mailbox($1, $2, $3, $4::text[], $5) r`, [org, actor, mailbox, purposes, owner]);
ok("repair_bills on a dispatcher's address is refused (22023)", (await setMb("ann@carrier.com", ["repair_bills"])).error === "22023");
ok("…also beside broker_mail", (await setMb("bob@carrier.com", ["broker_mail", "repair_bills"], U.bob)).error === "22023");
ok("broker_mail alone on a dispatcher's address is still allowed", !(await setMb("bob@carrier.com", ["broker_mail"], U.bob)).error);
ok("maintenance's mailbox (no dispatcher's) is still added for repair_bills", !(await setMb("tom@carrier.com", ["repair_bills"])).error);
ok("a refused call wrote no event", (await one(`select count(*)::int n from mail_gateway_list_events where actor_user_id is not null`)).n === 1);
ok("the door still writes its member as the actor", (await one(`select actor_user_id a from mail_gateway_list_events where mailbox = 'tom@carrier.com'`)).a === U.adm);

// ── 3. failures counted, given up at ten ─────────────────────────────────────────────────────────
console.log("\nan inbox row that keeps failing is given up on at the 10th failure, and kept");
const rowOf = async (org, msg) => (await one(
  `insert into mail_attachment_inbox (org_id, mailbox, internet_message_id, received_at, content_type, size_bytes, sha256, bytes)
   values ($1, 'bills@carrier.com', $2, now(), 'application/pdf', 5, encode(sha256('%PDF-'::bytea), 'hex'), '%PDF-'::bytea) returning id`, [org, msg])).id;
const R1 = await rowOf(ORG, "<r1@shop.test>");
const R2 = await rowOf(OTHER, "<r2@shop.test>");
const note = (org, id, err) => sr(`select mail_attachment_inbox_note_failure($1, $2, $3) r`, [org, id, err]);
const fresh = await one(`select attempts, last_error, given_up_at from mail_attachment_inbox where id = $1`, [R1]);
ok("a new row starts at 0 attempts, no reason, not given up", fresh.attempts === 0 && fresh.last_error === null && fresh.given_up_at === null);
let out;
for (let i = 1; i <= 9; i++) out = (await note(ORG, R1, `intake: upload_failed ${i}`)).rows?.[0]?.r;
ok("nine failures: counted, not given up", out?.attempts === 9 && out?.given_up === false, JSON.stringify(out));
out = (await note(ORG, R1, "intake: upload_failed 10")).rows?.[0]?.r;
const tenth = await one(`select attempts, last_error, given_up_at from mail_attachment_inbox where id = $1`, [R1]);
ok("the tenth: given up, the last reason kept, the row still there", out?.given_up === true && tenth.attempts === 10 && tenth.last_error === "intake: upload_failed 10" && tenth.given_up_at !== null, JSON.stringify(tenth));
out = (await note(ORG, R1, "again")).rows?.[0]?.r;
const eleventh = await one(`select given_up_at from mail_attachment_inbox where id = $1`, [R1]);
ok("a later failure keeps the first given-up time", out?.attempts === 11 && +eleventh.given_up_at === +tenth.given_up_at);
ok("a blank reason is written as 'unknown', a long one is cut to 500",
  (await note(ORG, R1, "   ")).rows && (await one(`select last_error e from mail_attachment_inbox where id = $1`, [R1])).e === "unknown"
  && (await note(ORG, R1, "x".repeat(900))).rows && (await one(`select length(last_error) n from mail_attachment_inbox where id = $1`, [R1])).n === 500);
ok("another org's row is not touched through this org (answers null)",
  (await note(ORG, R2, "nope")).rows?.[0]?.r === null && (await one(`select attempts from mail_attachment_inbox where id = $1`, [R2])).attempts === 0);
ok("the browser and the gateway cannot call it",
  (await au(`select mail_attachment_inbox_note_failure('${ORG}', '${R1}', 'x')`)).error === "42501" && (await gw(`select mail_attachment_inbox_note_failure('${ORG}', '${R1}', 'x')`)).error === "42501");
ok("the mover's queue index exists, over rows not given up",
  /WHERE \(given_up_at IS NULL\)/.test((await one(`select indexdef d from pg_indexes where indexname = 'mail_attachment_inbox_queue_idx'`))?.d ?? ""));

// ── 4. the gateway's skip ──────────────────────────────────────────────────────────────────────
console.log("\na file the gateway can never store is skipped on its third timeout");
const cycle = (await gw(`select mailgw_begin_cycle('abc1234') r`)).rows?.[0]?.r?.cycle_id;
ok("a cycle starts (the gateway holds the lease)", typeof cycle === "string");
const skip = (mailbox, att, msg = "<big@shop.test>") =>
  gw(`select mailgw_note_attachment_skip($1, $2, $3, $4, '2026-12-09T15:00:00Z', 'invoice.pdf') r`, [cycle, mailbox, msg, att]);
const s1 = (await skip("bills@carrier.com", "att-1")).rows?.[0]?.r;
const s2 = (await skip("BILLS@carrier.com", "att-1")).rows?.[0]?.r;
const s3 = (await skip("bills@carrier.com", "att-1")).rows?.[0]?.r;
ok("first and second timeout: keep trying; third: skip", s1?.skip === false && s2?.skip === false && s3?.skip === true && s3?.timeouts === 3, JSON.stringify([s1, s2, s3]));
ok("a fourth stays skipped", (await skip("bills@carrier.com", "att-1")).rows?.[0]?.r?.skip === true);
ok("each attachment is counted on its own", (await skip("bills@carrier.com", "att-2")).rows?.[0]?.r?.timeouts === 1);
const t = await one(`select mailbox, received_at, file_name, skipped_at from mail_attachment_timeouts where attachment_id = 'att-1'`);
ok("the skipped file keeps what Mail reading shows: mailbox (lower-cased), received time, file name", t.mailbox === "bills@carrier.com" && t.file_name === "invoice.pdf" && t.skipped_at !== null && t.received_at !== null);
ok("a mailbox not read for repair bills is refused (42501)", (await skip("ann@carrier.com", "att-9")).error === "42501");
ok("service_role and the browser cannot call it",
  (await sr(`select mailgw_note_attachment_skip('${cycle}', 'bills@carrier.com', '<m>', 'a', now(), null)`)).error === "42501"
  && (await au(`select mailgw_note_attachment_skip('${cycle}', 'bills@carrier.com', '<m>', 'a', now(), null)`)).error === "42501");
const dml = async (role, priv) => (await one(`select has_table_privilege($1, 'public.mail_attachment_timeouts', $2) x`, [role, priv])).x;
ok("the gateway holds no privilege on the table (its only way in is the door)",
  !(await Promise.all(["select", "insert", "update", "delete"].map((p) => dml("mail_gateway", p)))).some(Boolean));
ok("a browser role reads nothing (RLS, no policy)", ((await au(`select * from mail_attachment_timeouts`)).rows ?? []).length === 0);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
