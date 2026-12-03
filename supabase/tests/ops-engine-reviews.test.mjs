// Silvicom 360 — the review ledger, the harm breaker and the promotion preconditions (migration 0703, ORC-K5,
// docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md §4b D-ORC31–D-ORC34).
//
// What these pin (§8.3b's "Proven by" for ORC-K5, plus the rules each depends on):
//   · an empty pilot promotes nobody — leaving Watch needs a pilot AND a holdout of active vehicles;
//   · an overlapping list is refused;
//   · a harmful send demotes the playbook to watch, as policy:ops-breaker, and records ONE harm_flagged event —
//     the need for the urgent engine case, which ORC-K6 opens through followups.open_case (lane C's ORC-C4);
//   · `act` of a driver-facing playbook without counsel's attestation is refused;
//   · a review is append-only, the newest per decision × reviewer counts, nobody grades their own approval, and
//     only a send can be harmful;
//   · the evidence counts only the versions asked for, from when the mode was entered, with its calendar span.
//
// Run: node supabase/tests/ops-engine-reviews.test.mjs   (needs `pnpm --filter @silvicom/shared build:rn`)
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const { OPS_HARM_KINDS, OPS_MACHINE_HARM_KINDS, OPS_REVIEW_VERDICTS } = await import("../../packages/shared/dist/index.js");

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
const user = async (email) => (await one(`insert into auth.users (email) values ($1) returning id`, [email])).id;
const OWNER = await user("owner@example.com");
const REVIEWER = await user("reviewer@example.com");
const APPROVER = await user("approver@example.com");
const truck = async (unit, extra = "") => (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal${extra ? ", " + extra.split("=")[0] : ""}) values ($1,$2,150${extra ? ", " + extra.split("=")[1] : ""}) returning id`, [ORG, unit])).id;
const V1 = await truck("765");
const V2 = await truck("766");
const V3 = await truck("767");
const WINDING = await truck("768", "winding_down=true");

// ── vocabularies: the CHECKs equal the shared lists ────────────────────────────────────────────────────
const checkWords = async (con) => [...(await one(`select pg_get_constraintdef(oid) d from pg_constraint where conname=$1`, [con])).d.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
ok("ops_reviews' verdict CHECK is exactly OPS_REVIEW_VERDICTS", JSON.stringify(await checkWords("ops_reviews_verdict_check")) === JSON.stringify([...OPS_REVIEW_VERDICTS].sort()));
ok("ops_reviews' harm_kind CHECK is exactly OPS_HARM_KINDS (D-ORC33's nine)", JSON.stringify(await checkWords("ops_reviews_harm_kind_check")) === JSON.stringify([...OPS_HARM_KINDS].sort()));

// ── D-ORC34: the preconditions ─────────────────────────────────────────────────────────────────────────
const save = (playbook, patch, from = null, evidence = null) =>
  one(`select * from ops_save_settings($1,$2,$3,$4::jsonb,$5,$6::jsonb,'note')`, [ORG, playbook, OWNER, JSON.stringify(patch), from, evidence === null ? null : JSON.stringify(evidence)]);
const saveState = (playbook, patch, from = null, evidence = null) =>
  sqlstate(`select * from ops_save_settings($1,$2,$3,$4::jsonb,$5,$6::jsonb)`, [ORG, playbook, OWNER, JSON.stringify(patch), from, evidence === null ? null : JSON.stringify(evidence)]);
const modeOf = async (playbook) => (await one(`select mode from ops_playbook_settings where org_id=$1 and playbook_key=$2`, [ORG, playbook]))?.mode ?? null;
const promotionCount = async (playbook) => (await one(`select count(*)::int n from ops_promotions where org_id=$1 and playbook_key=$2`, [ORG, playbook])).n;

ok("an empty pilot promotes nobody: leaving watch with no pilot and no holdout is refused, and nothing is written",
  (await saveState("idling", { mode: "confirm" }, "watch")) === "22023" && (await modeOf("idling")) === null && (await promotionCount("idling")) === 0);
await save("idling", { pilotVehicleIds: [V1] });
ok("a pilot without a holdout still cannot leave watch",
  (await saveState("idling", { mode: "confirm" }, "watch")) === "22023" && (await modeOf("idling")) === "watch");
ok("an overlapping list is refused (23514) and nothing changes",
  (await saveState("idling", { holdoutVehicleIds: [V1] })) === "23514" &&
  (await one(`select holdout_vehicle_ids h from ops_playbook_settings where org_id=$1 and playbook_key='idling'`, [ORG])).h.length === 0);
ok("an overlap is refused even when both lists arrive in one patch",
  (await saveState("idling", { pilotVehicleIds: [V2], holdoutVehicleIds: [V2] })) === "23514");
await save("idling", { holdoutVehicleIds: [WINDING] });
ok("a holdout truck that is winding down keeps the playbook in watch", (await saveState("idling", { mode: "confirm" }, "watch")) === "22023");
await save("idling", { holdoutVehicleIds: [V2] });
const toConfirm = await save("idling", { mode: "confirm" }, "watch", { reviewed: 100, real: 96 });
ok("with a pilot and a holdout of active vehicles, watch → confirm is written with its promotion row",
  toConfirm.mode === "confirm" && toConfirm.promotion_id !== null && (await promotionCount("idling")) === 1);
ok("lowering needs no list and no evidence", (await save("idling", { mode: "watch" }, "confirm")).mode === "watch");
ok("a playbook the route says is not about vehicles leaves watch with empty lists",
  (await save("connector_watch", { mode: "confirm" }, "watch", { vehicleSubjects: false })).mode === "confirm");

ok("act of a driver-facing playbook without counsel's attestation is refused",
  (await saveState("connector_watch", { mode: "act" }, "confirm", { vehicleSubjects: false })) === "22023" && (await modeOf("connector_watch")) === "confirm");
ok("an attestation dated in the future is refused",
  (await saveState("connector_watch", { mode: "act" }, "confirm", { attestation: { reference: "Counsel memo 7", date: "2999-01-01" } })) === "22023");
ok("an attestation with no reference is refused",
  (await saveState("connector_watch", { mode: "act" }, "confirm", { attestation: { reference: " ", date: "2026-11-30" } })) === "22023");
const toAct = await save("connector_watch", { mode: "act" }, "confirm", { attestation: { reference: "Counsel memo 7", date: "2026-11-30" } });
const actRow = await one(`select evidence from ops_promotions where id=$1`, [toAct.promotion_id]);
ok("with counsel's reference and date, act is written and the promotion row carries the attestation",
  toAct.mode === "act" && actRow.evidence.attestation.reference === "Counsel memo 7");
ok("a playbook the route says reaches no driver goes to act without one",
  (await save("card_watch", { mode: "confirm" }, "watch", { vehicleSubjects: false })).mode === "confirm" &&
  (await save("card_watch", { mode: "act" }, "confirm", { driverFacing: false })).mode === "act");

ok("pilot: all is refused while the playbook is in watch (it follows the pilot, never precedes it)",
  (await saveState("idling", { pilotAll: true })) === "22023");
ok("pilot: all is written for a playbook in act, and never on the cap row",
  (await save("connector_watch", { pilotAll: true })).mode === "act" &&
  (await one(`select pilot_all from ops_playbook_settings where org_id=$1 and playbook_key='connector_watch'`, [ORG])).pilot_all === true &&
  (await saveState("*", { pilotAll: true })) === "22023");
await save("card_watch", { pilotAll: true });
ok("lowering a fleet-wide playbook to watch is never refused, and it clears pilot: all",
  (await save("card_watch", { mode: "watch" }, "act")).mode === "watch" &&
  (await one(`select pilot_all from ops_playbook_settings where org_id=$1 and playbook_key='card_watch'`, [ORG])).pilot_all === false);

// ── runs, steps and actions as the runner writes them ─────────────────────────────────────────────────
await save("idling", { mode: "confirm" }, "watch", { reviewed: 100 });
await save("idling", { mode: "act" }, "confirm", { attestation: { reference: "Counsel memo 7", date: "2026-11-30" } });
async function run(subject, version = 3) {
  const s = await one(`select * from ops_start_run($1,'idling',$2,'vehicle',$3)`, [ORG, version, subject]);
  return one(`select id, created_at, version from ops_playbook_runs where id=$1`, [s.run_id]);
}
const step = (r, key, attempt, kind, outcome, extra = {}) =>
  one(`select * from ops_record_step($1,$2,$3,$4,$5,$6,$7,$8,$9,null,'policy:idling',null,$10,null,$11::jsonb)`,
    [ORG, r.id, r.created_at, key, attempt, kind, outcome, extra.version ?? 3, extra.hold ?? null, extra.action ?? null, JSON.stringify({ playbook: "idling", ...(extra.detail ?? {}) })]);
async function sent(r, key = "first") {
  const a = await one(`select * from ops_open_action($1,$2,$3,$4,1,'messaging.message_driver','policy:idling','{}'::jsonb)`, [ORG, r.id, r.created_at, key]);
  await step(r, key, 1, "act", "acted", { action: a.action_id });
  await one(`select ops_action_transition($1,$2,'mark_sent')`, [ORG, a.action_id]);
  await one(`select ops_action_transition($1,$2,'succeed')`, [ORG, a.action_id]);
  return a.action_id;
}
const harmCheck = (r, action, key, harmful, unchecked = []) =>
  one(`select * from ops_record_harm_check($1,$2,$3,$4,$5,1,'policy:idling',$6::text[],$7::text[])`, [ORG, r.id, r.created_at, action, `harm_${key}`, harmful, unchecked]);
const review = (u, r, key, attempt, verdict, harm = null) =>
  one(`select * from ops_record_review($1,$2,'idling',$3,$4,$5,$6,$7,$8,'n')`, [ORG, u, r.id, r.created_at, key, attempt, verdict, harm]);
// 0707 (engine audit 2026-12-03, defect 2): only a decision its day's seeded sample drew may be graded, so each
// decision reviewed below is first recorded as drawn — as the API records `opsReviewSample`'s draw.
const sampled = (r, key, attempt, playbook = "idling") =>
  one(`select ops_record_review_sample($1,$2,'2026-11-10','seed',$3::jsonb) n`, [ORG, playbook, JSON.stringify([{ runId: r.id, runCreatedAt: r.created_at, stepKey: key, attempt }])]);
const reviewState = (u, r, key, attempt, verdict, harm = null, playbook = "idling", org = ORG) =>
  sqlstate(`select * from ops_record_review($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [org, u, playbook, r.id, r.created_at, key, attempt, verdict, harm]);

// ── D-ORC33: a harmful send trips the breaker ─────────────────────────────────────────────────────────
await save("idling", { pilotAll: true });
const R1 = await run("truck-1");
const clean = await sent(R1, "first");
const c = await harmCheck(R1, clean, "first", [], []);
ok("a clean send's check is a done step of its own, and changes no mode",
  c.demoted === false && (await one(`select outcome from ops_playbook_steps where run_id=$1 and step_key='harm_first'`, [R1.id])).outcome === "done" && (await modeOf("idling")) === "act");
const bad = await sent(R1, "second");
const h = await harmCheck(R1, bad, "second", ["quiet_hours", "duplicate"]);
const h2 = await harmCheck(R1, bad, "second", ["quiet_hours", "duplicate"]);
const flagged = await all(`select detail from ops_action_events where action_id=$1 and event='harm_flagged'`, [bad]);
const breaker = await all(`select from_mode, to_mode, decided_by, decided_as, evidence from ops_promotions where org_id=$1 and playbook_key='idling' and decided_as is not null`, [ORG]);
const hstep = await one(`select outcome, hold_reason, detail from ops_playbook_steps where run_id=$1 and step_key='harm_second'`, [R1.id]);
ok("a harmful send demotes to watch at once, as policy:ops-breaker with no person, and fleet-wide is cleared",
  h.demoted === true && (await modeOf("idling")) === "watch" &&
  (await one(`select pilot_all from ops_playbook_settings where org_id=$1 and playbook_key='idling'`, [ORG])).pilot_all === false && breaker.length === 1 && breaker[0].from_mode === "act" &&
  breaker[0].to_mode === "watch" && breaker[0].decided_by === null && breaker[0].decided_as === "policy:ops-breaker" && breaker[0].evidence.breaker.actionId === bad);
ok("a harmful send opens one case: ONE harm_flagged event (K6 opens the case from it) and one held step, however often it is replayed",
  h2.replayed === true && h2.demoted === false && flagged.length === 1 && flagged[0].detail.kinds.join() === "quiet_hours,duplicate" &&
  flagged[0].detail.by === "policy:idling" && hstep.outcome === "held" && hstep.hold_reason === "harmful_send");
ok("a harm check names only the machine's seven kinds",
  OPS_MACHINE_HARM_KINDS.length === 7 && (await sqlstate(`select * from ops_record_harm_check($1,$2,$3,$4,'harm_x',1,'policy:idling',array['wrong_content'],'{}')`, [ORG, R1.id, R1.created_at, bad])) === "22023");
ok("a breaker row must name the breaker, and a person's row must name the person",
  (await sqlstate(`insert into ops_promotions (org_id, playbook_key, from_mode, to_mode, evidence) values ($1,'x_y','act','watch','{}')`, [ORG])) === "23514" &&
  (await sqlstate(`insert into ops_promotions (org_id, playbook_key, from_mode, to_mode, evidence, decided_by, decided_as) values ($1,'x_y','act','watch','{}',$2,'policy:ops-breaker')`, [ORG, OWNER])) === "23514");

// ── D-ORC31: reviews ──────────────────────────────────────────────────────────────────────────────────
const R2 = await run("truck-2");
await step(R2, "first", 1, "act", "would_act");
await sampled(R2, "first", 1);
const rv1 = await review(REVIEWER, R2, "first", 1, "not_real");
await review(REVIEWER, R2, "first", 1, "real");
const rows = await all(`select verdict, playbook_version from ops_reviews where run_id=$1 order by created_at`, [R2.id]);
ok("a review of a would_act is recorded with the step's version; a correction is a new row", rv1.demoted === false && rows.length === 2 && rows[0].playbook_version === 3);
ok("a review cannot be edited or deleted, even by the service role",
  (await sqlstate(`update ops_reviews set verdict='real'`)) === "OP001" && (await sqlstate(`delete from ops_reviews`)) === "OP001");
ok("a review in another org, or of another playbook's decision, is refused",
  (await reviewState(REVIEWER, R2, "first", 1, "real", null, "idling", OTHER)) === "P0002" &&
  (await reviewState(REVIEWER, R2, "first", 1, "real", null, "tires")) === "22023");
ok("only a send can be harmful", (await reviewState(REVIEWER, R2, "first", 1, "real", "wrong_content")) === "22023");
await step(R2, "verify", 1, "verify", "done");
ok("a verify that acted is not a decision to review; a held one is",
  (await reviewState(REVIEWER, R2, "verify", 1, "real")) === "22023" &&
  (await step(R2, "verify", 2, "verify", "held", { hold: "counting" })) && (await sampled(R2, "verify", 2)) && (await reviewState(REVIEWER, R2, "verify", 2, "not_real")) === null);

const R3 = await run("truck-3");
const prepared = (await one(`select * from ops_open_action($1,$2,$3,'first',1,'messaging.message_driver','policy:idling','{}'::jsonb)`, [ORG, R3.id, R3.created_at])).action_id;
await step(R3, "first", 1, "act", "awaiting_confirm", { action: prepared });
await sampled(R3, "first", 1);
await db.query(`insert into ops_action_events (org_id, action_id, event, status, detail) values ($1,$2,'approved','pending',$3::jsonb)`, [ORG, prepared, JSON.stringify({ by: APPROVER, playbook: "idling", decided: true })]);
ok("nobody grades an action they approved themselves (42501); someone else may",
  (await reviewState(APPROVER, R3, "first", 1, "real")) === "42501" && (await reviewState(REVIEWER, R3, "first", 1, "real")) === null);

// A reviewer's harm trips the breaker too.
await save("idling", { mode: "confirm" }, "watch", { reviewed: 100 });
const R4 = await run("truck-4");
const r4send = await sent(R4, "first");
await sampled(R4, "first", 1);
const rh = await review(REVIEWER, R4, "first", 1, "real", "wrong_content");
ok("a reviewer's harmful verdict demotes the playbook and is a harm_flagged event naming the reviewer",
  rh.demoted === true && (await modeOf("idling")) === "watch" &&
  (await one(`select detail from ops_action_events where action_id=$1 and event='harm_flagged'`, [r4send])).detail.by === `user:${REVIEWER}`);

// ── D-ORC32: the evidence ─────────────────────────────────────────────────────────────────────────────
// A fresh playbook, so `since` is the start: decisions on version 2 and 3 across days, each reviewed.
const SINCE = null;
async function decisionOn(day, version, verdicts) {
  const r = await run(`ev-${day}-${version}-${Math.random()}`, version);
  await db.query(
    `insert into ops_playbook_steps (run_id, run_created_at, org_id, step_key, attempt, kind, outcome, playbook_version, detail, created_at)
     values ($1,$2,$3,'first',1,'act','would_act',$4,'{"playbook":"tires"}'::jsonb,$5)`,
    [r.id, r.created_at, ORG, version, `2026-11-${String(day).padStart(2, "0")}T18:00:00Z`]);
  await sampled(r, "first", 1, "tires");
  for (const [u, v] of verdicts) {
    await db.query(`insert into ops_reviews (org_id, run_id, run_created_at, step_key, attempt, playbook_key, playbook_version, reviewer, verdict)
                    values ($1,$2,$3,'first',1,'tires',$4,$5,$6)`, [ORG, r.id, r.created_at, version, u, v]);
  }
}
await decisionOn(1, 3, [[REVIEWER, "real"]]);
await decisionOn(4, 3, [[REVIEWER, "real"], [APPROVER, "cannot_tell"]]);
await decisionOn(7, 3, [[REVIEWER, "real"]]);
await decisionOn(2, 2, [[REVIEWER, "not_real"]]);
await decisionOn(3, 3, []);
const ev = (from, to) => one(`select * from ops_promotion_evidence($1,'tires',$2,$3,$4,'America/Chicago')`, [ORG, from, to, SINCE]);
const v3 = await ev(3, 3);
ok("only the current version's decisions count, and a decision is real only when every reviewer's newest verdict says so",
  v3.reviewed === 3 && v3.judged_real === 2, JSON.stringify(v3));
ok("the span is calendar days in the carrier's zone, first to last inclusive", v3.reviewed_days === 7, JSON.stringify(v3));
const v23 = await ev(2, 3);
ok("a version that carries evidence from an older one counts both", v23.reviewed === 4 && v23.judged_real === 2 && v23.reviewed_days === 7);
const idl = await one(`select * from ops_promotion_evidence($1,'idling',3,3,null,'UTC')`, [ORG]);
ok("a correction counts: the reviewer's newest verdict (real, after not_real) is the one read", idl.reviewed === 3 && idl.judged_real === 3, JSON.stringify(idl));
ok("harmful sends are counted from the machine and the reviewers, and sends with no complete check are unchecked",
  idl.harmful_sends === 2 && idl.harm_unchecked === 1, JSON.stringify(idl));

// ── grants and RLS ────────────────────────────────────────────────────────────────────────────────────
ok("ops_reviews has RLS on", (await one(`select relrowsecurity r from pg_class where relname='ops_reviews'`)).r === true);
for (const fn of ["ops_record_review", "ops_record_harm_check", "ops_promotion_evidence", "ops_save_settings"]) {
  const g = await one(`select bool_or(has_function_privilege('anon', p.oid, 'execute')) a, bool_or(has_function_privilege('authenticated', p.oid, 'execute')) u,
                              bool_or(has_function_privilege('service_role', p.oid, 'execute')) s from pg_proc p where p.proname=$1`, [fn]);
  ok(`${fn} is the service role's alone`, g.a === false && g.u === false && g.s === true);
}
const tb = await one(`select has_function_privilege('service_role', 'public.ops_trip_breaker(uuid,text,jsonb)', 'execute') s`);
ok("the breaker cannot be called on its own, only by the two writers that record a harm", tb.s === false);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
