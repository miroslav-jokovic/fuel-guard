// Silvicom 360 — the mail gateway's ONE list with purposes, and the repair-bill inbox (migration 0738, RW-M1;
// docs/plans/architecture/REPAIR-WORKER-PLAN.md D-RW22, D-RW23, Q-RW14 (a)).
//
// What this proves, case by case (the plan's RW-M1 row and the build brief's §M):
//   · an added mailbox appears in the cycle's list with its purpose; a removed derived one does not;
//   · only the admin's door writes the list, and every change is one audited event with its person;
//   · only `mail_gateway` writes the inbox, and only for a `repair_bills` mailbox; a dispatcher's (broker_mail)
//     mailbox is refused, and a repair_bills mailbox can never become broker-mail rows;
//   · the same SHA-256 of the same message twice is a no-op; the SHA-256 is the database's own;
//   · the inbox's content types and 25 MB cap are document intake's own (FORMAT_MIMES, INTAKE_LIMITS).
// The purpose/kind/action words are written out below, once: the shared contract gains them in RW-M2 with their
// first reader (a contract naming the new column in this merge would be the reader lint:migration-ordering refuses),
// and RW-M2 moves these three comparisons onto the contract's constants.
// The seeder pin (`rls.test.mjs` builds a row of each new table) is the RLS matrix's job and lives there.
//
// Setup as mail-gateway-door.test.mjs: the platform's default ACL first, so "cannot" is never free; the gateway's
// cases run AS mail_gateway and the API's AS service_role (`set role`).
//
// Run:  node supabase/tests/mail-reading-list.test.mjs   (needs packages/shared/dist: pnpm --filter @silvicom/shared build:rn)
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  FORMAT_MIMES, INTAKE_LIMITS, MAIL_GATEWAY_LIST_ACTIONS, MAIL_GATEWAY_LIST_KINDS, MAIL_GATEWAY_PURPOSES, mailGatewayCycleStartSchema,
} from "../../packages/shared/dist/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const MIGRATIONS = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();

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
for (const f of MIGRATIONS) {
  try { await db.exec(readFileSync(join(SUPA, "migrations", f), "utf8").replace(/create extension if not exists pgcrypto;?/gi, "")); }
  catch (e) { console.error(`migration ${f} failed: ${e.message}`); process.exit(1); }
}

const as = (role) => async (sql, params = []) => {
  await db.exec(`set role ${role}`);
  try { return { rows: (await db.query(sql, params)).rows }; }
  catch (e) { return { error: e.code ?? e.message, message: e.message }; }
  finally { await db.exec("reset role"); }
};
const gw = as("mail_gateway");
const sr = as("service_role");
const au = as("authenticated");

// ── 1. the contract's words are the CHECKs' words ────────────────────────────────────────────────
console.log("\nvocabularies: the CHECKs agree with each other and with document intake");
const checks = async (table) => (await all(`select pg_get_constraintdef(c.oid) d from pg_constraint c join pg_class t on t.oid = c.conrelid
                                              where t.relname = $1 and c.contype = 'c'`, [table])).map((r) => r.d);
const words = (def) => [...def.matchAll(/'([a-z_/.-]+)'::text/g)].map((m) => m[1]).sort();
const sorted = (xs) => JSON.stringify([...xs].sort());
for (const table of ["mail_gateway_list", "mail_gateway_list_events", "mail_gateway_mailboxes"]) {
  const d = (await checks(table)).find((s) => s.includes("purposes <@"));
  ok(`${table}.purposes: CHECK = ${sorted(MAIL_GATEWAY_PURPOSES)}`, d && sorted(words(d)) === sorted(MAIL_GATEWAY_PURPOSES), d);
}
const kindCheck = (await checks("mail_gateway_list")).find((s) => s.includes("kind = ANY"));
ok(`mail_gateway_list.kind: CHECK = ${sorted(MAIL_GATEWAY_LIST_KINDS)}`, kindCheck && sorted(words(kindCheck)) === sorted(MAIL_GATEWAY_LIST_KINDS), kindCheck);
const actionCheck = (await checks("mail_gateway_list_events")).find((s) => s.includes("action = ANY"));
ok(`mail_gateway_list_events.action: CHECK = ${sorted(MAIL_GATEWAY_LIST_ACTIONS)}`, actionCheck && sorted(words(actionCheck)) === sorted(MAIL_GATEWAY_LIST_ACTIONS), actionCheck);
const typeCheck = (await checks("mail_attachment_inbox")).find((s) => s.includes("content_type = ANY"));
const intakeTypes = Object.values(FORMAT_MIMES).flat();
ok(`mail_attachment_inbox.content_type = every FORMAT_MIMES type intake reads (${intakeTypes.length})`,
  typeCheck && sorted(words(typeCheck)) === sorted(intakeTypes), typeCheck);
const sizeCheck = (await checks("mail_attachment_inbox")).find((s) => s.includes("size_bytes >="));
ok(`mail_attachment_inbox's cap = INTAKE_LIMITS.maxBytes (${INTAKE_LIMITS.maxBytes})`, sizeCheck?.includes(`size_bytes <= ${INTAKE_LIMITS.maxBytes}`), sizeCheck);

// ── 2. who may call what ─────────────────────────────────────────────────────────────────────────
console.log("\nwho may call what");
const can = async (role, sig) => (await one(`select has_function_privilege($1, $2, 'execute') x`, [role, sig])).x;
const ATTACH = "mailgw_record_attachment(uuid, text, text, timestamptz, text, text, bytea)";
const SET = "mail_gateway_set_mailbox(uuid, uuid, text, text[], uuid)";
const REMOVE = "mail_gateway_remove_mailbox(uuid, uuid, text, boolean)";
const LIST = "mailgw_mailbox_list(uuid)";
ok("mailgw_record_attachment: mail_gateway only", await can("mail_gateway", ATTACH) && !(await can("service_role", ATTACH)) && !(await can("authenticated", ATTACH)) && !(await can("anon", ATTACH)));
for (const sig of [SET, REMOVE, LIST]) {
  ok(`${sig.split("(")[0]}: service_role only — not the gateway, not a browser`,
    await can("service_role", sig) && !(await can("mail_gateway", sig)) && !(await can("authenticated", sig)) && !(await can("anon", sig)));
}
const dml = async (role, table, priv) => (await one(`select has_table_privilege($1, $2, $3) x`, [role, `public.${table}`, priv])).x;
ok("mail_gateway holds no privilege on the three new tables (its only way in is mailgw_record_attachment)",
  !(await Promise.all(["mail_gateway_list", "mail_gateway_list_events", "mail_attachment_inbox"].flatMap((t) =>
    ["select", "insert", "update", "delete"].map((p) => dml("mail_gateway", t, p))))).some(Boolean));

// ── 3. the list ──────────────────────────────────────────────────────────────────────────────────
const ORG = "00000000-0000-0000-0000-00000000a001";
const OTHER = "00000000-0000-0000-0000-00000000b001";
const U = { ann: "00000000-0000-0000-0000-0000000000a1", bob: "00000000-0000-0000-0000-0000000000b2", eve: "00000000-0000-0000-0000-0000000000e5",
            tom: "00000000-0000-0000-0000-0000000000f1", fay: "00000000-0000-0000-0000-0000000000f6", adm: "00000000-0000-0000-0000-0000000000ad" };
await db.exec(`
  insert into organizations (id, name) values ('${ORG}', 'Carrier'), ('${OTHER}', 'Other carrier');
  insert into auth.users (id, email) values
    ('${U.ann}', 'Ann@Carrier.com'), ('${U.bob}', 'bob@carrier.com'), ('${U.eve}', 'eve@carrier.com'),
    ('${U.tom}', 'tom@carrier.com'), ('${U.fay}', 'fay@carrier.com'), ('${U.adm}', 'admin@carrier.com');
  insert into memberships (org_id, user_id, role) values
    ('${ORG}', '${U.ann}', 'dispatcher'), ('${ORG}', '${U.bob}', 'dispatcher'), ('${ORG}', '${U.eve}', 'dispatcher'),
    ('${ORG}', '${U.tom}', 'dispatcher'), ('${ORG}', '${U.adm}', 'admin'), ('${OTHER}', '${U.fay}', 'dispatcher');
  insert into tms_dispatchers (org_id, provider, external_id, user_id, is_system, is_active) values
    ('${ORG}', 'mcleod', 'ann', '${U.ann}', false, true), ('${ORG}', 'mcleod', 'eve', '${U.eve}', false, true);
  insert into mail_gateway_config (org_id, enabled, mail_domains, excluded_user_ids) values ('${ORG}', true, '{carrier.com}', '{${U.eve}}');
`);
const setMb = (mailbox, purposes, owner = null, actor = U.adm, org = ORG) =>
  sr(`select mail_gateway_set_mailbox($1, $2, $3, $4::text[], $5) r`, [org, actor, mailbox, purposes, owner]);
const removeMb = (mailbox, removed, actor = U.adm, org = ORG) =>
  sr(`select mail_gateway_remove_mailbox($1, $2, $3, $4)`, [org, actor, mailbox, removed]);
// `at` can tie between two doors called back to back (PGlite's clock); `id` is a random UUID, so a tie used to
// order them by chance and the "in order" case failed now and then (seen 2026-12-10 on PR 3285). The table is
// append-only (updates refused by trigger, no deletes here), so physical insert order breaks the tie truly.
const events = async () => all(`select mailbox, action, purposes, owner_user_id, actor_user_id from mail_gateway_list_events order by at, ctid`);
// jsonb sorts an object's keys; the list is compared field by field, in the contract's order.
const shape = (m) => m && { mailbox: m.mailbox, owner_user_id: m.owner_user_id, purposes: m.purposes };
const begin = async () => {
  const r = (await gw(`select mailgw_begin_cycle('abc1234') r`)).rows?.[0]?.r;
  return r && { ...r, mailboxes: r.mailboxes.map(shape) };
};
const end = async (cycle) => gw(`select mailgw_end_cycle($1, '{}'::jsonb, '[]'::jsonb)`, [cycle]);

console.log("\nthe list: derived dispatchers + the admin's additions − removals");
let s = await begin();
ok("before any edit, the list is the derived dispatchers, each read for broker_mail (Eve stays out by excluded_user_ids)",
  JSON.stringify(s.mailboxes) === JSON.stringify([{ mailbox: "ann@carrier.com", owner_user_id: U.ann, purposes: ["broker_mail"] }]), JSON.stringify(s.mailboxes));
ok("begin_cycle's answer parses with the gateway's schema, purposes included", JSON.stringify(mailGatewayCycleStartSchema.safeParse(s).data?.mailboxes) === JSON.stringify(s.mailboxes));
await end(s.cycle_id);

ok("adding outside our mail domains is refused (22023, Q-BMR10)", (await setMb("bills@vendor.com", ["repair_bills"])).error === "22023");
ok("an address that is not one is refused (22023)", (await setMb("thomas", ["repair_bills"])).error === "22023");
ok("no purpose is refused (22023)", (await setMb("tom@carrier.com", [])).error === "22023");
ok("an unknown purpose is refused (22023)", (await setMb("tom@carrier.com", ["everything"])).error === "22023");
ok("broker_mail without an owner is refused (22023): every broker-mail row belongs to a person", (await setMb("tom@carrier.com", ["broker_mail"])).error === "22023");
ok("an owner who is not a member is refused (22023)", (await setMb("tom@carrier.com", ["repair_bills"], U.fay)).error === "22023");
ok("an actor who is not a member is refused (22023)", (await setMb("tom@carrier.com", ["repair_bills"], null, U.fay)).error === "22023");
ok("another org without a config row is refused (P0002)", (await setMb("tom@carrier.com", ["repair_bills"], null, U.fay, OTHER)).error === "P0002");
ok("nothing refused left a row or an event", (await one(`select count(*)::int n from mail_gateway_list`)).n === 0 && (await events()).length === 0);

let r = await setMb(" Tom@Carrier.com ", ["repair_bills"]);
ok("the admin adds maintenance's mailbox for repair_bills (address trimmed and lowercased)", !r.error && r.rows[0].r.mailbox === "tom@carrier.com" && r.rows[0].r.kind === "added", JSON.stringify(r));
r = await setMb("tom@carrier.com", ["repair_bills"]);
ok("the same add again changes nothing and writes no second event", !r.error && (await events()).length === 1);
s = await begin();
ok("an added mailbox appears in the cycle's list with its purpose and no owner",
  JSON.stringify(s.mailboxes) === JSON.stringify([
    { mailbox: "ann@carrier.com", owner_user_id: U.ann, purposes: ["broker_mail"] },
    { mailbox: "tom@carrier.com", owner_user_id: null, purposes: ["repair_bills"] },
  ]), JSON.stringify(s.mailboxes));
ok("the cycle copied the purposes onto mail_gateway_mailboxes (what the door functions read)",
  JSON.stringify(await all(`select mailbox, purposes from mail_gateway_mailboxes order by mailbox`)) ===
  JSON.stringify([{ mailbox: "ann@carrier.com", purposes: ["broker_mail"] }, { mailbox: "tom@carrier.com", purposes: ["repair_bills"] }]));
const C1 = s.cycle_id;

// ── 4. the door functions honour the purposes ────────────────────────────────────────────────────
console.log("\neach door function asks for its own purpose");
const env = (o) => ({ conversation_id: "conv-1", from_address: "ops@broker.com", received_at: "2026-12-07T15:00:00Z",
  subject: "Invoice", addressed_directly: true, was_candidate: false, body_was_read: false, tokens: [], ...o });
r = await gw(`select mailgw_record_messages($1, $2::jsonb) n`, [C1, JSON.stringify([env({ mailbox: "tom@carrier.com", internet_message_id: "<t1>" })])]);
ok("a repair_bills mailbox can never become broker-mail rows (record_messages refuses, 42501)", r.error === "42501", JSON.stringify(r));
r = await gw(`select mailgw_record_messages($1, $2::jsonb) n`, [C1, JSON.stringify([env({ mailbox: "ann@carrier.com", internet_message_id: "<a1>" })])]);
ok("a dispatcher's mailbox still records broker mail", r.rows?.[0]?.n === 1, JSON.stringify(r));

const PDF = Buffer.from("%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const attach = (cycle, mailbox, bytes, type = "application/pdf", mid = "<bill-1@vendor.com>") =>
  gw(`select mailgw_record_attachment($1, $2, $3, $4, $5, $6, $7) r`, [cycle, mailbox, mid, "2026-12-07T15:00:00Z", "invoice 1182.pdf", type, bytes]);
r = await attach(C1, "ann@carrier.com", PDF);
ok("a dispatcher's (broker_mail) mailbox is refused an attachment (42501, D-RW23)", r.error === "42501", JSON.stringify(r));
r = await attach(C1, "Tom@carrier.com", PDF);
ok("a repair_bills mailbox's PDF lands in the inbox, with the SHA-256 the database computed",
  !r.error && r.rows[0].r.stored === true && r.rows[0].r.sha256 === sha(PDF), JSON.stringify(r));
r = await attach(C1, "tom@carrier.com", PDF);
ok("the same SHA-256 of the same message again is a no-op", !r.error && r.rows[0].r.stored === false && (await one(`select count(*)::int n from mail_attachment_inbox`)).n === 1, JSON.stringify(r));
const row = await one(`select org_id, mailbox, internet_message_id, file_name, content_type, size_bytes, sha256, bytes from mail_attachment_inbox`);
ok("the row holds the org from the config row, the mailbox, the message id, the file name, the type and the exact bytes",
  row.org_id === ORG && row.mailbox === "tom@carrier.com" && row.internet_message_id === "<bill-1@vendor.com>" && row.file_name === "invoice 1182.pdf" &&
  row.content_type === "application/pdf" && row.size_bytes === PDF.length && Buffer.from(row.bytes).equals(PDF));
r = await attach(C1, "tom@carrier.com", Buffer.from("\xff\xd8\xff\xe0 jpeg", "latin1"), "IMAGE/JPEG; name=\"photo.jpg\"", "<bill-2@vendor.com>");
ok("an image is accepted; the type's case and parameters are normalised", !r.error && (await one(`select content_type from mail_attachment_inbox where internet_message_id = '<bill-2@vendor.com>'`)).content_type === "image/jpeg", JSON.stringify(r));
r = await attach(C1, "tom@carrier.com", Buffer.from("PK\x03\x04", "latin1"), "application/zip", "<bill-3@vendor.com>");
ok("any other content type is refused (23514)", r.error === "23514", JSON.stringify(r));
r = await attach(C1, "tom@carrier.com", Buffer.alloc(0), "application/pdf", "<bill-4@vendor.com>");
ok("empty bytes are refused (23514)", r.error === "23514", JSON.stringify(r));
r = await attach(C1, "tom@carrier.com", Buffer.alloc(INTAKE_LIMITS.maxBytes + 1, 0x41), "application/pdf", "<bill-5@vendor.com>");
ok("one byte over 25 MB is refused (23514)", r.error === "23514", r.error);

// RW-M2's timing proof: the gateway's login runs every statement under `statement_timeout = '15s'` (0643: `alter
// role mail_gateway set statement_timeout`), and one call carries one file. PGlite does NOT enforce
// statement_timeout (measured 2026-12-07: `pg_sleep(1)` under a 200 ms timeout returned after 1015 ms), so the
// proof is the measured time of the call — on PGlite's single-threaded WASM, slower than the real server. Two forms:
// the bytes as a binary parameter, and as the `\x…` hex text `postgres` sends a Buffer as, parsed by bytea's input
// function. What this cannot measure is the wire: in the extended protocol the timer starts when Parse arrives, so
// sending the ~50 MB Bind counts too (orchestrator-log RW-M2 §timeout).
//
// The cases assert the STORE, and print the time beside the 15 s budget; they do not fail on wall-clock time. Alone
// the binary form took 3.7–4.8 s; inside `pnpm ci:local`, twelve suites at once on one laptop, the same call took
// 32.6 s (2026-12-07) — a measure of the laptop's load, not of the function, and a gate that fails on it would fail
// on a busy runner. The measured numbers live in the step log.
const biggest = Buffer.alloc(INTAKE_LIMITS.maxBytes, 0x41);
biggest.write("%PDF-1.7\n");
const timed = async (label, mid, sql, value) => {
  const t0 = performance.now();
  const res = await gw(`select mailgw_record_attachment($1, 'tom@carrier.com', $2, now(), 'big.pdf', 'application/pdf', ${sql}) r`, [C1, mid, value]);
  const ms = Math.round(performance.now() - t0);
  console.log(`        ${label}: ${ms} ms (the gateway's budget: 15000 ms)`);
  return { res, ms };
};
for (const [label, mid, sql, value] of [
  ["25 MB as a binary parameter", "<big-bin@vendor.com>", "$3", biggest],
  ["25 MB as postgres's hex text", "<big-hex@vendor.com>", "$3::text::bytea", `\\x${biggest.toString("hex")}`],
]) {
  const { res, ms } = await timed(label, mid, sql, value);
  ok(`a 25 MB file (exactly INTAKE_LIMITS.maxBytes) is stored through the gateway's door in one call — ${label}`,
    !res.error && res.rows[0].r.stored === true, `${ms} ms ${JSON.stringify(res.error ?? "")}`);
}
await sr(`delete from mail_attachment_inbox where internet_message_id in ('<big-bin@vendor.com>', '<big-hex@vendor.com>')`);
r = await attach(C1, "nobody@carrier.com", PDF, "application/pdf", "<bill-6@vendor.com>");
ok("a mailbox not on the list is refused (42501)", r.error === "42501");
r = await attach("00000000-0000-0000-0000-000000000000", "tom@carrier.com", PDF, "application/pdf", "<bill-7@vendor.com>");
ok("outside the cycle's lease is refused (55P03)", r.error === "55P03");
ok("a browser role cannot write the inbox through the function", (await au(`select mailgw_record_attachment(null, 'tom@carrier.com', 'x', now(), null, 'application/pdf', '\\x25'::bytea)`)).error === "42501");
ok("a browser role cannot write the inbox directly (RLS, no policy)", !!(await au(`insert into mail_attachment_inbox (org_id, mailbox, internet_message_id, received_at, content_type, size_bytes, sha256, bytes)
  values ('${ORG}', 'tom@carrier.com', 'x', now(), 'application/pdf', 1, '${"0".repeat(64)}', '\\x25'::bytea)`)).error);
ok("a browser role reads nothing from the inbox", ((await au(`select * from mail_attachment_inbox`)).rows ?? []).length === 0);
r = await sr(`delete from mail_attachment_inbox where internet_message_id = '<bill-2@vendor.com>'`);
ok("service_role (the API's mover, RW-M2) purges a moved row", !r.error && (await one(`select count(*)::int n from mail_attachment_inbox`)).n === 1);
await end(C1);

// ── 5. purposes merge, owners, removals ──────────────────────────────────────────────────────────
console.log("\npurposes merge; removals; owners");
// 0771 (lane M audit #5, MAIN Q3): a dispatcher's own address is never read for repair bills (D-BMR4, D-RW23) —
// this matrix pinned the opposite until then; the refusal's own cases are in mail-bill-inbox-attempts.test.mjs.
ok("repair_bills on a dispatcher's own address is refused (22023, 0771)", (await setMb("ann@carrier.com", ["repair_bills"])).error === "22023");
ok("the admin adds broker_mail on a dispatcher's own address, naming somebody else as owner", !(await setMb("ann@carrier.com", ["broker_mail"], U.adm)).error);
ok("bob's mailbox added for broker_mail with bob as owner", !(await setMb("bob@carrier.com", ["broker_mail", "repair_bills"], U.bob)).error);
s = await begin();
ok("a derived and an added row on one address merge: both purposes, the dispatcher stays the owner",
  JSON.stringify(s.mailboxes) === JSON.stringify([
    { mailbox: "ann@carrier.com", owner_user_id: U.ann, purposes: ["broker_mail"] },
    { mailbox: "bob@carrier.com", owner_user_id: U.bob, purposes: ["broker_mail", "repair_bills"] },
    { mailbox: "tom@carrier.com", owner_user_id: null, purposes: ["repair_bills"] },
  ]), JSON.stringify(s.mailboxes));
r = await attach(s.cycle_id, "ann@carrier.com", PDF, "application/pdf", "<bill-8@vendor.com>");
ok("Ann's mailbox may still not hand over an attachment (42501)", r.error === "42501", JSON.stringify(r));
await end(s.cycle_id);

await db.exec(`update memberships set suspended_at = now() where user_id = '${U.bob}'`);
s = await begin();
ok("an added mailbox whose owner is suspended loses broker_mail and keeps repair_bills (fails closed)",
  JSON.stringify(shape(s.mailboxes.find((m) => m.mailbox === "bob@carrier.com"))) === JSON.stringify({ mailbox: "bob@carrier.com", owner_user_id: null, purposes: ["repair_bills"] }),
  JSON.stringify(s.mailboxes));
await end(s.cycle_id);
await db.exec(`update memberships set suspended_at = null where user_id = '${U.bob}'`);

ok("the admin removes Ann's (derived) mailbox", !(await removeMb("Ann@Carrier.com", true)).error);
ok("removing it twice writes one event", !(await removeMb("ann@carrier.com", true)).error && (await events()).filter((e) => e.action === "removed").length === 1);
s = await begin();
ok("a removed derived mailbox is not in the cycle's list (its added purpose went with it)", !s.mailboxes.some((m) => m.mailbox === "ann@carrier.com"), JSON.stringify(s.mailboxes));
ok("…and the gateway's registry marks it unlinked, so it is probed for 30 days (D-BMR14)",
  (await one(`select unlinked_at is not null u from mail_gateway_mailboxes where mailbox = 'ann@carrier.com'`)).u);
ok("…and the roster says why: left out on purpose", (await one(`select reason from mailgw_mailbox_roster('${ORG}') where user_id = '${U.ann}'`)).reason === "left_out");
ok("…and an unlinked mailbox is refused an attachment", (await attach(s.cycle_id, "ann@carrier.com", PDF, "application/pdf", "<bill-9@vendor.com>")).error === "42501");
await end(s.cycle_id);
ok("the admin takes the removal back", !(await removeMb("ann@carrier.com", false)).error);
s = await begin();
ok("Ann is read again — derived, broker_mail only (the removal had replaced her added purpose)",
  JSON.stringify(shape(s.mailboxes.find((m) => m.mailbox === "ann@carrier.com"))) === JSON.stringify({ mailbox: "ann@carrier.com", owner_user_id: U.ann, purposes: ["broker_mail"] }),
  JSON.stringify(s.mailboxes));
await end(s.cycle_id);
ok("taking back a removal that does not exist writes no event", !(await removeMb("nobody@carrier.com", false)).error && !(await events()).some((e) => e.mailbox === "nobody@carrier.com"));
ok("removing an added mailbox takes it off the list", !(await removeMb("tom@carrier.com", true)).error &&
  !(await all(`select * from mailgw_mailbox_list('${ORG}')`)).some((m) => m.mailbox === "tom@carrier.com"));
await db.exec(`update mail_gateway_config set mail_domains = '{}'`);
ok("emptying mail_domains reads nobody, added mailboxes included (Q-BMR10 fails closed)", (await all(`select * from mailgw_mailbox_list('${ORG}')`)).length === 0);
await db.exec(`update mail_gateway_config set mail_domains = '{carrier.com}'`);

// ── 6. the audit ─────────────────────────────────────────────────────────────────────────────────
console.log("\nevery change is one audited row with its person");
const ev = await events();
ok("the events, in order: tom added; ann added; bob added; ann removed; ann restored; tom removed",
  JSON.stringify(ev.map((e) => `${e.mailbox}:${e.action}`)) === JSON.stringify([
    "tom@carrier.com:added", "ann@carrier.com:added", "bob@carrier.com:added",
    "ann@carrier.com:removed", "ann@carrier.com:restored", "tom@carrier.com:removed"]), JSON.stringify(ev.map((e) => `${e.mailbox}:${e.action}`)));
ok("each names the admin who acted, and an add carries its purposes and owner",
  ev.every((e) => e.actor_user_id === U.adm) && JSON.stringify(ev[2].purposes) === JSON.stringify(["broker_mail", "repair_bills"]) && ev[2].owner_user_id === U.bob);
ok("changing an added mailbox's purposes is a 'changed' event",
  !(await setMb("bob@carrier.com", ["repair_bills"])).error && (await events()).at(-1).action === "changed");
ok("an event cannot be edited, even by the table's owner (append-only)",
  await db.query(`update mail_gateway_list_events set action = 'added'`).then(() => false, (e) => e.code === "42501"));
ok("service_role cannot edit an event either", (await sr(`update mail_gateway_list_events set action = 'added'`)).error === "42501");
ok("a browser role can neither write the list nor its events (RLS, no policy)",
  !!(await au(`insert into mail_gateway_list (org_id, mailbox, kind, purposes, updated_by) values ('${ORG}', 'x@carrier.com', 'added', '{repair_bills}', '${U.adm}')`)).error &&
  !!(await au(`insert into mail_gateway_list_events (org_id, mailbox, action, actor_user_id) values ('${ORG}', 'x@carrier.com', 'added', '${U.adm}')`)).error);
ok("the gateway cannot call the admin's door", (await gw(`select mail_gateway_set_mailbox('${ORG}', '${U.adm}', 'x@carrier.com', '{repair_bills}', null)`)).error === "42501");

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
