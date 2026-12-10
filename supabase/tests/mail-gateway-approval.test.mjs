// Silvicom 360 — the owner's approved list and the secret sign-in's end date (migration 0741, BROKER-MAIL-READER-PLAN.md D-BMR16).
//
// While the gateway signs in with the EFS registration's tenant-wide secret, Microsoft no longer limits whose
// mail it can open, so the database must. This matrix proves the four widening paths of the 2026-12-08 security
// review are closed by the list: a derived dispatcher the owner did not approve (a new hire, a wrong manual link,
// an automatic link by e-mail local part — all three arrive as a linked tms_dispatchers row) is NOT handed out and
// says `not_approved`; an admin-added mailbox the owner did not approve is not listed; and once the date passes,
// the gateway is switched off by the database itself. Null columns change nothing (the design's behaviour).
//
// Run:  node supabase/tests/mail-gateway-approval.test.mjs   (needs packages/shared/dist: pnpm --filter @silvicom/shared build:rn)
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mailGatewayCycleStartSchema } from "../../packages/shared/dist/index.js";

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
const U = { ann: "00000000-0000-0000-0000-0000000000a1", bob: "00000000-0000-0000-0000-0000000000b2", ceo: "00000000-0000-0000-0000-0000000000c3",
            tom: "00000000-0000-0000-0000-0000000000f1", adm: "00000000-0000-0000-0000-0000000000ad" };
await db.exec(`
  insert into organizations (id, name) values ('${ORG}', 'Carrier');
  insert into auth.users (id, email) values
    ('${U.ann}', 'ann@carrier.com'), ('${U.bob}', 'bob@carrier.com'), ('${U.ceo}', 'ceo@carrier.com'),
    ('${U.tom}', 'tom@carrier.com'), ('${U.adm}', 'admin@carrier.com');
  insert into memberships (org_id, user_id, role) values
    ('${ORG}', '${U.ann}', 'dispatcher'), ('${ORG}', '${U.bob}', 'dispatcher'), ('${ORG}', '${U.ceo}', 'admin'),
    ('${ORG}', '${U.tom}', 'dispatcher'), ('${ORG}', '${U.adm}', 'admin');
  -- ann and bob are real dispatchers; 'miki' is a McLeod login linked to the CEO — the wrong link the review feared.
  insert into tms_dispatchers (org_id, provider, external_id, user_id, is_system, is_active) values
    ('${ORG}', 'mcleod', 'ann', '${U.ann}', false, true), ('${ORG}', 'mcleod', 'bob', '${U.bob}', false, true),
    ('${ORG}', 'mcleod', 'miki', '${U.ceo}', false, true);
  insert into mail_gateway_config (org_id, enabled, mail_domains) values ('${ORG}', true, '{carrier.com}');
`);
const shape = (m) => m.mailbox;
const begin = async () => (await gw(`select mailgw_begin_cycle('abc1234') r`)).rows?.[0]?.r;
const end = async (cycle) => gw(`select mailgw_end_cycle($1, '{}'::jsonb, '[]'::jsonb)`, [cycle]);
const roster = async () => Object.fromEntries((await sr(`select email, reason from mailgw_mailbox_roster('${ORG}')`)).rows.map((r) => [r.email, r.reason]));
const cfg = (sql) => db.exec(`update mail_gateway_config set ${sql}`);

console.log("\nnot in force (null): the design's behaviour, unchanged");
let s = await begin();
ok("with no approved list every linked dispatcher is read — including the wrong link (this is why the list exists)",
  JSON.stringify(s.mailboxes.map(shape)) === JSON.stringify(["ann@carrier.com", "bob@carrier.com", "ceo@carrier.com"]), JSON.stringify(s.mailboxes.map(shape)));
ok("begin_cycle hands out secret_sign_in_until = null, and its answer parses", s.secret_sign_in_until === null && mailGatewayCycleStartSchema.safeParse(s).success);
await end(s.cycle_id);

console.log("\nthe owner's list in force");
await cfg(`approved_mailboxes = '{ann@carrier.com,bob@carrier.com}', secret_sign_in_until = now() + interval '30 days'`);
s = await begin();
ok("only approved dispatchers are handed out: the CEO's wrongly linked mailbox is not", JSON.stringify(s.mailboxes.map(shape)) === JSON.stringify(["ann@carrier.com", "bob@carrier.com"]), JSON.stringify(s.mailboxes.map(shape)));
ok("the date is handed to the gateway", typeof s.secret_sign_in_until === "string" && Date.parse(s.secret_sign_in_until) > Date.now() && mailGatewayCycleStartSchema.safeParse(s).success);
ok("the CEO's mailbox, read in the cycle before, is now unlinked", (await one(`select unlinked_at from mail_gateway_mailboxes where mailbox = 'ceo@carrier.com'`)).unlinked_at !== null);
await end(s.cycle_id);
let r = await roster();
ok("the roster says not_approved for it (the admin sees the drift, nothing reads it)", r["ceo@carrier.com"] === "not_approved" && r["ann@carrier.com"] === null, JSON.stringify(r));

await db.exec(`insert into tms_dispatchers (org_id, provider, external_id, user_id, is_system, is_active) values ('${ORG}', 'mcleod', 'tom', '${U.tom}', false, true)`);
s = await begin();
ok("a dispatcher linked later (a new hire, or an automatic link) is not read until the owner approves them",
  !s.mailboxes.some((m) => m.mailbox === "tom@carrier.com") && (await roster())["tom@carrier.com"] === "not_approved");
ok("no unlinked mailbox is handed out for a probe while the list is in force (under the EFS grant it proves nothing)", s.probe_unlinked.length === 0, JSON.stringify(s.probe_unlinked));
await end(s.cycle_id);

// Tom is a dispatcher now, so his own address takes broker_mail only (0764: never repair_bills on a dispatcher's).
r = await sr(`select mail_gateway_set_mailbox($1, $2, $3, $4::text[], $5) r`, [ORG, U.adm, "tom@carrier.com", ["broker_mail"], U.tom]);
ok("an admin may still ADD a mailbox to the list (their screen is unchanged)", !r.error, JSON.stringify(r));
r = await sr(`select mail_gateway_set_mailbox($1, $2, $3, $4::text[], $5) r`, [ORG, U.adm, "bills@carrier.com", ["repair_bills"], null]);
s = await begin();
ok("…but an added mailbox the owner did not approve is not listed for the gateway", !s.mailboxes.some((m) => ["tom@carrier.com", "bills@carrier.com"].includes(m.mailbox)), JSON.stringify(s.mailboxes.map(shape)));
await end(s.cycle_id);
await cfg(`approved_mailboxes = '{ann@carrier.com,bob@carrier.com,bills@carrier.com}'`);
s = await begin();
ok("once the owner approves the added mailbox, it is listed with its purpose", s.mailboxes.some((m) => m.mailbox === "bills@carrier.com" && JSON.stringify(m.purposes) === '["repair_bills"]'), JSON.stringify(s.mailboxes));
await end(s.cycle_id);

console.log("\nthe two columns' rules");
const err = async (sql) => { try { await db.exec(sql); return null; } catch (e) { return e.code; } };
ok("a date without the approved list is refused (23514): the secret can never be live with the list off",
  (await err(`update mail_gateway_config set approved_mailboxes = null`)) === "23514");
ok("an upper-case address is refused (23514): the list compares lower-case", (await err(`update mail_gateway_config set approved_mailboxes = '{Ann@carrier.com}'`)) === "23514");
ok("no browser role can read or write the config row", !!(await au(`update mail_gateway_config set approved_mailboxes = '{x@carrier.com}'`)).error || (await au(`select approved_mailboxes from mail_gateway_config`)).rows?.length === 0);
ok("the gateway itself cannot write the list (no table privilege)", !!(await gw(`update mail_gateway_config set approved_mailboxes = '{x@carrier.com}'`)).error);

console.log("\nthe end date");
await cfg(`secret_sign_in_until = now() - interval '1 second', lease_until = null`);
s = await begin();
ok("after the date no cycle is handed out", s.cycle_id === null && s.enabled === false && mailGatewayCycleStartSchema.safeParse(s).success, JSON.stringify(s));
const c = await one(`select enabled, disabled_reason from mail_gateway_config`);
ok("…and the database switched the gateway off with the reason the owner reads", c.enabled === false && /D-BMR16/.test(c.disabled_reason ?? ""), JSON.stringify(c));
await cfg(`enabled = true`);
s = await begin();
ok("switching it back on without moving the date stays off", s.cycle_id === null && (await one(`select enabled from mail_gateway_config`)).enabled === false);

console.log("\nundoing the workaround");
await cfg(`secret_sign_in_until = null, approved_mailboxes = null, enabled = true, disabled_reason = null`);
s = await begin();
ok("both columns null again: every linked dispatcher is read, as the design (Microsoft's scope is the limit again)",
  ["ann@carrier.com", "bob@carrier.com", "ceo@carrier.com", "tom@carrier.com"].every((m) => s.mailboxes.some((x) => x.mailbox === m)), JSON.stringify(s.mailboxes.map(shape)));
await end(s.cycle_id);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
