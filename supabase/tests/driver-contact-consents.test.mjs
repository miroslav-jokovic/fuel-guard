// ORC-CN0 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC72b, D-ORC73, D-ORC80/81): `driver_contact_consents` (0713) — a
// driver's consent to texts and to automated calls, one append-only row per grant or revocation. Proves: a grant
// names one channel and carries its words' version; which methods grant and which revoke; a STOP speaks only for
// texts and the voice assistant's opt-out only for calls; a verbal grant names who recorded it and a web form its
// IP; another carrier's driver is refused; the table is append-only for every role except the roster merge's
// `driver_id` move; the applicant purge refuses (PA011) rather than lose one; RLS is on with no client policy.
// 0722: the fact may name which of our numbers it came through, is checked, and is never edited.
// 0730 (D-ORC121): `attested` grants — the owner's word for a company driver's consent — name who attested, and only grant.
// And 0702's opt-outs: `calls` is a channel, `call` and `reply` are sources that can only opt out.
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const MIGRATIONS = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const count = async (q, p = []) => Number((await one(q, p)).n);
const sqlstate = async (q, p = []) => {
  try { await db.query(q, p); return null; } catch (e) { return e.code ?? String(e.message); }
};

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
`);
await db.exec(
  "grant usage on schema public, storage to anon, authenticated, service_role;" +
  "alter default privileges in schema public grant all on tables to anon, authenticated, service_role;" +
  "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;",
);
for (const f of MIGRATIONS) {
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
}

const ADMIN = randomUUID();
await db.query(`insert into auth.users (id, email) values ($1, 'admin@t')`, [ADMIN]);
const ORG = (await one(`insert into organizations (id, name) values (gen_random_uuid(), 'Carrier') returning id`)).id;
const OTHER = (await one(`insert into organizations (id, name) values (gen_random_uuid(), 'Other') returning id`)).id;
await db.query(`insert into memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [ORG, ADMIN]);
const driver = async (org, name, status = "active") =>
  (await one(`insert into drivers (org_id, full_name, status) values ($1, $2, $3) returning id`, [org, name, status])).id;
const D1 = await driver(ORG, "Driver One");
const D1DUP = await driver(ORG, "Driver One (duplicate)");
const X = await driver(OTHER, "Someone else's driver");
const PHONE = "+13125550101";

const fact = (table, defaults) => (o = {}) => {
  const p = { ...defaults, ...o };
  const cols = Object.keys(p);
  return db.query(
    `insert into ${table} (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    cols.map((c) => p[c]));
};
const tryFact = (insert) => async (o) => { try { await insert(o); return null; } catch (e) { return e.code ?? String(e.message); } };
const grant = fact("driver_contact_consents", {
  org_id: ORG, driver_id: D1, phone: PHONE, channel: "texts", state: "granted", method: "verbal",
  words: "May we text you at this number about your truck and your work?", words_version: "driver-consent-v1", recorded_by: ADMIN,
});
const tryGrant = tryFact(grant);

// ── what a grant is ───────────────────────────────────────────────────────────────────────────────
ok("a verbal texts grant with its words, version and recorder is recorded", (await tryGrant({})) === null);
ok("a calls grant is its own row (D-ORC72e: texts never cover calls)", (await tryGrant({ channel: "calls" })) === null);
ok("a channel other than texts or calls is refused (23514)", (await tryGrant({ channel: "all" })) === "23514");
ok("a grant without its words' version is refused (23514)", (await tryGrant({ words_version: null })) === "23514");
ok("empty words are refused (23514)", (await tryGrant({ words: "  " })) === "23514");
ok("a verbal grant nobody recorded is refused (23514)", (await tryGrant({ recorded_by: null })) === "23514");

// ── 0730 (D-ORC121): the owner's attestation of a company driver's consent ─────────────────────────
const ATTESTED = { method: "attested", words: "I confirm, for Carrier: this driver is a W-2 employee …", words_version: "driver-employment-attested-2026-12-07" };
ok("an attested texts grant naming who attested it is recorded (0730)", (await tryGrant(ATTESTED)) === null);
ok("an attested calls grant is its own row (0730)", (await tryGrant({ ...ATTESTED, channel: "calls" })) === null);
ok("an attestation nobody vouches for is refused (23514)", (await tryGrant({ ...ATTESTED, recorded_by: null })) === "23514");
ok("an attestation without its words' version is refused (23514)", (await tryGrant({ ...ATTESTED, words_version: null })) === "23514");
ok("an attestation cannot revoke (23514): only the driver's own word takes consent away",
  (await tryGrant({ ...ATTESTED, state: "revoked", words_version: null })) === "23514");
ok("an attestation is not a signature: an IP on it is refused (23514)", (await tryGrant({ ...ATTESTED, ip: "203.0.113.7" })) === "23514");

// ── 0722 (D-ORC93): which of our numbers the fact came through ──────────────────────────────────────
ok("a grant may name our number it came through (D-ORC93, 0722)", (await tryGrant({ via_number: "+18775030525" })) === null);
ok("a grant with no number of ours stays allowed — every row before 0722", (await tryGrant({ via_number: null })) === null);
ok("our number must be +1 and ten digits (23514)", (await tryGrant({ via_number: "877-503-0525" })) === "23514");
ok("a web-form grant without the signer's IP is refused (23514)", (await tryGrant({ method: "web_form", recorded_by: null })) === "23514");
ok("a web-form grant with the signer's IP and browser is recorded",
  (await tryGrant({ method: "web_form", recorded_by: null, ip: "203.0.113.7", user_agent: "Mozilla/5.0" })) === null);
ok("an IP on a verbal grant is refused (23514): only a form is signed from somewhere", (await tryGrant({ ip: "203.0.113.7" })) === "23514");
ok("a number not shaped +1 and ten digits is refused (23514)", (await tryGrant({ phone: "3125550101" })) === "23514");
ok("a STOP cannot grant (23514)", (await tryGrant({ method: "sms_stop", recorded_by: null })) === "23514");
ok("a START restores texts (a grant by the driver's own word)",
  (await tryGrant({ method: "sms_start", recorded_by: null, words: "START", words_version: "sms_start" })) === null);
ok("a START cannot grant calls (23514)",
  (await tryGrant({ method: "sms_start", channel: "calls", recorded_by: null, words: "START", words_version: "sms_start" })) === "23514");
ok("another carrier's driver is refused (23503)", (await tryGrant({ driver_id: X })) === "23503");

// ── what a revocation is ──────────────────────────────────────────────────────────────────────────
const revoke = (o) => tryGrant({ state: "revoked", recorded_by: null, words_version: null, ...o });
ok("a STOP revokes texts", (await revoke({ method: "sms_stop", words: "STOP" })) === null);
ok("a STOP cannot revoke calls (23514)", (await revoke({ method: "sms_stop", channel: "calls", words: "STOP" })) === "23514");
ok("\"stop calling\" on a call revokes calls", (await revoke({ method: "call", channel: "calls", words: "stop calling me" })) === null);
ok("a call's opt-out cannot revoke texts (23514)", (await revoke({ method: "call", words: "stop" })) === "23514");
ok("opt-out intent read in a reply revokes", (await revoke({ method: "reply", words: "dont text me" })) === null);
ok("the driver telling the office revokes, naming who heard it",
  (await revoke({ method: "office", recorded_by: ADMIN, words: "Asked us to stop texting" })) === null);
ok("an office revocation nobody recorded is refused (23514)", (await revoke({ method: "office", words: "Asked us to stop" })) === "23514");
ok("a verbal method cannot revoke (23514)", (await revoke({ method: "verbal", recorded_by: ADMIN, words: "no" })) === "23514");
ok("RLS is on, with no client policy",
  (await one(`select relrowsecurity r from pg_class where oid = 'public.driver_contact_consents'::regclass`)).r === true
  && (await count(`select count(*) n from pg_policies where tablename = 'driver_contact_consents'`)) === 0);

// ── the newest row decides, and every fact stays ─────────────────────────────────────────────────
const newest = async (d, ch) => (await one(
  `select state from driver_contact_consents where org_id = $1 and driver_id = $2 and channel = $3
    order by recorded_at desc, id desc limit 1`, [ORG, d, ch]))?.state ?? null;
await grant({ recorded_at: new Date(Date.now() + 60_000).toISOString() });
ok("a later grant stands beside the revocation, never an edit", (await newest(D1, "texts")) === "granted"
  && (await count(`select count(*) n from driver_contact_consents where driver_id = $1 and channel = 'texts'`, [D1])) >= 5);

// ── append-only, for the service role too ─────────────────────────────────────────────────────────
const ROW = (await one(`select id from driver_contact_consents where driver_id = $1 order by recorded_at limit 1`, [D1])).id;
await db.exec("set role service_role");
ok("the number a consent came through is never edited (DC010, 0722)",
  (await sqlstate(`update driver_contact_consents set via_number = '+18885550100' where id = $1`, [ROW])) === "DC010");
ok("a consent is never edited (DC010)",
  (await sqlstate(`update driver_contact_consents set state = 'revoked' where id = $1`, [ROW])) === "DC010");
ok("moving driver_id together with another column is refused (DC010)",
  (await sqlstate(`update driver_contact_consents set driver_id = $2, words = 'x' where id = $1`, [ROW, D1DUP])) === "DC010");
ok("a consent is never removed (DC011)", (await sqlstate(`delete from driver_contact_consents where id = $1`, [ROW])) === "DC011");
ok("a bare driver_id move outside the roster merge is refused (DC010, 0717)",
  (await sqlstate(`update driver_contact_consents set driver_id = $2 where id = $1`, [ROW, D1DUP])) === "DC010");
await db.exec("reset role");

// ── the roster merge moves the duplicate's consents ──────────────────────────────────────────────
const DUPROW = (await grant({ driver_id: D1DUP, channel: "calls" })).rows[0].id;
const mergeState = await sqlstate(`select merge_driver_v2($1, $2, $3, $4::jsonb)`,
  [ORG, D1DUP, D1, JSON.stringify([{ table: "driver_contact_consents", column: "driver_id", org_scoped: true }])]);
ok("the merge moves a consent to the surviving driver: the person's word goes with the person",
  mergeState === null && (await one(`select driver_id from driver_contact_consents where id = $1`, [DUPROW])).driver_id === D1,
  String(mergeState));

// ── the applicant purge never loses a consent silently ───────────────────────────────────────────
const APP = await driver(ORG, "Applicant Ann", "applicant");
await grant({ driver_id: APP });
ok("an applicant holding a consent is refused by the purge (PA011), and the consent stays",
  (await sqlstate(`select purge_applicant($1, $2, $3)`, [ORG, APP, ADMIN])) === "PA011"
  && (await count(`select count(*) n from driver_contact_consents where driver_id = $1`, [APP])) === 1);
const delState = await sqlstate(`delete from drivers where id = $1`, [APP]);
ok("a plain driver removal never takes a consent with it (refused, the row stays)",
  delState !== null && (await count(`select count(*) n from driver_contact_consents where driver_id = $1`, [APP])) === 1, String(delState));

// ── 0702's opt-outs, widened (D-ORC73) ───────────────────────────────────────────────────────────
const tryOptOut = tryFact(fact("driver_message_optouts", { org_id: ORG, driver_id: D1, category: "idling", state: "opted_out", source: "sms_stop" }));
ok("an opt-out of one category's calls only is recorded", (await tryOptOut({ channel: "calls", source: "call" })) === null);
ok("\"stop contacting me\" on a call may opt out of every channel", (await tryOptOut({ channel: "all", source: "call" })) === null);
ok("a call cannot resume (23514)", (await tryOptOut({ channel: "calls", source: "call", state: "resumed" })) === "23514");
ok("opt-out intent in a reply is recorded", (await tryOptOut({ source: "reply" })) === null);
ok("a reply cannot resume (23514): unclear intent is an opt-out, never a resume",
  (await tryOptOut({ source: "reply", state: "resumed" })) === "23514");
ok("a channel other than all or calls is still refused (23514)", (await tryOptOut({ channel: "sms" })) === "23514");
ok("a STOP still cannot resume (23514)", (await tryOptOut({ state: "resumed" })) === "23514");

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
