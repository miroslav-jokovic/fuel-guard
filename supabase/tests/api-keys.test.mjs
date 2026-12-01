// Silvicom 360 — API keys (migration 0680: api_keys, org_modules `api_access`).
//
// What these pin: a key is stored only as a 64-hex hash, one row per hash; its prefix names the
// environment it was issued for and cannot disagree with it; it expires within a year and never
// "never"; its identity (org, kind, environment, hash, prefix, expiry) cannot change after insert;
// it cannot move to another member; once revoked it stays revoked; removing the member clears
// `membership_id` (the key dies) without deleting the record; RLS is on with no client policies; and
// the platform switch `api_access` is a legal module key.
//
// Run: node supabase/tests/api-keys.test.mjs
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
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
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
for (const f of MIGRATIONS) await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Silvicom') returning id`)).id;
const ADMIN = (await one(`insert into auth.users (email) values ('admin@example.com') returning id`)).id;
const SYS = (await one(`insert into auth.users (email) values (null) returning id`)).id;
const MEMBER = (await one(`insert into memberships (org_id, user_id, role) values ($1,$2,'dispatcher') returning id`, [ORG, SYS])).id;
const OTHER_MEMBER = (await one(`insert into memberships (org_id, user_id, role) values ($1,$2,'admin') returning id`, [ORG, ADMIN])).id;

const HASH = "a".repeat(64);
const key = (over = {}) => {
  const k = { hash: HASH, prefix: "s360_live_AbC-", env: "live", expires: "now() + interval '365 days'", kind: "system", ...over };
  return sqlstate(
    `insert into api_keys (org_id, membership_id, kind, acts_as_role, name, environment, key_hash, key_prefix, expires_at, created_by)
     values ($1,$2,$3,'dispatcher','Parallel system',$4,$5,$6,${k.expires},$7)`,
    [ORG, MEMBER, k.kind, k.env, k.hash, k.prefix, ADMIN],
  );
};

ok("a system key lands", (await key()) === null);
ok("the same hash twice is refused", (await key()) === "23505");
ok("a hash that is not 64 hex is refused", (await key({ hash: "s360_live_plaintext" })) === "23514");
ok("a prefix naming the other environment is refused", (await key({ hash: "b".repeat(64), env: "test" })) === "23514");
ok("a test key with a test prefix lands", (await key({ hash: "c".repeat(64), env: "test", prefix: "s360_test_wxyz" })) === null);
ok("a key without an expiry is refused", (await key({ hash: "d".repeat(64), expires: "null" })) === "23502");
ok("a key expiring past a year is refused", (await key({ hash: "d".repeat(64), expires: "now() + interval '400 days'" })) === "23514");
ok("an unknown kind is refused", (await key({ hash: "d".repeat(64), kind: "partner" })) === "23514");

const ID = (await one(`select id from api_keys where key_hash=$1`, [HASH])).id;
ok("its name, ceiling, IP list, step-up flag and limit may change",
  (await sqlstate(
    `update api_keys set name='Renamed', section_ceiling='{"settings":"none"}', ip_allowlist='{203.0.113.0/24}',
       may_step_up=true, rate_limit_per_minute=60, last_used_at=now(), last_used_ip='203.0.113.7' where id=$1`, [ID])) === null);
ok("a ceiling that is not an object is refused", (await sqlstate(`update api_keys set section_ceiling='[]' where id=$1`, [ID])) === "23514");
ok("its hash cannot change", (await sqlstate(`update api_keys set key_hash=$2 where id=$1`, [ID, "e".repeat(64)])) === "AK001");
ok("its expiry cannot be extended", (await sqlstate(`update api_keys set expires_at=expires_at + interval '1 day' where id=$1`, [ID])) === "AK001");
ok("the role it was approved to act as cannot change", (await sqlstate(`update api_keys set acts_as_role='admin' where id=$1`, [ID])) === "AK001");
ok("its environment cannot change", (await sqlstate(`update api_keys set environment='test', key_prefix='s360_test_AbC-' where id=$1`, [ID])) === "AK001");
ok("it cannot move to another member", (await sqlstate(`update api_keys set membership_id=$2 where id=$1`, [ID, OTHER_MEMBER])) === "AK001");
ok("a revoker without a revocation is refused", (await sqlstate(`update api_keys set revoked_by=$2 where id=$1`, [ID, ADMIN])) === "23514");
ok("it can be revoked", (await sqlstate(`update api_keys set revoked_at=now(), revoked_by=$2, revoked_reason='rotated' where id=$1`, [ID, ADMIN])) === null);
ok("a revoked key cannot be un-revoked", (await sqlstate(`update api_keys set revoked_at=null, revoked_by=null where id=$1`, [ID])) === "AK001");
ok("a revocation cannot be pushed later", (await sqlstate(`update api_keys set revoked_at=now() + interval '1 day' where id=$1`, [ID])) === "AK001");
ok("a revocation may be brought forward (0683: a Replace grace cut short)", (await sqlstate(`update api_keys set revoked_at=revoked_at - interval '1 hour' where id=$1`, [ID])) === null);

// ── 0683: a system token's own principal ──
const SYSU = (await one(`insert into auth.users (email) values ('system+acme@api.silvicom.invalid') returning id`)).id;
const OTHERU = (await one(`insert into auth.users (email) values ('system+other@api.silvicom.invalid') returning id`)).id;
ok("a system token carries its principal without a membership", (await sqlstate(
  `insert into api_keys (org_id, kind, acts_as_role, name, environment, key_hash, key_prefix, expires_at, system_user_id)
   values ($1,'system','admin','Acme','test',$2,'s360_test_acme',now() + interval '30 days',$3)`, [ORG, "f".repeat(64), SYSU])) === null);
ok("a personal token never carries one", (await sqlstate(
  `insert into api_keys (org_id, kind, acts_as_role, name, environment, key_hash, key_prefix, expires_at, system_user_id)
   values ($1,'personal','admin','Me','test',$2,'s360_test_mine',now() + interval '30 days',$3)`, [ORG, "9".repeat(64), SYSU])) === "23514");
const SKEY = (await one(`select id from api_keys where key_hash=$1`, ["f".repeat(64)])).id;
ok("its principal cannot be re-pointed", (await sqlstate(`update api_keys set system_user_id=$2 where id=$1`, [SKEY, OTHERU])) === "AK001");
ok("deleting its user clears the principal (the token then resolves to nobody)",
  (await sqlstate(`delete from auth.users where id=$1`, [SYSU])) === null &&
  (await one(`select system_user_id from api_keys where id=$1`, [SKEY])).system_user_id === null);
ok("a cleared principal cannot be set again", (await sqlstate(`update api_keys set system_user_id=$2 where id=$1`, [SKEY, OTHERU])) === "AK001");
ok("a scheduled revocation cannot be undone", (await sqlstate(`update api_keys set revoked_at=now() + interval '1 day' where id=$1`, [SKEY])) === null &&
  (await sqlstate(`update api_keys set revoked_at=null where id=$1`, [SKEY])) === "AK001");

// ── api_key_requests (D-API19) ──
const KEY2 = (await one(`select id from api_keys where key_hash=$1`, ["c".repeat(64)])).id;
const ask = (over = "") => sqlstate(
  `insert into api_key_requests (org_id, requested_by, integration_name, for_company, purpose, requested_role, environment${over ? ", " + over.split("=")[0] : ""})
   values ($1,$2,'Acme TMS sync','Acme Logistics','Read loads and trucks for the Acme dispatch board','dispatcher','test'${over ? ", " + over.split("=")[1] : ""})`,
  [ORG, ADMIN],
);
ok("a request lands pending", (await ask()) === null);
const REQ = (await one(`select id from api_key_requests order by created_at desc limit 1`)).id;
ok("a request with nobody asking is refused", (await sqlstate(
  `insert into api_key_requests (org_id, integration_name, purpose, requested_role, environment) values ($1,'x','a purpose long enough','auditor','test')`, [ORG])) === "23514");
ok("approved without a key is refused", (await sqlstate(`update api_key_requests set status='approved', decided_at=now(), decided_by=$2 where id=$1`, [REQ, ADMIN])) === "23514");
ok("declined without a reason is refused", (await sqlstate(`update api_key_requests set status='declined', decided_at=now(), decided_by=$2 where id=$1`, [REQ, ADMIN])) === "23514");
ok("while pending its scopes may be edited", (await sqlstate(`update api_key_requests set requested_ceiling='{"billing":"none"}' where id=$1`, [REQ])) === null);
ok("who asked cannot change", (await sqlstate(`update api_key_requests set requested_by=null, contact_email='x@example.com' where id=$1`, [REQ])) === "AK002");
ok("it can be approved with its key", (await sqlstate(`update api_key_requests set status='approved', decided_at=now(), decided_by=$2, api_key_id=$3 where id=$1`, [REQ, ADMIN, KEY2])) === null);
ok("a decided request cannot be re-decided", (await sqlstate(`update api_key_requests set status='declined', decision_reason='changed my mind', api_key_id=null where id=$1`, [REQ])) === "AK002");
ok("a decided request's purpose cannot be rewritten", (await sqlstate(`update api_key_requests set purpose='something else entirely' where id=$1`, [REQ])) === "AK002");

// ── api_key_usage_daily (D-API20) ──
await db.query(`select api_key_usage_add($1, '2026-12-01', 10, 8, 1, 1, 0)`, [KEY2]);
await db.query(`select api_key_usage_add($1, '2026-12-01', 5, 4, 0, 0, 1)`, [KEY2]);
const u = await one(`select org_id, calls, ok, unauthorized, forbidden, rate_limited from api_key_usage_daily where api_key_id=$1`, [KEY2]);
ok("usage adds up in one row per key per day, with the key's own org",
  u.calls === 15 && u.ok === 12 && u.unauthorized === 1 && u.forbidden === 1 && u.rate_limited === 1 && u.org_id === ORG, JSON.stringify(u));
await db.query(`select api_key_usage_add(gen_random_uuid(), '2026-12-01', 1, 1, 0, 0, 0)`);
ok("usage for an unknown key writes nothing", (await one(`select count(*)::int n from api_key_usage_daily`)).n === 1);
for (const t of ["api_key_requests", "api_key_usage_daily"]) {
  ok(`${t} has RLS on`, (await one(`select relrowsecurity r from pg_class where relname=$1`, [t])).r === true);
}

await db.query(`delete from memberships where id=$1`, [MEMBER]);
const after = await one(`select count(*)::int n, count(membership_id)::int m from api_keys where org_id=$1 and kind='system' and system_user_id is null and name <> 'Acme'`, [ORG]);
ok("removing the member keeps the keys and clears their member", after.n === 2 && after.m === 0, JSON.stringify(after));

const rls = await one(`select c.relrowsecurity r, (select count(*)::int from pg_policies p where p.tablename='api_keys') n
  from pg_class c where c.relname='api_keys'`);
ok("RLS is on with no client policies", rls.r === true && rls.n === 0, JSON.stringify(rls));
ok("api_access is a legal module key", (await sqlstate(`insert into org_modules (org_id, module_key, enabled) values ($1,'api_access',true)`, [ORG])) === null);
ok("an unknown module key is still refused", (await sqlstate(`insert into org_modules (org_id, module_key, enabled) values ($1,'api_everything',true)`, [ORG])) === "23514");

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
