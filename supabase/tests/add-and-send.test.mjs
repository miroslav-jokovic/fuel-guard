// FuelGuard — 0671: what a link was sent for, and the office finishing a step at the desk
// (ADD-AND-SEND-PLAN.md AS-1).
//
// Applies EVERY migration, same as rls.test.mjs.
//
// Run:  node supabase/tests/add-and-send.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const MIGRATIONS = readdirSync(join(SUPA, "migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort();

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0,
  fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const code = async (fn) => {
  try {
    await fn();
    return null;
  } catch (e) {
    return e.code ?? String(e.message);
  }
};

await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (
    id text primary key, name text, public boolean default false, file_size_limit bigint,
    allowed_mime_types text[], owner uuid, created_at timestamptz default now(), updated_at timestamptz default now()
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz default now()
  );
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text)
  returns text[]
  language sql
  immutable
  as $fn$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
  $fn$;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create role supabase_auth_admin nologin;
  create role authenticated nologin;
  create role anon nologin;
  create role service_role nologin bypassrls;
`);
for (const f of MIGRATIONS)
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'T') returning id`)).id;
const OTHER_ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'U') returning id`)).id;
const ACTOR = (await one(`insert into auth.users (email) values ('office@example.com') returning id`)).id;

let n = 0;
const applicant = async ({ identity = true } = {}) => {
  n++;
  const drv = (
    await one(
      `insert into drivers (org_id, full_name, status, date_of_birth, cdl_number, cdl_state)
         values ($1, $2, 'applicant', $3, $4, $5) returning id`,
      [ORG, `Applicant ${n}`, identity ? "1990-01-01" : null, identity ? "D123" : null, identity ? "IL" : null],
    )
  ).id;
  const inv = (
    await one(
      `insert into application_invitations (org_id, driver_id, token_hash, expires_at, requested_parts)
         values ($1, $2, $3, now() + interval '14 days', '{}') returning id`,
      [ORG, drv, `hash-${n}`],
    )
  ).id;
  await db.query(`insert into application_intakes (org_id, invitation_id) values ($1, $2)`, [ORG, inv]);
  return { drv, inv };
};
const cdlScan = (drv, page) =>
  db.query(
    `insert into documents (id, org_id, subject_type, subject_id, kind, storage_path, content_type, sha256, page)
       values (gen_random_uuid(), $1, 'driver', $2, 'cdl', $3, 'image/jpeg', $4, $5)`,
    [ORG, drv, `x/${drv}/${page}.jpg`, `sha-${drv}-${page}`.padEnd(64, "0").slice(0, 64), page],
  );
const finish = (a, paper = true) =>
  db.query(`select public.complete_applicant_intake_by_office($1,$2,$3,$4,$5,'[]'::jsonb) as t`, [ORG, a.inv, a.drv, ACTOR, paper]);
const addParts = (inv, parts, org = ORG) =>
  db.query(`select public.add_invitation_parts($1,$2,$3) as p`, [org, inv, parts]);

// ── requested_parts ──────────────────────────────────────────────────────────────────────────────
const A = await applicant();
ok("a part outside the catalogue is refused by the CHECK",
  (await code(() => db.query(`update application_invitations set requested_parts = '{mvr}' where id = $1`, [A.inv]))) === "23514");
ok("adding parts to an added-only link sets them",
  JSON.stringify((await addParts(A.inv, ["permissions"])).rows[0].p) === '["permissions"]');
ok("adding more unions, sorted, without repeats",
  JSON.stringify((await addParts(A.inv, ["documents", "permissions"])).rows[0].p) === '["documents","permissions"]');
const FULL = await applicant();
await db.query(`update application_invitations set requested_parts = null where id = $1`, [FULL.inv]);
ok("a full link stays full (NULL) whatever is added",
  (await addParts(FULL.inv, ["documents"])).rows[0].p === null
  && (await one(`select requested_parts from application_invitations where id = $1`, [FULL.inv])).requested_parts === null);
ok("another org's link is not found (AS001)", (await code(() => addParts(A.inv, ["videos"], OTHER_ORG))) === "AS001");
await db.query(`update application_invitations set revoked_at = now() where id = $1`, [FULL.inv]);
ok("a revoked link takes no parts (AS005)", (await code(() => addParts(FULL.inv, ["videos"]))) === "AS005");

// ── complete_applicant_intake_by_office ─────────────────────────────────────────────────────────
const B = await applicant();
await cdlScan(B.drv, 1);
ok("one side of the CDL is not enough (AS003)", (await code(() => finish(B))) === "AS003");
await cdlScan(B.drv, 2);
ok("without the FCRA summary on paper it is refused (AS002)", (await code(() => finish(B, false))) === "AS002");
const done = (await finish(B)).rows[0].t;
ok("with both CDL scans and the summary on paper, Part 1 is finished — no medical card needed (D-AS5)", done !== null);
const inv = await one(`select intake_completed_at, intake_completed_by from application_invitations where id = $1`, [B.inv]);
ok("and it names the office user who did it", inv.intake_completed_by === ACTOR);
const intake = await one(`select fcra_summary_shown_at, fcra_summary_paper_at, fcra_summary_paper_by from application_intakes where invitation_id = $1`, [B.inv]);
ok("the summary is recorded as given on paper, never as shown on screen",
  intake.fcra_summary_paper_at !== null && intake.fcra_summary_paper_by === ACTOR && intake.fcra_summary_shown_at === null);
ok("finishing again returns the first time and changes nothing",
  new Date((await finish(B)).rows[0].t).getTime() === new Date(done).getTime());

// The applicant photographed the card on the link; the office finishes the rest at the desk.
const P = await applicant();
for (const slot of ["cdl_front", "cdl_back"]) {
  await db.query(
    `insert into application_captures (org_id, invitation_id, driver_id, slot, storage_path, content_type, sha256)
       values ($1, $2, $3, $4, $5, 'image/jpeg', $6)`,
    [ORG, P.inv, P.drv, slot, `c/${P.inv}/${slot}.jpg`, "a".repeat(64)],
  );
}
ok("the applicant's own CDL photographs count as on file", (await finish(P)).rows[0].t !== null);

const C = await applicant({ identity: false });
await cdlScan(C.drv, 1);
await cdlScan(C.drv, 2);
ok("identity not on the driver is refused (AS004)", (await code(() => finish(C))) === "AS004");

const D = await applicant();
await cdlScan(D.drv, 1);
await cdlScan(D.drv, 2);
await db.query(`update application_invitations set submitted_at = now() where id = $1`, [D.inv]);
ok("a submitted application is refused (AI003)", (await code(() => finish(D))) === "AI003");

const E = await applicant();
await cdlScan(E.drv, 1);
await cdlScan(E.drv, 2);
await db.query(`update application_invitations set expires_at = now() - interval '1 day' where id = $1`, [E.inv]);
ok("a link past its end date does not stop the office's act", (await finish(E)).rows[0].t !== null);

ok("the function is closed to the browser",
  (await one(`select has_function_privilege('authenticated', 'public.complete_applicant_intake_by_office(uuid,uuid,uuid,uuid,boolean,jsonb)', 'execute') as x`)).x === false
  && (await one(`select has_function_privilege('authenticated', 'public.add_invitation_parts(uuid,uuid,text[])', 'execute') as x`)).x === false);

// ── paper application ───────────────────────────────────────────────────────────────────────────
const F = await applicant();
ok("a paper application scan without its time is refused",
  (await code(() => db.query(
    `update application_invitations set paper_application_document_id = (select id from documents limit 1) where id = $1`, [F.inv],
  ))) === "23514");

// ── an attestation recorded by the office is still append-only ──────────────────────────────────
const VID = (
  await one(`insert into orientation_videos (org_id, title, url, minutes, required, position)
               values ($1, 'Safety', 'https://example.com/v', 5, true, 1) returning id`, [ORG])
).id;
const ATT = (
  await one(`insert into orientation_video_attestations (org_id, driver_id, invitation_id, video_ids, signer_name, recorded_by)
               values ($1, $2, $3, array[$4]::uuid[], 'Office Person', $5) returning id, recorded_by`,
    [ORG, F.drv, F.inv, VID, ACTOR])
);
ok("the office can record videos watched, and who recorded it", ATT.recorded_by === ACTOR);
ok("and who recorded it can never be edited (OV021)",
  (await code(() => db.query(`update orientation_video_attestations set recorded_by = null where id = $1`, [ATT.id]))) === "OV021");

// ── 0679: when a link was first SENT (AS-6, Q-AS2 (a)) ────────────────────────────────────────────
// The backfill runs once in production; here the rows are made after every migration, so the file is
// applied a second time to run it against them — which also proves it idempotent.
const sentRow = async (parts, createdAgo) =>
  (await one(
    `insert into application_invitations (org_id, driver_id, token_hash, expires_at, requested_parts, created_at)
       values ($1, (select id from drivers where org_id = $1 limit 1), $2, now() + interval '14 days', $3, now() - $4::interval)
     returning id`,
    [ORG, `hash-sent-${++n}`, parts, createdAgo],
  )).id;
const ADDED_ONLY = await sentRow("{}", "3 days");
const FULL_LINK = await sentRow(null, "3 days");
const ADDED_THEN_SENT = await sentRow("{part1}", "3 days");
await db.query(
  `insert into audit_logs (org_id, action, entity, entity_id, meta, created_at) values
     ($1, 'compliance.application_parts_sent', 'application_invitations', $2, '{"firstSend":true}', now() - interval '1 day'),
     ($1, 'compliance.application_parts_sent', 'application_invitations', $2, '{"firstSend":false}', now() - interval '2 hours')`,
  [ORG, ADDED_THEN_SENT],
);
await db.exec(read("migrations/0679_application_parts_sent_at.sql"));
const sentAt = async (id) =>
  one(`select parts_sent_at, created_at from application_invitations where id = $1`, [id]);
ok("0679: an applicant only added has no send time", (await sentAt(ADDED_ONLY)).parts_sent_at === null);
const full = await sentAt(FULL_LINK);
ok("0679: a full link was sent when it was made", full.parts_sent_at?.getTime() === full.created_at.getTime());
const later = await sentAt(ADDED_THEN_SENT);
ok("0679: added then sent reads the FIRST send's time, not the day added nor a later send",
  Math.abs(later.parts_sent_at.getTime() - (Date.now() - 86_400_000)) < 60_000);
ok("0679: nothing sent cannot carry a send time (CHECK)",
  (await code(() => db.query(`update application_invitations set parts_sent_at = now() where id = $1`, [ADDED_ONLY]))) === "23514");

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
