// Silvicom 360 — an AI worker's turn counts against the org's model budget (migration 0715, ORC-W1b;
// docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC67).
//
// What these pin:
//   · ops_record_turn writes a `turn` step carrying its usage on `ai`, and adds its tokens to org_usage_month
//     (prompt = input + cache read + cache write, 0584's rule) in the same call;
//   · a replayed turn (same run, key, attempt) returns the row it wrote and counts nothing twice;
//   · another org's counter never moves; a turn with no usage, or a count that is not a whole number ≥ 0, is refused
//     and writes nothing; the function is the service role's alone.
//
// Run: node supabase/tests/ops-turn-usage.test.mjs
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
const all = async (q, p = []) => (await db.query(q, p)).rows;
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
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Other') returning id`)).id;
const start = async (org, subject) => {
  const s = await one(`select * from ops_start_run($1,'idling',2,'vehicle',$2)`, [org, subject]);
  return one(`select id, created_at from ops_playbook_runs where id=$1`, [s.run_id]);
};
const R = await start(ORG, "truck-412");
const usage = { model: "claude-opus-5-5", requestedModel: "claude-opus-5-5", promptVersion: 1, inputTokens: 1200, cacheReadTokens: 3000, cacheWriteTokens: 500, outputTokens: 400, costMicroUsd: 41000, latencyMs: 9000, stopReason: "tool_use", fellBack: false, toolErrors: 0 };
const turn = (r, key, ai, org = ORG) =>
  one(`select * from ops_record_turn($1,$2,$3,$4,1,'done',2,$5::jsonb,null,'act','policy:idling',null,'{"playbook":"idling"}'::jsonb)`, [org, r.id, r.created_at, key, JSON.stringify(ai)]);
const turnState = (r, key, ai) =>
  sqlstate(`select * from ops_record_turn($1,$2,$3,$4,1,'done',2,$5::jsonb)`, [ORG, r.id, r.created_at, key, ai === null ? null : JSON.stringify(ai)]);
const month = async (org) => one(`select input_tokens::int i, output_tokens::int o, runs from org_usage_month where org_id=$1`, [org]);

const first = await turn(R, "turn_1", usage);
const row = await one(`select kind, outcome, ai from ops_playbook_steps where id=$1`, [first.step_id]);
ok("a turn is written as a `turn` step carrying its usage on ai", first.replayed === false && row.kind === "turn" && row.outcome === "done" && row.ai.costMicroUsd === 41000 && row.ai.model === "claude-opus-5-5");
let m = await month(ORG);
ok("its prompt tokens (input + cache read + cache write) and output tokens are added to the month", m.i === 4700 && m.o === 400 && m.runs === 0, JSON.stringify(m));

const again = await turn(R, "turn_1", { ...usage, inputTokens: 99999 });
m = await month(ORG);
ok("a replayed turn returns the row it wrote and counts nothing twice", again.replayed === true && again.step_id === first.step_id && m.i === 4700 && m.o === 400);

await turn(R, "turn_2", { ...usage, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 50 });
m = await month(ORG);
ok("a second turn adds to the same month", m.i === 4800 && m.o === 450);

ok("another org's counter never moves", (await month(OTHER)) === undefined);
ok("a turn on another org's run is refused (P0002)", (await sqlstate(`select * from ops_record_turn($1,$2,$3,'x',1,'done',2,$4::jsonb)`, [OTHER, R.id, R.created_at, JSON.stringify(usage)])) === "P0002");

const before = (await one(`select count(*)::int n from ops_playbook_steps where run_id=$1`, [R.id])).n;
ok("a turn with no usage is refused (22023)", (await turnState(R, "turn_x", null)) === "22023");
ok("a missing count is refused, never read as zero", (await turnState(R, "turn_x", { ...usage, outputTokens: undefined })) === "22023");
ok("a negative or fractional count is refused", (await turnState(R, "turn_x", { ...usage, inputTokens: -1 })) === "22023" && (await turnState(R, "turn_x", { ...usage, cacheReadTokens: 1.5 })) === "22023");
ok("a refused turn writes no step and moves no counter",
  (await one(`select count(*)::int n from ops_playbook_steps where run_id=$1`, [R.id])).n === before && (await month(ORG)).i === 4800);

const zero = await turn(R, "turn_0", { ...usage, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 });
ok("a turn that spent nothing is recorded and moves nothing", zero.replayed === false && (await month(ORG)).i === 4800);

const grants = await all(`select grantee from information_schema.routine_privileges where routine_name = 'ops_record_turn' and privilege_type = 'EXECUTE'`);
const who = new Set(grants.map((g) => g.grantee));
ok("ops_record_turn is the service role's alone", who.has("service_role") && !who.has("anon") && !who.has("authenticated") && !who.has("PUBLIC"), [...who].join());

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
