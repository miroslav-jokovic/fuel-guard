// Silvicom 360 — migration 0745 (RW-M3; docs/plans/architecture/REPAIR-WORKER-PLAN.md D-RW22, §4e's 0745 row).
//
// What this proves, case by case:
//   · `mailgw_claim_drafts` hands out (and asks to remove) drafts only for a linked mailbox read for broker_mail —
//     a mailbox that lost broker_mail after its draft was queued gets nothing, and the draft expires the old way;
//     a dispatcher's mailbox is served exactly as before;
//   · `mail_gateway_drop_addition` deletes an ADDITION and nothing else: a derived dispatcher on the same address
//     stays read, a removal is never taken back, a missing row is a no-op; each drop is ONE audited event carrying
//     the purposes that went; its refusals are 0738's doors' codes; only service_role may call it.
//
// Setup as mail-reading-list.test.mjs: the platform's default ACL first, so "cannot" is never free; the gateway's
// cases run AS mail_gateway and the API's AS service_role (`set role`).
//
// Run:  node supabase/tests/mail-gateway-drafts-purpose.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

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

const ORG = "00000000-0000-0000-0000-00000000a001";
const OTHER = "00000000-0000-0000-0000-00000000b001";
const U = { ann: "00000000-0000-0000-0000-0000000000a1", bob: "00000000-0000-0000-0000-0000000000b2", eve: "00000000-0000-0000-0000-0000000000e5",
            tom: "00000000-0000-0000-0000-0000000000f1", fay: "00000000-0000-0000-0000-0000000000f6", adm: "00000000-0000-0000-0000-0000000000ad" };
await db.exec(`
  insert into organizations (id, name) values ('${ORG}', 'Carrier'), ('${OTHER}', 'Other carrier');
  insert into auth.users (id, email) values
    ('${U.ann}', 'ann@carrier.com'), ('${U.bob}', 'bob@carrier.com'), ('${U.eve}', 'eve@carrier.com'),
    ('${U.tom}', 'tom@carrier.com'), ('${U.fay}', 'fay@carrier.com'), ('${U.adm}', 'admin@carrier.com');
  insert into memberships (org_id, user_id, role) values
    ('${ORG}', '${U.ann}', 'dispatcher'), ('${ORG}', '${U.bob}', 'dispatcher'), ('${ORG}', '${U.eve}', 'dispatcher'),
    ('${ORG}', '${U.tom}', 'dispatcher'), ('${ORG}', '${U.adm}', 'admin'), ('${OTHER}', '${U.fay}', 'dispatcher');
  insert into tms_dispatchers (org_id, provider, external_id, user_id, is_system, is_active) values
    ('${ORG}', 'mcleod', 'ann', '${U.ann}', false, true), ('${ORG}', 'mcleod', 'eve', '${U.eve}', false, true);
  insert into mail_gateway_config (org_id, enabled, mail_domains) values ('${ORG}', true, '{carrier.com}');
`);
const setMb = (mailbox, purposes, owner = null) =>
  sr(`select mail_gateway_set_mailbox($1, $2, $3, $4::text[], $5) r`, [ORG, U.adm, mailbox, purposes, owner]);
const removeMb = (mailbox, removed) => sr(`select mail_gateway_remove_mailbox($1, $2, $3, $4)`, [ORG, U.adm, mailbox, removed]);
const drop = (mailbox, actor = U.adm, org = ORG) => sr(`select mail_gateway_drop_addition($1, $2, $3) r`, [org, actor, mailbox]);
// `at` can tie between back-to-back doors; the table is append-only, so insert order breaks a tie (not a random id).
const events = async () => all(`select mailbox, action, purposes, owner_user_id, actor_user_id from mail_gateway_list_events order by at, ctid`);
const list = async () => all(`select mailbox, purposes, derived from mailgw_mailbox_list('${ORG}') order by mailbox`);
const begin = async () => (await gw(`select mailgw_begin_cycle('abc1234') r`)).rows[0].r;
const end = async (cycle) => gw(`select mailgw_end_cycle($1, '{}'::jsonb, '[]'::jsonb)`, [cycle]);
const claim = async (cycle) => { const x = await gw(`select mailgw_claim_drafts($1) w`, [cycle]); return x.error ? x : x.rows[0].w; };
const state = async (id) => one(`select state, draft_text from broker_mail_drafts where id = $1`, [id]);

// ── 1. the draft door asks for broker_mail itself ──────────────────────────────────────────────────
console.log("\nmailgw_claim_drafts: only mailboxes read for broker_mail");
ok("bob's mailbox is added for broker_mail and repair_bills, bob its owner", !(await setMb("bob@carrier.com", ["broker_mail", "repair_bills"], U.bob)).error);
let C = (await begin()).cycle_id;
const env = (mailbox, mid) => ({ mailbox, internet_message_id: mid, conversation_id: `conv-${mid}`, from_address: "ops@broker.com",
  received_at: "2026-12-08T15:00:00Z", subject: "ETA?", addressed_directly: true, was_candidate: false, body_was_read: false, tokens: [] });
let r = await gw(`select mailgw_record_messages($1, $2::jsonb) n`, [C, JSON.stringify([env("ann@carrier.com", "<a1>"), env("bob@carrier.com", "<b1>"),
  env("ann@carrier.com", "<a2>"), env("bob@carrier.com", "<b2>")])]);
ok("both mailboxes record broker mail while both are read for it", r.rows?.[0]?.n === 4, JSON.stringify(r));
await end(C);
const msg = async (mid) => (await one(`select id from broker_mail_messages where internet_message_id = $1`, [mid])).id;
const queue = async (mid, mailbox, owner) => (await sr(
  `insert into broker_mail_drafts (org_id, message_id, mailbox, owner_user_id, requested_by, draft_text, text_sha256, composed_by)
   values ('${ORG}', $1, $2, $3, $3, 'Truck 412 is 86 miles out.', '${"a".repeat(64)}', 'model') returning id`, [await msg(mid), mailbox, owner])).rows[0].id;
const DA = await queue("<a1>", "ann@carrier.com", U.ann);
const DB = await queue("<b1>", "bob@carrier.com", U.bob);

// Bob is suspended: 0738 keeps his added mailbox for repair_bills and drops broker_mail (fails closed) — still linked.
await db.exec(`update memberships set suspended_at = now() where user_id = '${U.bob}'`);
C = (await begin()).cycle_id;
ok("bob's mailbox is still linked, now read for repair_bills only (the case 0656's body did not see)",
  JSON.stringify(await one(`select purposes, unlinked_at is null linked from mail_gateway_mailboxes where mailbox = 'bob@carrier.com'`)) === '{"purposes":["repair_bills"],"linked":true}');
let w = await claim(C);
ok("the dispatcher's draft is handed out as before", w.create.length === 1 && w.create[0].draft_id === DA, JSON.stringify(w));
ok("the draft for a mailbox no longer read for broker_mail is not handed out, and stays queued with its text",
  !w.create.some((d) => d.draft_id === DB) && (await state(DB)).state === "queued" && (await state(DB)).draft_text !== null);
await db.exec(`update broker_mail_drafts set requested_at = now() - interval '31 minutes' where id = '${DB}'`);
w = await claim(C);
ok("…and it expires the old way after 30 minutes, its text cleared", w.create.length === 0 &&
  JSON.stringify(await state(DB)) === '{"state":"expired","draft_text":null}', JSON.stringify(await state(DB)));

// Drafts 360 put in Outlook that the owner has since answered past: removed only where broker mail is read.
await db.exec(`
  update broker_mail_drafts set state = 'in_outlook', draft_text = null, graph_draft_id = 'g-' || mailbox, in_outlook_at = now() - interval '1 hour'
   where message_id in (select id from broker_mail_messages where internet_message_id in ('<a1>'));
  insert into broker_mail_drafts (org_id, message_id, mailbox, owner_user_id, state, graph_draft_id, in_outlook_at, text_sha256, composed_by)
  values ('${ORG}', '${await msg("<b2>")}', 'bob@carrier.com', '${U.bob}', 'in_outlook', 'g-bob', now() - interval '1 hour', '${"b".repeat(64)}', 'model');
  update broker_mail_messages set thread_state = 'answered_by_owner', answered_at = now() where internet_message_id in ('<a1>', '<b2>');
`);
w = await claim(C);
ok("an answered-past draft in a dispatcher's Outlook is handed out for removal, as before",
  w.remove.length === 1 && w.remove[0].mailbox === "ann@carrier.com" && w.remove[0].graph_draft_id === "g-ann@carrier.com", JSON.stringify(w.remove));
ok("one in a mailbox no longer read for broker_mail is not: 360 does not write there", !w.remove.some((d) => d.mailbox === "bob@carrier.com"));
await end(C);
await db.exec(`update memberships set suspended_at = null where user_id = '${U.bob}'`);
C = (await begin()).cycle_id;
w = await claim(C);
ok("broker_mail back (owner active again) → the same draft is handed out for removal again",
  w.remove.some((d) => d.mailbox === "bob@carrier.com" && d.graph_draft_id === "g-bob"), JSON.stringify(w.remove));
await end(C);
ok("claim_drafts is still the gateway's alone", (await sr(`select mailgw_claim_drafts('${C}')`)).error === "42501" &&
  (await au(`select mailgw_claim_drafts('${C}')`)).error === "42501");

// ── 2. the admin drops an addition, and only an addition ───────────────────────────────────────────
console.log("\nmail_gateway_drop_addition: an addition, nothing else");
const can = async (role) => (await one(`select has_function_privilege($1, 'mail_gateway_drop_addition(uuid, uuid, text)', 'execute') x`, [role])).x;
ok("service_role only — not the gateway, not a browser", await can("service_role") && !(await can("mail_gateway")) && !(await can("authenticated")) && !(await can("anon")));

// Since 0771 the set door refuses repair_bills on an address the roster derives (RED Q3, MAIN ruling 2026-12-09), so
// the addition this door drops can only be a row written before 0771. It is seeded as that legacy row.
ok("⚠ since 0771 the admin cannot add repair_bills on Ann's own (derived) address (22023)",
  (await setMb("ann@carrier.com", ["repair_bills"])).error === "22023");
await db.exec(`insert into mail_gateway_list (org_id, mailbox, kind, purposes, updated_by)
  values ('${ORG}', 'ann@carrier.com', 'added', '{repair_bills}', '${U.adm}')`);
ok("…and the list reads her for both", JSON.stringify((await list()).find((l) => l.mailbox === "ann@carrier.com")) ===
  JSON.stringify({ mailbox: "ann@carrier.com", purposes: ["broker_mail", "repair_bills"], derived: true }));
let before = (await events()).length;
r = await drop(" Ann@Carrier.com ");
ok("dropping the addition answers true (address trimmed and lowercased)", r.rows?.[0]?.r === true, JSON.stringify(r));
ok("Ann is still read for broker mail — derived, the addition gone, no removal row",
  JSON.stringify((await list()).find((l) => l.mailbox === "ann@carrier.com")) === JSON.stringify({ mailbox: "ann@carrier.com", purposes: ["broker_mail"], derived: true }) &&
  (await one(`select count(*)::int n from mail_gateway_list where mailbox = 'ann@carrier.com'`)).n === 0);
let ev = (await events()).slice(before);
ok("ONE audited event: removed, with the purposes that went and the admin who acted",
  ev.length === 1 && ev[0].mailbox === "ann@carrier.com" && ev[0].action === "removed" && JSON.stringify(ev[0].purposes) === '["repair_bills"]' && ev[0].actor_user_id === U.adm,
  JSON.stringify(ev));
before = (await events()).length;
ok("dropping again answers false and writes nothing", (await drop("ann@carrier.com")).rows?.[0]?.r === false && (await events()).length === before);

ok("the admin removes Eve's derived address (0738's door)", !(await removeMb("eve@carrier.com", true)).error);
before = (await events()).length;
ok("the drop door never takes a removal back: false, the removed row stays, no event",
  (await drop("eve@carrier.com")).rows?.[0]?.r === false &&
  (await one(`select kind from mail_gateway_list where mailbox = 'eve@carrier.com'`)).kind === "removed" && (await events()).length === before);
ok("…and Eve is still not read", !(await list()).some((l) => l.mailbox === "eve@carrier.com"));

ok("the admin adds maintenance's mailbox for repair_bills", !(await setMb("tom@carrier.com", ["repair_bills"])).error);
ok("dropping an addition with no dispatcher behind it takes the mailbox off the list",
  (await drop("tom@carrier.com")).rows?.[0]?.r === true && !(await list()).some((l) => l.mailbox === "tom@carrier.com"));
ok("bob's addition (with its owner) drops, and the event keeps the owner that went",
  (await drop("bob@carrier.com")).rows?.[0]?.r === true && (await events()).at(-1).owner_user_id === U.bob);
ok("an address nobody listed answers false, no event", (await drop("nobody@carrier.com")).rows?.[0]?.r === false && !(await events()).some((e) => e.mailbox === "nobody@carrier.com"));

ok("another org without a config row is refused (P0002)", (await drop("tom@carrier.com", U.fay, OTHER)).error === "P0002");
ok("an actor who is not a member is refused (22023)", (await drop("tom@carrier.com", U.fay)).error === "22023");
ok("an address that is not one is refused (22023)", (await drop("thomas")).error === "22023");
ok("the gateway cannot call it", (await gw(`select mail_gateway_drop_addition('${ORG}', '${U.adm}', 'x@carrier.com')`)).error === "42501");
ok("0738's two-word door still works for today's API (deploy window)", !(await removeMb("eve@carrier.com", false)).error &&
  (await list()).some((l) => l.mailbox === "eve@carrier.com"));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
