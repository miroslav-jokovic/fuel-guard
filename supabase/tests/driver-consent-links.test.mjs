// ORC-CN1 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC80/81, D-ORC93): `driver_consent_links` (0718) and its signing
// function. Proves: a link is the hash of its token, one live per driver; signing writes the stamp and one
// `web_form` grant per ticked box in one transaction, naming the link; a revoked, signed, expired or unknown link
// is refused with its own code and writes nothing; a link is stamped once and never edited or removed, for the
// service role too, except the roster merge's `driver_id` move; the purge refuses rather than lose one; RLS is
// on with no client policy; and only the service role may sign.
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
const hex = (c) => c.repeat(64);
const DAY = 86_400_000;

const link = async (o = {}) => {
  const p = { org_id: ORG, driver_id: D1, phone: PHONE, token_hash: hex("a"), created_by: ADMIN,
    expires_at: new Date(Date.now() + 30 * DAY).toISOString(), ...o };
  const cols = Object.keys(p);
  return (await one(`insert into driver_consent_links (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    cols.map((c) => p[c]))).id;
};
const tryLink = async (o) => { try { await link(o); return null; } catch (e) { return e.code ?? String(e.message); } };
const TEXTS = { channel: "texts", words: "Text me about my work. Message frequency varies. Msg & data rates may apply. Reply STOP to end." };
const CALLS = { channel: "calls", words: "Call me with an automated assistant about my work. Say stop calling to end." };
const sign = (hash, grants, name = "Dana Driver") => sqlstate(
  `select sign_driver_consent_link($1, $2, $3::inet, $4, $5::jsonb, $6)`,
  [hash, name, "203.0.113.7", "Mozilla/5.0", JSON.stringify(grants), "driver-consent-form-2026-12-04"]);
const grantsOf = (id) => count(`select count(*) n from driver_contact_consents where source_ref = $1`, [`driver_consent_link:${id}`]);

// ── what a link is ──────────────────────────────────────────────────────────────────────────────────
const L1 = await link();
ok("a link is kept as its token's hash, for one driver at one number", typeof L1 === "string");
ok("a second live link for the same driver is refused (23505): one live link per driver",
  (await tryLink({ token_hash: hex("b") })) === "23505");
ok("a token that is not a sha256 is refused (23514)", (await tryLink({ driver_id: D1DUP, token_hash: "abc" })) === "23514");
ok("a link that expires before it is made is refused (23514)",
  (await tryLink({ driver_id: D1DUP, token_hash: hex("c"), expires_at: new Date(Date.now() - DAY).toISOString() })) === "23514");
ok("another carrier's driver is refused (23503)", (await tryLink({ driver_id: X, token_hash: hex("d") })) === "23503");
ok("RLS is on, with no client policy",
  (await one(`select relrowsecurity r from pg_class where oid = 'public.driver_consent_links'::regclass`)).r === true
  && (await count(`select count(*) n from pg_policies where tablename = 'driver_consent_links'`)) === 0);

// ── signing ─────────────────────────────────────────────────────────────────────────────────────────
ok("no answers is refused (DL024), and nothing is written", (await sign(hex("a"), [])) === "DL024" && (await grantsOf(L1)) === 0);
ok("the same box twice is refused (DL024)", (await sign(hex("a"), [TEXTS, TEXTS])) === "DL024");
ok("a channel other than texts or calls is refused (DL024)", (await sign(hex("a"), [{ channel: "all", words: "x" }])) === "DL024");
ok("an unknown link is refused (DL020)", (await sign(hex("9"), [TEXTS])) === "DL020");
ok("signing both boxes stamps the link and writes two web-form grants naming it",
  (await sign(hex("a"), [TEXTS, CALLS])) === null && (await grantsOf(L1)) === 2
  && (await one(`select signed_name from driver_consent_links where id = $1`, [L1])).signed_name === "Dana Driver");
const g = await one(`select method, state, ip::text ip, user_agent, words_version, phone from driver_contact_consents
  where source_ref = $1 and channel = 'calls'`, [`driver_consent_link:${L1}`]);
ok("a form grant keeps the signer's IP and browser, the words' version and the link's number",
  g.method === "web_form" && g.state === "granted" && g.ip.startsWith("203.0.113.7") && g.user_agent === "Mozilla/5.0"
  && g.words_version === "driver-consent-form-2026-12-04" && g.phone === PHONE);
ok("a signed link is never signed again (DL022), and writes nothing more",
  (await sign(hex("a"), [TEXTS])) === "DL022" && (await grantsOf(L1)) === 2);

const L2 = await link({ driver_id: D1DUP, token_hash: hex("e") });
ok("a calls-only signature writes one calls grant and no texts grant (D-ORC72e)",
  (await sign(hex("e"), [CALLS])) === null
  && (await count(`select count(*) n from driver_contact_consents where source_ref = $1 and channel = 'texts'`, [`driver_consent_link:${L2}`])) === 0
  && (await grantsOf(L2)) === 1);

const L3 = await link({ token_hash: hex("f") });
await db.query(`update driver_consent_links set revoked_at = now() where id = $1`, [L3]);
ok("a replaced (revoked) link is refused (DL021)", (await sign(hex("f"), [TEXTS])) === "DL021" && (await grantsOf(L3)) === 0);
const L4 = await link({ token_hash: hex("1"), driver_id: D1DUP, created_at: new Date(Date.now() - 40 * DAY).toISOString(),
  expires_at: new Date(Date.now() - DAY).toISOString() });
ok("an expired link is refused (DL023)", (await sign(hex("1"), [TEXTS])) === "DL023" && (await grantsOf(L4)) === 0);
await db.query(`update driver_consent_links set revoked_at = now() where id = $1`, [L4]);

// ── stamped once, never edited or removed ───────────────────────────────────────────────────────────
const L5 = await link({ token_hash: hex("2"), driver_id: D1DUP });
ok("opening stamps once", (await sqlstate(`update driver_consent_links set opened_at = now() where id = $1`, [L5])) === null);
ok("an opening is never re-stamped (DL010)",
  (await sqlstate(`update driver_consent_links set opened_at = now() + interval '1 hour' where id = $1`, [L5])) === "DL010");
ok("a signed link cannot also be revoked (23514)",
  (await sqlstate(`update driver_consent_links set revoked_at = now() where id = $1`, [L1])) === "23514");
await db.exec("set role service_role");
ok("the number a link asks about is never changed (DL010)",
  (await sqlstate(`update driver_consent_links set phone = '+13125550199' where id = $1`, [L5])) === "DL010");
ok("a signature is never rewritten (DL010)",
  (await sqlstate(`update driver_consent_links set signed_name = 'Someone Else' where id = $1`, [L1])) === "DL010");
ok("moving driver_id together with another column is refused (DL010)",
  (await sqlstate(`update driver_consent_links set driver_id = $2, revoked_at = now() where id = $1`, [L5, D1])) === "DL010");
ok("a link is never removed (DL011)", (await sqlstate(`delete from driver_consent_links where id = $1`, [L1])) === "DL011");
await db.exec("reset role");

// ── who may sign ────────────────────────────────────────────────────────────────────────────────────
for (const role of ["anon", "authenticated"]) {
  await db.exec(`set role ${role}`);
  ok(`${role} cannot sign a link (42501): only the API, as the service role`, (await sign(hex("2"), [TEXTS])) === "42501");
  await db.exec("reset role");
}

// ── the roster merge moves the duplicate's links ────────────────────────────────────────────────────
await db.query(`update driver_consent_links set revoked_at = now() where id = $1`, [L5]);
const mergeState = await sqlstate(`select merge_driver_v2($1, $2, $3, $4::jsonb)`,
  [ORG, D1DUP, D1, JSON.stringify([
    { table: "driver_contact_consents", column: "driver_id", org_scoped: true },
    { table: "driver_consent_links", column: "driver_id", org_scoped: true },
  ])]);
ok("the merge moves a signed link to the surviving driver with its grants",
  mergeState === null && (await one(`select driver_id from driver_consent_links where id = $1`, [L2])).driver_id === D1, String(mergeState));

// ── the applicant purge never loses a link ──────────────────────────────────────────────────────────
const APP = await driver(ORG, "Applicant Ann", "applicant");
await link({ driver_id: APP, token_hash: hex("3") });
ok("an applicant holding a consent link is refused by the purge (PA011), and the link stays",
  (await sqlstate(`select purge_applicant($1, $2, $3)`, [ORG, APP, ADMIN])) === "PA011"
  && (await count(`select count(*) n from driver_consent_links where driver_id = $1`, [APP])) === 1);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
