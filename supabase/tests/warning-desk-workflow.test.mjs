// Silvicom 360 — 0665 the desk's workflow (WARNING-DESK-V2-PLAN B1, D-WD22–D-WD26, D-WD30).
//
// What the database itself promises: every act on a line goes through act_on_follow_ups — one line or
// two hundred, all or nothing — with an owner, a call-back time, a reason and end to set a line aside,
// and a close that says what was done, the family of which IS the outcome. The record stays
// append-only, and the catalogue in packages/shared is the same list as the CHECKs.
//
// Run: node supabase/tests/warning-desk-workflow.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FOLLOW_UP_RECORDED_ACTIONS, FOLLOW_UP_OUTCOME_CODES, FOLLOW_UP_SNOOZE_REASONS } from "../../packages/shared/dist/index.js";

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
const USER = (await one(`insert into auth.users (email) values ('desk@example.test') returning id`)).id;

const OTHER = (await one(`insert into auth.users (email) values ('shop@example.test') returning id`)).id;
let n = 0;
const line = async () =>
  (await one(
    `insert into follow_ups (org_id, rule_key, category, severity, subject_kind, subject_samsara_id, first_at, last_at)
     values ($1,'atis','maintenance','normal','trailer',$2, now() - interval '1 day', now()) returning id, version`,
    [ORG, `T${++n}`],
  ));
const act = (items, org = ORG) => sqlstate(`select act_on_follow_ups($1, $2, $3::jsonb)`, [org, USER, JSON.stringify(items)]);
const row = (id) => one(`select * from follow_ups where id = $1`, [id]);
const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

// ── the catalogue and the CHECKs are one list ──────────────────────────────────────────────────
const checkOf = async (name) => (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conname = $1`, [name])).d;
const quoted = (d) => [...d.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
ok("every action in the contract is in the CHECK, and nothing else",
  JSON.stringify(quoted(await checkOf("follow_up_actions_action_check")).sort()) === JSON.stringify([...FOLLOW_UP_RECORDED_ACTIONS].sort()));
const codes = quoted(await checkOf("follow_ups_outcome_code_family")).filter((c) => c !== "fixed" && c !== "not_a_problem");
ok("every outcome code in the contract is in the CHECK, and nothing else",
  JSON.stringify(codes.sort()) === JSON.stringify([...FOLLOW_UP_OUTCOME_CODES.fixed, ...FOLLOW_UP_OUTCOME_CODES.not_a_problem].sort()));
ok("every snooze reason in the contract is in the CHECK, and nothing else",
  JSON.stringify(quoted(await checkOf("follow_ups_snooze_reason_known")).sort()) === JSON.stringify([...FOLLOW_UP_SNOOZE_REASONS].sort()));

// ── an owner from the start (D-WD22) ───────────────────────────────────────────────────────────
const a = await line();
ok("assigning needs the person (WD017)", (await act([{ id: a.id, version: 1, action: "assigned" }])) === "WD017");
ok("a line can be given to someone else", (await act([{ id: a.id, version: 1, action: "assigned", assignee_id: OTHER }])) === null &&
  (await row(a.id)).assignee_id === OTHER);
ok("acting on a line already owned does not take it", (await act([{ id: a.id, version: 2, action: "note", note: "left word" }])) === null &&
  (await row(a.id)).assignee_id === OTHER);
ok("the record names who it was given to",
  (await one(`select assignee_id from follow_up_actions where follow_up_id = $1 and action = 'assigned'`, [a.id])).assignee_id === OTHER);

// ── call back at (D-WD23) ──────────────────────────────────────────────────────────────────────
const b = await line();
ok("No answer with a time sets the call back", (await act([{ id: b.id, version: 1, action: "no_answer", due_at: inHours(3) }])) === null &&
  (await row(b.id)).due_at !== null);
ok("a call back in the past is refused (WD017)", (await act([{ id: b.id, version: 2, action: "no_answer", due_at: inHours(-1) }])) === "WD017");
ok("a call back past 30 days is refused (WD017)", (await act([{ id: b.id, version: 2, action: "no_answer", due_at: inHours(24 * 31) }])) === "WD017");
ok("a note leaves the call back standing", (await act([{ id: b.id, version: 2, action: "note", note: "texted dispatch" }])) === null &&
  (await row(b.id)).due_at !== null);
ok("reaching the driver clears it", (await act([{ id: b.id, version: 3, action: "called" }])) === null && (await row(b.id)).due_at === null);

// ── what was done (D-WD24) ─────────────────────────────────────────────────────────────────────
const c = await line();
ok("closing as fixed needs what was done (WD016)", (await act([{ id: c.id, version: 1, action: "closed_fixed" }])) === "WD016");
ok("a code of the other family is refused (WD016)", (await act([{ id: c.id, version: 1, action: "closed_fixed", outcome_code: "false_alert" }])) === "WD016");
ok("not a problem still needs a note (WD015)", (await act([{ id: c.id, version: 1, action: "closed_not_a_problem", outcome_code: "false_alert" }])) === "WD015");
ok("a close records outcome and code together", (await act([{ id: c.id, version: 1, action: "closed_fixed", outcome_code: "part_replaced", note: "valve" }])) === null &&
  (await one(`select outcome = 'fixed' and outcome_code = 'part_replaced' ok from follow_ups where id = $1`, [c.id])).ok === true);
ok("the table itself refuses a code of the other family", (await sqlstate(`update follow_ups set outcome_code = 'false_alert' where id = $1`, [c.id])) === "23514");

// ── set aside, with a reason and an end (D-WD25) ───────────────────────────────────────────────
const d = await line();
ok("a snooze needs an end (WD017)", (await act([{ id: d.id, version: 1, action: "snoozed", snooze_reason: "unit_in_shop" }])) === "WD017");
ok("a snooze past 30 days is refused (WD017)", (await act([{ id: d.id, version: 1, action: "snoozed", snooze_reason: "unit_in_shop", snoozed_until: inHours(24 * 31) }])) === "WD017");
ok("a snooze needs a reason (WD017)", (await act([{ id: d.id, version: 1, action: "snoozed", snoozed_until: inHours(48) }])) === "WD017");
ok("another reason needs a note (WD015)", (await act([{ id: d.id, version: 1, action: "snoozed", snooze_reason: "other", snoozed_until: inHours(48) }])) === "WD015");
ok("a snooze sets end, reason and start together", (await act([{ id: d.id, version: 1, action: "snoozed", snooze_reason: "home_time", snoozed_until: inHours(48) }])) === null &&
  (await one(`select snoozed_until is not null and snoozed_at is not null and snooze_reason = 'home_time' ok from follow_ups where id = $1`, [d.id])).ok === true);
ok("back on the desk clears all three", (await act([{ id: d.id, version: 2, action: "unsnoozed" }])) === null &&
  (await one(`select snoozed_until is null and snoozed_at is null and snooze_reason is null ok from follow_ups where id = $1`, [d.id])).ok === true);
ok("half a snooze is refused by the table", (await sqlstate(`update follow_ups set snoozed_until = now() + interval '1 day' where id = $1`, [d.id])) === "23514");

// ── one call, several lines; a bulk close — all or nothing (D-WD26, D-WD30) ────────────────────
const e1 = await line(), e2 = await line(), e3 = await line();
const actionsOf = async (ids) => (await one(`select count(*)::int n from follow_up_actions where follow_up_id = any($1::uuid[])`, [ids])).n;
ok("one stale version refuses the whole call (WD013)",
  (await act([{ id: e1.id, version: 1, action: "called" }, { id: e2.id, version: 9, action: "called" }, { id: e3.id, version: 1, action: "called" }])) === "WD013" &&
  (await actionsOf([e1.id, e2.id, e3.id])) === 0 && (await row(e1.id)).status === "new");
ok("the same line twice is refused (WD017)", (await act([{ id: e1.id, version: 1, action: "called" }, { id: e1.id, version: 2, action: "note", note: "x" }])) === "WD017");
ok("three lines, one call: three rows", (await act([{ id: e1.id, version: 1, action: "called" }, { id: e2.id, version: 1, action: "called" }, { id: e3.id, version: 1, action: "called" }])) === null &&
  (await actionsOf([e1.id, e2.id, e3.id])) === 3);
ok("a line of another org stops the call (WD012)", (await act([{ id: e1.id, version: 2, action: "note", note: "x" }], (await one(`select gen_random_uuid() id`)).id)) === "WD012");
ok("more than 200 lines at once is refused (WD017)",
  (await act(Array.from({ length: 201 }, () => ({ id: e1.id, version: 2, action: "note", note: "x" })))) === "WD017");
ok("an empty call is refused (WD017)", (await act([])) === "WD017");
ok("a closed line takes nothing more (WD014)", (await act([{ id: c.id, version: 2, action: "note", note: "x" }])) === "WD014");

// ── the record and the old door ────────────────────────────────────────────────────────────────
ok("the record is still append-only (WD011)", (await sqlstate(`update follow_up_actions set due_at = now() where follow_up_id = $1`, [b.id])) === "WD011");
const old = await line();
ok("0653's transition_follow_up still answers for the code serving during the deploy",
  (await sqlstate(`select transition_follow_up($1,$2,$3,'closed_fixed',null,1)`, [ORG, old.id, USER])) === null &&
  (await row(old.id)).outcome_code === null);
ok("act_on_follow_ups is closed to the browser",
  (await one(`select has_function_privilege('authenticated', 'act_on_follow_ups(uuid,uuid,jsonb)', 'execute') p`)).p === false);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
