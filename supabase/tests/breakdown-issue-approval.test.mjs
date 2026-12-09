// Silvicom 360 — a breakdown case's "can wait" FleetPal issue (migration 0753, REPAIR-WORKER-PLAN RW-R3, D-RW36,
// D-RW41; MAIN rulings D-RW55, D-RW56).
//
// What the database promises before any caller merges: the road worker proposes ONE issue per open case (words,
// FleetPal priority, VMRS component), a member of THIS organization approves it at the version they saw, and lane
// F's executor records FleetPal's id once — a different id is refused. Proposals and records are the policy's, the
// approval is the person's, and only the service role reaches any door. Whether the approver holds
// maintenance.approve_work_orders is the API's check (0737's split; the migration's header says why).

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
  else { fail++; console.log(`  FAIL  ${name}  ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];

await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (
    id text primary key, name text, public boolean default false, file_size_limit bigint,
    allowed_mime_types text[], owner uuid, created_at timestamptz default now(),
    updated_at timestamptz default now()
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz default now()
  );
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text)
  returns text[] language sql immutable as $fn$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
  $fn$;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create role supabase_auth_admin nologin;
  create role authenticated nologin;
  create role anon nologin;
  create role service_role nologin bypassrls;
`);
await db.exec(
  "grant usage on schema public, storage to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on tables to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;" +
    "alter default privileges in schema storage grant all on tables to anon, authenticated, service_role;",
);
for (const f of MIGRATIONS)
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));


const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Silvicom') returning id`)).id;
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Other') returning id`)).id;
const ANA = (await one(`insert into auth.users (email) values ('ana@silvicom.test') returning id`)).id;
const STRANGER = (await one(`insert into auth.users (email) values ('x@other.test') returning id`)).id;
await db.query(`insert into memberships (org_id, user_id, role) values ($1,$2,'admin')`, [ORG, ANA]);
await db.query(`insert into memberships (org_id, user_id, role) values ($1,$2,'admin')`, [OTHER, STRANGER]);
const truck = async (n, org = ORG) =>
  (await one(`insert into vehicles (org_id, unit_number, tank_capacity_gal) values ($1,$2,150) returning id`, [org, n])).id;
const runOf = async (org = ORG) =>
  (await one(`insert into ops_playbook_runs (org_id, playbook_key, playbook_version, subject_kind, subject_id) values ($1,'repairs',1,'breakdown','x') returning id`, [org])).id;
const POLICY = "policy:repairs";
const RUN = await runOf();
const THEIR_RUN = await runOf(OTHER);

const code = async (fn) => { try { await fn(); return null; } catch (e) { return e.code ?? String(e.message); } };
const open = async (vehicle, org = ORG) =>
  (await db.query(`select open_breakdown_as_policy($1::uuid, $2, $3::jsonb) as r`, [org, POLICY,
    JSON.stringify({ unit_kind: "truck", vehicle_id: vehicle, opened_from: "stop_lamp", signal: { source_kind: "samsara_warning", source_id: `w-${vehicle}` } })])).rows[0].r;
const ver = async (id) => (await one(`select version from breakdowns where id=$1`, [id])).version;
const issue = { name: "Coolant temp sensor — check at next yard visit", description: "STOP lamp cleared; maker-specific code needs a scan", priority: "MEDIUM", component: "fp-comp-042" };
const propose = async (id, version, i = issue, o = {}) =>
  (await db.query(`select propose_breakdown_issue($1::uuid, $2, $3::uuid, $4::uuid, $5, $6::jsonb) as r`,
    [o.org ?? ORG, o.policy ?? POLICY, o.run === undefined ? RUN : o.run, id, version, JSON.stringify(i)])).rows[0].r;
const approve = async (id, version, actor = ANA, org = ORG) =>
  (await db.query(`select approve_breakdown_issue($1::uuid, $2::uuid, $3::uuid, $4) as r`, [org, actor, id, version])).rows[0].r;
const record = async (id, fp, o = {}) =>
  (await db.query(`select record_breakdown_issue($1::uuid, $2, $3::uuid, $4::uuid, $5) as r`,
    [o.org ?? ORG, o.policy ?? POLICY, o.run ?? RUN, id, fp])).rows[0].r;
const act = async (id, version, action, payload) =>
  (await db.query(`select act_on_breakdown($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb) as r`, [ORG, ANA, id, version, action, JSON.stringify(payload)])).rows[0].r;
const issueEvents = async (id) => (await db.query(`select kind, actor_id, policy, payload from breakdown_events where breakdown_id=$1 and kind like 'issue_%' order by created_at, id`, [id])).rows;

// ── 1. the happy path: propose → approve → record, each at its version ─────────────────────────────────
const A = await truck("5001");
const a = await open(A);
const v0 = await ver(a.id);
const p = await propose(a.id, v0);
ok("the worker proposes an issue on an open case; the case moves one version", p.version === v0 + 1 && (await ver(a.id)) === v0 + 1);
const ap = await approve(a.id, v0 + 1);
ok("⚠ a member approves it at the version they saw", ap.version === v0 + 2);
const rec = await record(a.id, "fp-issue-9");
ok("lane F records FleetPal's issue id once", rec.recorded === true && rec.version === v0 + 3);
const ev = await issueEvents(a.id);
ok("⚠ three events: proposed and recorded by the policy, approved by the person — never both, never neither",
  ev.map((e) => `${e.kind}:${e.actor_id ? "person" : e.policy}`).join(",") === `issue_proposed:${POLICY},issue_approved:person,issue_recorded:${POLICY}`, JSON.stringify(ev));
ok("the proposal keeps the issue's words, priority, component and run",
  ev[0].payload.name === issue.name && ev[0].payload.priority === "MEDIUM" && ev[0].payload.component === "fp-comp-042" && ev[0].payload.run_id === RUN);
ok("the approval names the version it approved", ev[1].payload.approved_version === v0 + 1 && ev[1].actor_id === ANA);
ok("the same FleetPal id again is a no-op", (await record(a.id, "fp-issue-9")).recorded === false && (await issueEvents(a.id)).length === 3);
ok("⚠ a DIFFERENT FleetPal id is refused (BD006)", (await code(() => record(a.id, "fp-issue-10"))) === "BD006");

// ── 2. the approval is the person's, at the version, once ─────────────────────────────────────────────
const B = await truck("5002");
const b = await open(B);
await propose(b.id, await ver(b.id));
const vb = await ver(b.id);
ok("⚠ an approval at a stale version is refused (BD002)", (await code(() => approve(b.id, vb - 1))) === "BD002");
ok("⚠ an approval with no person is refused (BD004)", (await code(() => approve(b.id, vb, null))) === "BD004");
ok("⚠ a person who is not a member of this organization is refused (BD001)", (await code(() => approve(b.id, vb, STRANGER))) === "BD001");
ok("⚠ another organization cannot approve our case (BD001)", (await code(() => approve(b.id, vb, STRANGER, OTHER))) === "BD001");
ok("⚠ nothing is recorded before an approval (BD003)", (await code(() => record(b.id, "fp-x"))) === "BD003");
await approve(b.id, vb);
ok("a second approval is refused (BD003)", (await code(() => approve(b.id, vb + 1))) === "BD003");
ok("an issue event cannot be written by both a person and a policy (the principal check)",
  (await code(() => db.query(`insert into breakdown_events (org_id, breakdown_id, kind, from_status, to_status, actor_id, policy) values ($1,$2,'issue_approved','open','open',$3,$4)`, [ORG, b.id, ANA, POLICY]))) !== null);
ok("an issue_proposed event cannot be written by a person",
  (await code(() => db.query(`insert into breakdown_events (org_id, breakdown_id, kind, from_status, to_status, actor_id) values ($1,$2,'issue_proposed','open','open',$3)`, [ORG, b.id, ANA]))) !== null);

// ── 3. proposing: once, on an open case, with whole values, by a run of this org ───────────────────────
const C = await truck("5003");
const c = await open(C);
const vc = await ver(c.id);
ok("nothing to approve before a proposal (BD003)", (await code(() => approve(c.id, vc))) === "BD003");
for (const [what, bad] of [["no name", { ...issue, name: " " }], ["a name over 150", { ...issue, name: "x".repeat(151) }],
  ["a priority FleetPal does not take", { ...issue, priority: "URGENT" }], ["no priority", { ...issue, priority: undefined }],
  ["no component", { ...issue, component: "" }], ["a description over 1000", { ...issue, description: "x".repeat(1001) }]])
  ok(`a proposal with ${what} is refused (BD004)`, (await code(() => propose(c.id, vc, bad))) === "BD004");
ok("a policy not shaped policy:<playbook> is refused (BD004)", (await code(() => propose(c.id, vc, issue, { policy: "repairs" }))) === "BD004");
ok("a proposal with no run is refused (BD004)", (await code(() => propose(c.id, vc, issue, { run: null }))) === "BD004");
ok("⚠ another organization's run is refused (BD001)", (await code(() => propose(c.id, vc, issue, { run: THEIR_RUN }))) === "BD001");
ok("⚠ another organization cannot propose on our case (BD001)", (await code(() => propose(c.id, vc, issue, { org: OTHER, run: THEIR_RUN }))) === "BD001");
ok("a proposal at a stale version is refused (BD002)", (await code(() => propose(c.id, vc - 1))) === "BD002");
ok("nothing was written by the refusals", (await issueEvents(c.id)).length === 0 && (await ver(c.id)) === vc);
await propose(c.id, vc);
ok("⚠ a second proposal on the same case is refused (BD003) — one question, one answer", (await code(() => propose(c.id, vc + 1))) === "BD003");

// ── 4. a case somebody moved on, or closed ─────────────────────────────────────────────────────────────
const D = await truck("5004");
const d = await open(D);
await propose(d.id, await ver(d.id));
const note = await act(d.id, await ver(d.id), "note", { note: "called the driver" });
ok("⚠ a person's act after the proposal makes the version stale: approving the old version is refused (BD002)",
  (await code(() => approve(d.id, note.version - 1))) === "BD002");
await act(d.id, note.version, "closed", { reason: "repaired_on_road" });
ok("⚠ a closed case cannot be approved (BD003)", (await code(() => approve(d.id, note.version + 1))) === "BD003");
const E = await truck("5005");
const e = await open(E);
ok("a closed case cannot be proposed on (BD003)",
  (await code(async () => { await act(e.id, await ver(e.id), "closed", { reason: "not_needed" }); await propose(e.id, await ver(e.id)); })) === "BD003");
const F = await truck("5006");
const f = await open(F);
await propose(f.id, await ver(f.id));
await approve(f.id, await ver(f.id));
await act(f.id, await ver(f.id), "closed", { reason: "repaired_in_shop" });
ok("an approved issue on a case closed since is still recorded — FleetPal has it", (await record(f.id, "fp-issue-77")).recorded === true);
ok("recording names a run of this org (BD001 for theirs)", (await code(() => record(f.id, "fp-issue-77", { run: THEIR_RUN }))) === "BD001");

// ── 5. grants: service role only ───────────────────────────────────────────────────────────────────────
async function asRole(role, sql, params = []) {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}`);
    await db.query(sql, params);
    await db.exec("rollback");
    return null;
  } catch (err) {
    await db.exec("rollback");
    return err.code ?? String(err.message);
  }
}
const G = await truck("5007");
const g = await open(G);
for (const role of ["anon", "authenticated"]) {
  ok(`⚠ ${role} cannot propose`, (await asRole(role, `select propose_breakdown_issue($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, 1, '{}'::jsonb)`, [ORG, RUN, g.id])) === "42501");
  ok(`⚠ ${role} cannot approve`, (await asRole(role, `select approve_breakdown_issue($1::uuid, $2::uuid, $3::uuid, 1)`, [ORG, ANA, g.id])) === "42501");
  ok(`⚠ ${role} cannot record`, (await asRole(role, `select record_breakdown_issue($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, 'x')`, [ORG, RUN, g.id])) === "42501");
  ok(`⚠ ${role} cannot call the helpers`, (await asRole(role, `select breakdown_issue_has($1::uuid, $2::uuid, 'issue_proposed')`, [ORG, g.id])) === "42501");
}
ok("service_role can propose", (await asRole("service_role", `select propose_breakdown_issue($1::uuid, 'policy:repairs', $2::uuid, $3::uuid, $4, $5::jsonb)`, [ORG, RUN, g.id, await ver(g.id), JSON.stringify(issue)])) === null);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
