// Silvicom 360 — the AI's read of a broker email is recorded once, its references are checked by the database
// against this org's loads, and its tokens count toward the carrier's month (migration 0756,
// BROKER-MAIL-WORKER-PLAN BMW-4, D-BMW2, D-BMW5).
//
// Why each setup choice:
//   · Every migration runs first, then the rows are seeded as production holds them: loads with the broker's own
//     number in `broker_ref` (0749), and one stored message per case.
//   · Reads are recorded AS service_role (`set role`), the API's real login, so a grant that worked only for the
//     superuser fails.
//
// Run:  node supabase/tests/broker-mail-reads.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const ALL = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];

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
for (const f of ALL) {
  try { await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, "")); }
  catch (e) { console.error(`migration ${f} failed: ${e.message}`); process.exit(1); }
}

const ORG = "00000000-0000-0000-0000-00000000a001";
const OTHER = "00000000-0000-0000-0000-00000000b001";
const ANN = "00000000-0000-0000-0000-0000000000a1";
const L = (n) => `00000000-0000-0000-0000-00000000c00${n}`;
const M = (n) => `00000000-0000-0000-0000-00000000d00${n}`;
await db.exec(`
  insert into organizations (id, name) values ('${ORG}', 'Carrier'), ('${OTHER}', 'Other carrier');
  insert into auth.users (id, email) values ('${ANN}', 'ann@carrier.com');
  insert into loads (id, org_id, ref, source, provider, external_id, broker_ref) values
    ('${L(1)}', '${ORG}', '0139449', 'tms', 'mcleod', 'TMS:1', '577927764'),
    ('${L(2)}', '${ORG}', '0139450', 'tms', 'mcleod', 'TMS:2', '10132732'),
    ('${L(3)}', '${ORG}', '0139451', 'tms', 'mcleod', 'TMS:3', '10132732'),
    ('${L(9)}', '${OTHER}', '0139499', 'tms', 'mcleod', 'TMS:9', '888777666');
`);
for (let n = 1; n <= 7; n++) {
  await db.query(`insert into broker_mail_messages (id, org_id, owner_user_id, mailbox, internet_message_id, from_address, from_domain, received_at, subject, match_state, addressed_directly, was_candidate, body_was_read, message_kind)
                  values ($1, $2, $3, 'ann@carrier.com', $4, 'ops@broker.com', 'broker.com', now(), 'RE: load', 'none', true, true, true, 'load')`, [M(n), ORG, ANN, `<m${n}>`]);
}

const asApi = async (sql, params = []) => {
  await db.exec("set role service_role");
  try { return { rows: (await db.query(sql, params)).rows }; }
  catch (e) { return { error: e.code ?? e.message, message: e.message }; }
  finally { await db.exec("reset role"); }
};
const record = (msg, o = {}) => {
  const a = { org: ORG, outcome: "read", kind: "load", asks: ["eta"], urgency: "normal", refs: [], model: "claude-haiku-5-5", pv: 1, inTok: 1800, outTok: 60, cost: 210, ym: "2026-12", ...o };
  return asApi(`select broker_mail_record_read($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) r`,
    [a.org, msg, a.outcome, a.kind, a.asks, a.urgency, a.refs, a.model, a.pv, a.inTok, a.outTok, a.cost, a.ym]);
};
const readOf = (msg) => one(`select * from broker_mail_reads where message_id = $1`, [msg]);

console.log("\nthe references are checked by the database, never taken from the model");
let r = await record(M(1), { refs: ["577-927-764"] });
let row = await readOf(M(1));
ok("a broker's number written with punctuation finds its one load", r.rows?.[0]?.r === "one" && row.match_outcome === "one" && row.matched_load_id === L(1)
  && row.ref_tokens.join() === "577927764" && row.asks.join() === "eta", JSON.stringify({ r, row }));
r = await record(M(2), { refs: ["10132732"] });
row = await readOf(M(2));
ok("one number on two of our loads is several, and no load is named", r.rows?.[0]?.r === "several" && row.matched_load_id === null);
r = await record(M(3), { refs: ["888777666"] });
ok("another carrier's load is never matched", r.rows?.[0]?.r === "none" && (await readOf(M(3))).matched_load_id === null);
r = await record(M(4), { refs: ["PO", "x".repeat(40)] });
ok("references too short or too long to be a load number are dropped", r.rows?.[0]?.r === "none" && (await readOf(M(4))).ref_tokens.length === 0);
r = await record(M(5), { refs: ["a1111", "a2222", "a3333", "a4444", "a5555", "a6666"] });
ok("more than five references is refused", r.error === "22023", JSON.stringify(r));

console.log("\nrecorded once, counted once");
const before = await one(`select coalesce(sum(input_tokens), 0)::int i, coalesce(sum(output_tokens), 0)::int o from org_usage_month where org_id = $1`, [ORG]);
r = await record(M(1), { refs: ["10132732"] });
const after = await one(`select coalesce(sum(input_tokens), 0)::int i, coalesce(sum(output_tokens), 0)::int o from org_usage_month where org_id = $1`, [ORG]);
ok("a second read of the same message writes nothing and counts nothing", r.rows?.[0]?.r === "already_read" && (await readOf(M(1))).matched_load_id === L(1)
  && before.i === after.i && before.o === after.o, JSON.stringify({ r, before, after }));
ok("the tokens of every recorded read are on the carrier's month", after.i === 1800 * 4 && after.o === 60 * 4, JSON.stringify(after));

r = await record(M(6), { outcome: "off_schema", kind: "load", asks: ["eta"], urgency: "high", refs: ["577927764"] });
row = await readOf(M(6));
ok("an answer off the schema keeps its cost and no asks, urgency or references", r.rows?.[0]?.r === "none" && row.outcome === "off_schema"
  && row.ai_kind === null && row.urgency === null && row.asks.length === 0 && row.ref_tokens.length === 0 && row.matched_load_id === null && Number(row.cost_micro_usd) === 210, JSON.stringify(row));

console.log("\nthe door");
ok("another org cannot file a read on this org's message", (await record(M(7), { org: OTHER })).error === "P0002");
ok("an ask outside the closed list is refused", (await record(M(7), { asks: ["send_money"] })).error === "23514");
for (const role of ["anon", "authenticated"]) {
  const can = await one(`select has_function_privilege('${role}', 'broker_mail_record_read(uuid,uuid,text,text,text[],text,text[],text,integer,integer,integer,bigint,text)', 'execute') x`);
  ok(`${role} cannot record a read`, !can.x);
}
const acl = await one(`select (select relrowsecurity from pg_class where relname = 'broker_mail_reads') rls,
                              (select count(*)::int from pg_policies where tablename = 'broker_mail_reads') policies`);
ok("reads: RLS on and no policy, so no client role reads one", acl.rls && acl.policies === 0, JSON.stringify(acl));
await db.exec(`delete from broker_mail_messages where id = '${M(1)}'`);
ok("a read goes with its envelope", !(await readOf(M(1))));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
