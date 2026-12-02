// Silvicom 360 — the /v1 idempotency store (migration 0698, INTEGRATION-API-PLAN API-4i).
//
// What these pin: a key is claimed exactly once; a repeat of the same request gets the stored answer;
// the same key for a different request is a mismatch, never a replay; a repeat while the first is still
// running is "in progress", never a second claim; a first attempt that died is taken over after five
// minutes; a key is free again after 24 hours; a released (5xx) attempt can be claimed at once; two
// callers of one org, and two orgs, never share a key; an answer is stored whole (status and time
// together) and never at 5xx; RLS is on with no client policies; clients cannot call the functions.
//
// Run: node supabase/tests/api-idempotency.test.mjs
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

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Carrier A') returning id`)).id;
const ORG_B = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Carrier B') returning id`)).id;
const TOKEN = "11111111-1111-4111-8111-111111111111";
const TOKEN_2 = "22222222-2222-4222-8222-222222222222";
const H1 = "a".repeat(64);
const H2 = "b".repeat(64);

const claim = (o = {}) => {
  const c = { org: ORG, kind: "api_key", who: TOKEN, key: "k-1", method: "POST", path: "/v1/loads", hash: H1, ...o };
  return one(`select * from api_idempotency_claim($1,$2,$3,$4,$5,$6,$7)`, [c.org, c.kind, c.who, c.key, c.method, c.path, c.hash]);
};
const complete = (key, status, body, o = {}) =>
  db.query(`select api_idempotency_complete($1,$2,$3,$4,$5,$6)`, [o.org ?? ORG, "api_key", o.who ?? TOKEN, key, status, JSON.stringify(body)]);
const release = (key) => db.query(`select api_idempotency_release($1,'api_key',$2,$3)`, [ORG, TOKEN, key]);
const age = (key, interval) => db.query(`update api_idempotency_keys set created_at = now() - $2::interval where idempotency_key = $1`, [key, interval]);

// ── the one claim ──────────────────────────────────────────────────────────────────────────────
ok("a new key is claimed", (await claim()).outcome === "claimed");
ok("the same request again, still running, is in progress — not a second claim", (await claim()).outcome === "in_progress");
ok("the same key for a different body is a mismatch", (await claim({ hash: H2 })).outcome === "mismatch");
ok("the same key for a different path is a mismatch", (await claim({ path: "/v1/trucks" })).outcome === "mismatch");

await complete("k-1", 201, { data: { id: "x" } });
const replay = await claim();
ok("after it answers, the same request is replayed with the first answer",
  replay.outcome === "replay" && replay.response_status === 201 && replay.response_body?.data?.id === "x", JSON.stringify(replay));
ok("a mismatch stays a mismatch after the answer too", (await claim({ hash: H2 })).outcome === "mismatch");
await complete("k-1", 400, { error: "later" });
ok("an answer is stored once: a second complete changes nothing", (await claim()).response_status === 201);

// ── whose key it is ────────────────────────────────────────────────────────────────────────────
ok("another token of the same org has its own keys", (await claim({ who: TOKEN_2 })).outcome === "claimed");
ok("a session with the same id is a different caller from a token", (await claim({ kind: "session" })).outcome === "claimed");
ok("another org has its own keys", (await claim({ org: ORG_B })).outcome === "claimed");

// ── time ───────────────────────────────────────────────────────────────────────────────────────
await claim({ key: "k-dead" });
await age("k-dead", "6 minutes");
ok("a first attempt that died (in progress over 5 minutes) is taken over by the retry", (await claim({ key: "k-dead" })).outcome === "claimed");
ok("…and the retry now holds it", (await claim({ key: "k-dead" })).outcome === "in_progress");

await claim({ key: "k-old" });
await complete("k-old", 200, { ok: true });
await age("k-old", "25 hours");
ok("after 24 hours the key is free again, even for a different request", (await claim({ key: "k-old", hash: H2 })).outcome === "claimed");

// ── a server failure is not an answer ───────────────────────────────────────────────────────────
await claim({ key: "k-5xx" });
await release("k-5xx");
ok("a released attempt can be claimed again at once", (await claim({ key: "k-5xx" })).outcome === "claimed");
await complete("k-5xx", 200, { ok: true });
await release("k-5xx");
ok("release never deletes an answered key", (await claim({ key: "k-5xx" })).outcome === "replay");

// ── the table's own rules ──────────────────────────────────────────────────────────────────────
ok("a 5xx answer cannot be stored", (await sqlstate(
  `update api_idempotency_keys set response_status = 500, completed_at = now() where idempotency_key = 'k-dead'`)) === "23514");
ok("an answer without its time is refused", (await sqlstate(
  `update api_idempotency_keys set response_status = 200 where idempotency_key = 'k-dead'`)) === "23514");
ok("a GET is never stored", (await sqlstate(`select * from api_idempotency_claim($1,'api_key',$2,'k-get','GET','/v1/loads',$3)`, [ORG, TOKEN, H1])) === "23514");
ok("a hash that is not hex is refused", (await sqlstate(`select * from api_idempotency_claim($1,'api_key',$2,'k-h','POST','/v1/loads','body')`, [ORG, TOKEN])) === "23514");
ok("an empty key is refused", (await sqlstate(`select * from api_idempotency_claim($1,'api_key',$2,'','POST','/v1/loads',$3)`, [ORG, TOKEN, H1])) === "23514");

const rls = await one(`select relrowsecurity, (select count(*)::int from pg_policies where tablename = 'api_idempotency_keys') as policies from pg_class where relname = 'api_idempotency_keys'`);
ok("RLS is on with no client policies", rls.relrowsecurity === true && rls.policies === 0);
const grants = await one(`select
  has_function_privilege('authenticated', 'api_idempotency_claim(uuid,text,uuid,text,text,text,text)', 'execute') as auth_claim,
  has_function_privilege('anon', 'api_idempotency_release(uuid,text,uuid,text)', 'execute') as anon_release,
  has_function_privilege('service_role', 'api_idempotency_complete(uuid,text,uuid,text,integer,jsonb)', 'execute') as svc_complete`);
ok("clients cannot call the functions; the service role can", !grants.auth_claim && !grants.anon_release && grants.svc_complete, JSON.stringify(grants));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
