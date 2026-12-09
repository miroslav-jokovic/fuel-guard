// Silvicom 360 — the Follow-ups desk as the case desk (migration 0695, OPERATIONS-ORCHESTRATOR-PLAN ORC-C1).
//
// What the database itself promises: the case's subjects, sources and recorded actions are exactly the shared
// lists; a rung is recorded once however often the runner retries it; a playbook closes only a case no person
// touched and re-opens only its own close inside the rule's window (D-ORC8); every act names a person or a
// policy, never both, never neither.
//
// Run: node supabase/tests/follow-up-cases.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FOLLOW_UP_RECORDED_ACTIONS, FOLLOW_UP_SOURCE_KINDS, FOLLOW_UP_SUBJECTS } from "../../packages/shared/dist/index.js";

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
const OTHER_ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Other') returning id`)).id;

let n = 0;
const kase = async (o = {}) => (await one(
  `insert into follow_ups (org_id, rule_key, category, severity, subject_kind, subject_samsara_id, first_at, last_at, source_kind, source_id)
   values ($1, $2, 'maintenance', 'normal', $3, $4, now() - interval '1 hour', now(), $5, $6) returning id, version`,
  [o.org ?? ORG, o.rule ?? "play:tires", o.subject ?? "truck", o.key ?? `s-${++n}`, o.sourceKind ?? null, o.sourceId ?? null],
)) ;
const row = async (id) => one(`select * from follow_ups where id = $1`, [id]);
const asPolicy = (id, action, version, o = {}) => sqlstate(
  `select act_on_follow_up_as_policy($1, $2, $3, $4, $5, $6, $7::smallint, $8)`,
  [o.org ?? ORG, id, o.policy ?? "policy:tires", action, version, o.note ?? null, o.level ?? null, o.window ?? null],
);
const result = async (id, action, version, o = {}) => (await one(
  `select act_on_follow_up_as_policy($1, $2, $3, $4, $5, $6, $7::smallint, $8) r`,
  [o.org ?? ORG, id, o.policy ?? "policy:tires", action, version, o.note ?? null, o.level ?? null, o.window ?? null],
)).r;
const personAct = (id, version, item) => sqlstate(`select act_on_follow_ups($1, $2, $3::jsonb)`, [ORG, USER, JSON.stringify([{ id, version, ...item }])]);
const actions = async (id) => (await db.query(`select action, actor_id, policy, escalation_level from follow_up_actions where follow_up_id = $1 order by created_at, id`, [id])).rows;
const checkOf = async (name) => (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conname = $1`, [name])).d;
const quoted = (d) => [...d.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

console.log("\n── the shared lists are the CHECKs ──");
ok("subject_kind CHECK equals FOLLOW_UP_SUBJECTS", same(quoted(await checkOf("follow_ups_subject_kind_check")), FOLLOW_UP_SUBJECTS));
ok("source_kind CHECK equals FOLLOW_UP_SOURCE_KINDS", same(quoted(await checkOf("follow_ups_source_kind_known")), FOLLOW_UP_SOURCE_KINDS));
ok("action CHECK equals person actions + policy actions", same(quoted(await checkOf("follow_up_actions_action_check")), FOLLOW_UP_RECORDED_ACTIONS));
// Process v2 R5: the category list is another lane's to extend (IDLE-TEXTS D-IT12), so this pins only that
// THIS migration leaves its CHECK alone — derived from the migration's own text, never a copied list.
const OWN = MIGRATIONS.find((f) => /_follow_up_cases\.sql$/.test(f));
ok("this migration leaves the category CHECK to its owner (idling is IDLE-TEXTS D-IT12's)",
  !!OWN && !/category_check/.test(read(join("migrations", OWN))));

console.log("\n── the case's new columns ──");
const card = await kase({ subject: "card", key: "card-7083", sourceKind: "card_fraud_incident", sourceId: "11111111-1111-1111-1111-111111111111" });
ok("a card case opens, its key in subject_samsara_id", (await row(card.id)).subject_kind === "card");
ok("a connector case opens", (await sqlstate(`insert into follow_ups (org_id, rule_key, category, severity, subject_kind, subject_samsara_id, first_at, last_at, source_kind, source_id)
  values ($1,'connector_stale','compliance','high','connector','samsara', now(), now(), 'connector', 'samsara')`, [ORG])) === null);
ok("an unknown subject is refused", (await sqlstate(`insert into follow_ups (org_id, rule_key, category, severity, subject_kind, subject_samsara_id, first_at, last_at)
  values ($1,'x','maintenance','normal','tractor','1', now(), now())`, [ORG])) === "23514");
// 0747 (REPAIR-WORKER-PLAN D-RW49): a hand-off about a bill that names no unit we can trust; its key is the
// repair_bill_mails id. 0653's open-problem index keeps it to one open case per bill.
const bill = await kase({ rule: "play:repair_bills:hand_off", subject: "repair_bill", key: "22222222-2222-4222-8222-222222222222" });
ok("a repair_bill case opens, the bill mail's id in subject_samsara_id", (await row(bill.id)).subject_kind === "repair_bill");
ok("a second open case for the same bill is refused (D-ORC8 dedup, 0653's index)",
  (await sqlstate(`insert into follow_ups (org_id, rule_key, category, severity, subject_kind, subject_samsara_id, first_at, last_at)
    values ($1,'play:repair_bills:hand_off','maintenance','normal','repair_bill','22222222-2222-4222-8222-222222222222', now(), now())`, [ORG])) === "23505");
ok("a source kind without its id is refused", (await sqlstate(`update follow_ups set source_id = null where id = $1`, [card.id])) === "23514");
ok("an unknown source kind is refused", (await sqlstate(`update follow_ups set source_kind = 'email' where id = $1`, [card.id])) === "23514");
ok("a new case starts at rung 0 with no escalation time", (await row(card.id)).escalation_level === 0 && (await row(card.id)).escalated_at === null);
ok("a rung without its time is refused", (await sqlstate(`update follow_ups set escalation_level = 1 where id = $1`, [card.id])) === "23514");
ok("a second open case for the same card is refused (D-ORC8 dedup, 0653's index)",
  (await sqlstate(`insert into follow_ups (org_id, rule_key, category, severity, subject_kind, subject_samsara_id, first_at, last_at)
    values ($1,'play:tires','maintenance','normal','card','card-7083', now(), now())`, [ORG])) === "23505");
ok("a person-closed case cannot carry a policy close", (await sqlstate(
  `update follow_ups set closed_by_policy = 'policy:tires' where id = $1`, [card.id])) === "23514");

console.log("\n── escalated: one rung up, replays change nothing ──");
const e = await kase();
ok("rung 1 is taken", (await result(e.id, "escalated", 1, { level: 1 })).changed === true);
let r = await row(e.id);
ok("the case records rung 1, its time, and a new version", r.escalation_level === 1 && r.escalated_at !== null && r.version === 2);
ok("the status does not move", r.status === "new");
ok("a replay of rung 1 changes nothing, even at a stale version", (await result(e.id, "escalated", 1, { level: 1 })).changed === false && (await row(e.id)).version === 2);
ok("rung 2 at a stale version is refused (WD013)", (await asPolicy(e.id, "escalated", 1, { level: 2 })) === "WD013");
ok("rung 2 at the current version is taken", (await result(e.id, "escalated", 2, { level: 2 })).changed === true);
let acts = await actions(e.id);
ok("each rung wrote one action row, by the policy, no person", acts.length === 2 && acts.every((a) => a.action === "escalated" && a.actor_id === null && a.policy === "policy:tires") && acts[1].escalation_level === 2);
ok("a rung outside 1..10 is refused (WD014)", (await asPolicy(e.id, "escalated", 3, { level: 11 })) === "WD014");
const snoozed = await kase();
await personAct(snoozed.id, 1, { action: "snoozed", snoozed_until: new Date(Date.now() + 86_400_000).toISOString(), snooze_reason: "unit_in_shop" });
ok("a line a person set aside is not escalated (WD018, D-ORC10)", (await asPolicy(snoozed.id, "escalated", 2, { level: 1 })) === "WD018");

console.log("\n── closed_fixed: only an untouched case ──");
const untouched = await kase();
ok("the playbook closes an untouched case as fixed", (await asPolicy(untouched.id, "closed_fixed", 1)) === null);
r = await row(untouched.id);
ok("closed fixed, by the policy, nobody in closed_by", r.status === "closed" && r.outcome === "fixed" && r.closed_by === null && r.closed_by_policy === "policy:tires");
const touched = await kase();
await personAct(touched.id, 1, { action: "note", note: "Driver says the tire is fine" });
ok("a case a person acted on is left for the person (WD018)", (await asPolicy(touched.id, "closed_fixed", 2)) === "WD018");
const escOnly = await kase();
await result(escOnly.id, "escalated", 1, { level: 1 });
ok("a playbook's own escalation is not a person's touch", (await asPolicy(escOnly.id, "closed_fixed", 2)) === null);
ok("a closed case is not closed again (WD014)", (await asPolicy(untouched.id, "closed_fixed", 2)) === "WD014");

console.log("\n── reopened: only the playbook's own close, inside the window (D-ORC8) ──");
ok("the playbook's close re-opens inside the window", (await asPolicy(untouched.id, "reopened", 2, { window: 3 })) === null);
r = await row(untouched.id);
ok("re-opened as new, every close column cleared", r.status === "new" && r.outcome === null && r.closed_at === null && r.closed_by_policy === null && r.version === 3);
ok("the record says reopened, by the policy", (await actions(untouched.id)).at(-1).action === "reopened");
const personClosed = await kase();
await personAct(personClosed.id, 1, { action: "closed_fixed", outcome_code: "part_replaced" });
ok("a case a PERSON closed is never re-opened by a playbook (WD018)", (await asPolicy(personClosed.id, "reopened", 2, { window: 30 })) === "WD018");
const old = await kase();
await asPolicy(old.id, "closed_fixed", 1);
await db.query(`update follow_ups set closed_at = now() - interval '4 days' where id = $1`, [old.id]);
ok("past the rule's window it is refused (WD018) — a new case opens instead", (await asPolicy(old.id, "reopened", 2, { window: 3 })) === "WD018");
ok("a re-open needs the window (WD014)", (await asPolicy(old.id, "reopened", 2)) === "WD014");
const twin = await kase();
await asPolicy(twin.id, "closed_fixed", 1);
const sameProblem = (await one(`select subject_samsara_id k from follow_ups where id = $1`, [twin.id])).k;
await kase({ key: sameProblem });
ok("not when the same problem already has an open case (WD018)", (await asPolicy(twin.id, "reopened", 2, { window: 3 })) === "WD018");
ok("an open case is not re-opened (WD014)", (await asPolicy(e.id, "reopened", 3, { window: 3 })) === "WD014");

console.log("\n── the door's limits ──");
ok("a person's action is not a playbook's (WD014)", (await asPolicy(e.id, "called", 3)) === "WD014");
ok("a non-policy principal is refused (WD014)", (await asPolicy(e.id, "escalated", 3, { level: 3, policy: "miki" })) === "WD014");
ok("another org's case is not found (WD012)", (await asPolicy(e.id, "escalated", 3, { level: 3, org: OTHER_ORG })) === "WD012");
ok("the door is closed to the browser",
  (await one(`select has_function_privilege('authenticated', 'act_on_follow_up_as_policy(uuid,uuid,text,text,int,text,smallint,int)', 'execute') p`)).p === false);

console.log("\n── the record ──");
ok("a row with both a person and a policy is refused", (await sqlstate(
  `insert into follow_up_actions (org_id, follow_up_id, action, from_status, to_status, actor_id, policy) values ($1,$2,'note','new','new',$3,'policy:tires')`, [ORG, e.id, USER])) === "23514");
ok("a row with neither is refused", (await sqlstate(
  `insert into follow_up_actions (org_id, follow_up_id, action, from_status, to_status) values ($1,$2,'note','new','new')`, [ORG, e.id])) === "23514");
ok("an escalated row without its rung is refused", (await sqlstate(
  `insert into follow_up_actions (org_id, follow_up_id, action, from_status, to_status, policy) values ($1,$2,'escalated','new','new','policy:tires')`, [ORG, e.id])) === "23514");
ok("the record stays append-only for a policy row (WD011)", (await sqlstate(`update follow_up_actions set note = 'x' where policy is not null`)) === "WD011");
ok("a person's act still writes the person (0665 unchanged)", (await actions(touched.id)).every((a) => a.actor_id === USER && a.policy === null));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
