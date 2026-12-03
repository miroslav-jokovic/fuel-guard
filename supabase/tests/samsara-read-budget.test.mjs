// Q-ORC20 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC16, ruled (a) 2026-12-03): `samsara_read_budget` (0708) — the
// Samsara read governor's token bucket, shared by every process. Proves: a new bucket starts full and a lease
// never grants more than it holds, even two leases at once; it refills by elapsed time and never past capacity;
// a 429's penalty closes the tier for every caller until Retry-After and the bucket restarts empty; a silly
// Retry-After is capped; bad arguments are refused; RLS is on with no client policy and only the service role
// may call the functions.
//
// Run:  node supabase/tests/samsara-read-budget.test.mjs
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
await db.exec(
  "grant usage on schema public, storage to anon, authenticated, service_role;" +
  "alter default privileges in schema public grant all on tables to anon, authenticated, service_role;" +
  "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;",
);
for (const f of MIGRATIONS) {
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
}

const ORG = "0123456789abcdef";
const OTHER = "fedcba9876543210";
// Level Two at half: 2.5/s, one second of capacity — the governor's own numbers (SAMSARA_TIER_RATE × share).
const RATE = 2.5, CAP = 2.5;
const lease = async (want = 10, org = ORG, tier = "level_two") =>
  one(`select granted, wait_ms from lease_samsara_read_tokens($1, $2, $3, $4, $5)`, [org, tier, RATE, CAP, want]);
const row = (org = ORG, tier = "level_two") => one(`select * from samsara_read_budget where org_key = $1 and tier = $2`, [org, tier]);
/** Moves the bucket's clock back, as if `ms` had passed since its last refill. */
const age = (ms, org = ORG, tier = "level_two") =>
  db.query(`update samsara_read_budget set refilled_at = refilled_at - make_interval(secs => $3 / 1000.0) where org_key = $1 and tier = $2`, [org, tier, ms]);

// ── capacity ──────────────────────────────────────────────────────────────────────────────────────
const first = await lease();
ok("a new bucket starts full: a block of 10 is granted only the 2 whole tokens it holds", first.granted === 2 && first.wait_ms === 0, JSON.stringify(first));
const empty = await lease();
// ≤ 200: the database clock has moved on a few ms between the two calls, and the bucket refilled with it.
ok("an empty bucket grants nothing and says how long until a whole token (0.5 left at 2.5/s = 200 ms)",
  empty.granted === 0 && empty.wait_ms > 100 && empty.wait_ms <= 200, JSON.stringify(empty));

await age(10_000);
const [a, b] = await Promise.all([lease(), lease()]);
ok("two leases at once never grant more than the bucket holds (capacity 2.5 → 2 between them)",
  a.granted + b.granted === 2, JSON.stringify([a, b]));
ok("another Samsara organisation has its own bucket", (await lease(10, OTHER)).granted === 2);
ok("another tier has its own bucket", (await lease(10, ORG, "level_one")).granted === 2);

// ── refill by time ────────────────────────────────────────────────────────────────────────────────
await age(400);
ok("400 ms refill exactly one token at 2.5/s", (await lease()).granted === 1);
await age(3_600_000);
ok("an hour later the bucket is full again and never fuller than capacity", (await lease()).granted === 2);
const r1 = await row();
ok("the bucket's tokens never go below zero", Number(r1.tokens) >= 0, String(r1.tokens));

// ── penalty ───────────────────────────────────────────────────────────────────────────────────────
await age(3_600_000);
const until = (await one(`select penalize_samsara_read_tier($1, 'level_two', 20000) as u`, [ORG])).u;
const closed = await lease();
ok("after a 429 every caller is refused until Retry-After, with the wait to its end",
  closed.granted === 0 && closed.wait_ms > 19_000 && closed.wait_ms <= 20_000, JSON.stringify(closed));
const r2 = await row();
ok("the penalty is recorded: the close, the 429's time, the count, and an empty bucket",
  r2.closed_until !== null && r2.last_429_at !== null && r2.penalties === 1 && Number(r2.tokens) === 0 && +new Date(r2.closed_until) === +new Date(until));
await db.query(`update samsara_read_budget set closed_until = now() - interval '1 second', refilled_at = now() - interval '1 second' where org_key = $1 and tier = 'level_two'`, [ORG]);
ok("after the close the bucket refills from empty, not from where it was", (await lease()).granted === 2);
const capped = (await one(`select extract(epoch from (penalize_samsara_read_tier($1, 'level_three', 99999999) - now())) as s`, [ORG])).s;
ok("a Retry-After over ten minutes is capped at ten minutes", Number(capped) <= 600 && Number(capped) > 590, String(capped));
ok("a penalty on a tier nobody has leased yet creates its row closed", (await row(OTHER, "level_three")) === undefined
  && (await one(`select penalize_samsara_read_tier($1, 'level_three', null) is not null as x`, [OTHER])).x === true
  && (await lease(10, OTHER, "level_three")).granted === 0);

// ── arguments, RLS, grants ────────────────────────────────────────────────────────────────────────
ok("a zero rate is refused", (await sqlstate(`select * from lease_samsara_read_tokens($1, 'level_two', 0, 1, 1)`, [ORG])) === "22023");
ok("more than 100 tokens at once is refused", (await sqlstate(`select * from lease_samsara_read_tokens($1, 'level_two', 1, 1, 101)`, [ORG])) === "22023");
ok("an org key that is not the governor's digest is refused", (await sqlstate(`select * from lease_samsara_read_tokens('secret-token', 'level_two', 1, 1, 1)`)) === "23514");
const rls = await one(`select relrowsecurity from pg_class where relname = 'samsara_read_budget'`);
const policies = await one(`select count(*)::int n from pg_policies where tablename = 'samsara_read_budget'`);
ok("RLS is on with no client policy (service role only)", rls.relrowsecurity === true && policies.n === 0);
for (const fn of ["lease_samsara_read_tokens(text, text, double precision, double precision, integer)", "penalize_samsara_read_tier(text, text, integer)"]) {
  const g = await one(`select has_function_privilege('authenticated', $1, 'execute') a, has_function_privilege('anon', $1, 'execute') n, has_function_privilege('service_role', $1, 'execute') s`, [`public.${fn}`]);
  ok(`${fn.split("(")[0]}: only the service role may call it`, g.a === false && g.n === false && g.s === true, JSON.stringify(g));
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
