// Silvicom 360 — the newest paper by date is current, whatever order papers were entered in
// (migration 0685, UNIT-RECORDS-PLAN UR0, D-UR3).
//
// What must hold: an older paper filed late goes straight into history and leaves the current row alone;
// a newer one supersedes as before; equal dates fall back to expiry, then to entry order; an
// `effective_from` left to its entry-day default is not a paper date; a failed annual (expires the day it
// was done) still replaces the pass before it; drivers and units alike; a retry with the same id is refused.
//
// Run: node supabase/tests/certification-order.test.mjs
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
const newSubject = async () => (await one(`select gen_random_uuid() as id`)).id;
const newId = async () => (await one(`select gen_random_uuid() as id`)).id;

/** File one certification; returns { id, superseded_id }. */
const file = async (subjectType, subjectId, kind, { issued = null, effective = null, expires = null, id = null } = {}) => {
  const certId = id ?? (await newId());
  return one(
    `select * from insert_certification(p_id => $1, p_org_id => $2, p_subject_type => $3, p_subject_id => $4, p_kind => $5,
       p_issued_at => $6::date, p_effective_from => $7::date, p_expires_at => $8::date)`,
    [certId, ORG, subjectType, subjectId, kind, issued, effective, expires],
  );
};
const current = async (subjectType, subjectId, kind) =>
  (await db.query(`select id from certifications where org_id=$1 and subject_type=$2 and subject_id=$3 and kind=$4 and superseded_by is null`, [ORG, subjectType, subjectId, kind])).rows;
const row = (id) => one(`select id, superseded_by, superseded_at from certifications where id=$1`, [id]);

// ── 1. newer after older: 0127's behaviour ─────────────────────────────────────────────────────────
{
  const truck = await newSubject();
  const a = await file("tractor", truck, "annual_inspection", { issued: "2025-03-01", expires: "2026-03-31" });
  const b = await file("tractor", truck, "annual_inspection", { issued: "2026-03-02", expires: "2027-03-31" });
  const cur = await current("tractor", truck, "annual_inspection");
  ok("newer after older: the newer row is current", cur.length === 1 && cur[0].id === b.id);
  ok("newer after older: it reports the row it superseded", b.superseded_id === a.id);
  ok("newer after older: the older row points at its successor", (await row(a.id)).superseded_by === b.id);
}

// ── 2. older after newer: straight into history ───────────────────────────────────────────────────
{
  const truck = await newSubject();
  const b = await file("tractor", truck, "annual_inspection", { issued: "2026-03-02", effective: "2026-03-02", expires: "2027-03-31" });
  const a = await file("tractor", truck, "annual_inspection", { issued: "2025-03-01", expires: "2026-03-31" });
  const cur = await current("tractor", truck, "annual_inspection");
  ok("older after newer: the newer row stays current", cur.length === 1 && cur[0].id === b.id);
  ok("older after newer: the late row is born superseded by the current one", (await row(a.id)).superseded_by === b.id && (await row(a.id)).superseded_at !== null);
  ok("older after newer: nothing was superseded, so superseded_id is null", a.superseded_id === null);
  ok("older after newer: the current row is untouched", (await row(b.id)).superseded_by === null);
}

// ── 3. equal paper dates → expiry decides; equal expiry → the later entry wins ─────────────────────
{
  const trailer = await newSubject();
  const a = await file("trailer", trailer, "registration", { issued: "2026-01-10", expires: "2027-01-31" });
  const b = await file("trailer", trailer, "registration", { issued: "2026-01-10", expires: "2026-06-30" });
  ok("equal dates, earlier expiry: goes to history", (await current("trailer", trailer, "registration"))[0]?.id === a.id && (await row(b.id)).superseded_by === a.id);
  const c = await file("trailer", trailer, "registration", { issued: "2026-01-10", expires: "2027-01-31" });
  ok("equal dates and expiry: the later entry wins, as before", (await current("trailer", trailer, "registration"))[0]?.id === c.id && c.superseded_id === a.id);
}

// ── 4. an effective_from left to its default is not a paper date ──────────────────────────────────
{
  // A synced CDL: expiry only, effective_from defaults to today.
  const driver = await newSubject();
  const synced = await file("driver", driver, "cdl", { expires: "2030-05-01" });
  // The office scans the SAME card, issued months ago: no paper date on the synced row, same expiry → later entry wins.
  const scan = await file("driver", driver, "cdl", { issued: "2026-05-01", expires: "2030-05-01" });
  ok("synced card then a scan of the same card: the scan is current", (await current("driver", driver, "cdl"))[0]?.id === scan.id && scan.superseded_id === synced.id);
  // A scan of the expired card before it goes to history, by its paper date.
  const old = await file("driver", driver, "cdl", { issued: "2022-05-01", expires: "2026-05-01" });
  ok("an older scanned card filed late: history, and the current card stays", (await current("driver", driver, "cdl"))[0]?.id === scan.id && (await row(old.id)).superseded_by === scan.id);
}
{
  // Neither has a paper date: the earlier expiry is older, whatever the entry order.
  const driver = await newSubject();
  const newer = await file("driver", driver, "medical_card", { expires: "2027-08-01" });
  const older = await file("driver", driver, "medical_card", { expires: "2025-08-01" });
  ok("no paper dates: the earlier expiry entered last goes to history", (await current("driver", driver, "medical_card"))[0]?.id === newer.id && older.superseded_id === null);
}

// ── 5. a failed annual (expires the day it was done) replaces the pass before it ───────────────────
{
  const truck = await newSubject();
  const pass_ = await file("tractor", truck, "annual_inspection", { issued: "2025-11-01", effective: "2025-11-01", expires: "2026-11-30" });
  const failed = await file("tractor", truck, "annual_inspection", { issued: "2026-06-01", effective: "2026-06-01", expires: "2026-06-01" });
  ok("a later failed inspection is current though it expires earlier", (await current("tractor", truck, "annual_inspection"))[0]?.id === failed.id && failed.superseded_id === pass_.id);
}

// ── 6. no dates at all: 0127's behaviour ───────────────────────────────────────────────────────────
{
  const org = await newSubject();
  const a = await file("organization", org, "operating_authority");
  const b = await file("organization", org, "operating_authority");
  ok("no dates: the later entry wins", (await current("organization", org, "operating_authority"))[0]?.id === b.id && b.superseded_id === a.id);
}

// ── 7. a retry with the same id is refused, and changes nothing ───────────────────────────────────
{
  const truck = await newSubject();
  const a = await file("tractor", truck, "irp", { issued: "2026-01-01", expires: "2026-12-31" });
  const late = await newId();
  await file("tractor", truck, "irp", { issued: "2025-01-01", expires: "2025-12-31", id: late });
  const code = await sqlstate(
    `select * from insert_certification(p_id => $1, p_org_id => $2, p_subject_type => 'tractor', p_subject_id => $3, p_kind => 'irp', p_issued_at => '2025-01-01', p_expires_at => '2025-12-31')`,
    [late, ORG, truck],
  );
  ok("a retry of a late row fails on its key", code === "23505", `got ${code}`);
  ok("after the refused retry the current row is still current", (await current("tractor", truck, "irp"))[0]?.id === a.id);
  const again = await newId();
  await file("tractor", truck, "irp", { issued: "2026-01-01", expires: "2026-12-31", id: again });
  const code2 = await sqlstate(
    `select * from insert_certification(p_id => $1, p_org_id => $2, p_subject_type => 'tractor', p_subject_id => $3, p_kind => 'irp', p_issued_at => '2026-01-01', p_expires_at => '2026-12-31')`,
    [again, ORG, truck],
  );
  ok("a retry of a superseding row fails on its key", code2 === "23505", `got ${code2}`);
  ok("after it, exactly one row is current", (await current("tractor", truck, "irp")).length === 1);
}

// ── 8. other subjects and qualifiers are separate chains ──────────────────────────────────────────
{
  const truck = await newSubject();
  await file("tractor", truck, "permit", { issued: "2026-01-01" });
  const tx = await one(
    `select * from insert_certification(p_id => gen_random_uuid(), p_org_id => $1, p_subject_type => 'tractor', p_subject_id => $2, p_kind => 'permit', p_qualifier => 'TX', p_issued_at => '2020-01-01')`,
    [ORG, truck],
  );
  ok("a permit with another qualifier is its own chain", tx.superseded_id === null && (await current("tractor", truck, "permit")).length === 2);
}

// ── 9. hazmat training: each §172.704(a) type is its own chain (0710) ───────────────────────────────
const train = (subjectType, subjectId, type, issued) => one(
  `select * from insert_certification(p_id => gen_random_uuid(), p_org_id => $1, p_subject_type => $2, p_subject_id => $3,
     p_kind => 'hazmat_training', p_training_type => $4, p_issued_at => $5::date,
     p_training_provider_name => 'Silvicom safety', p_training_certified => true)`,
  [ORG, subjectType, subjectId, type, issued],
);
{
  const driver = await newSubject();
  for (const t of ["general_awareness", "function_specific", "safety", "security_awareness"]) await train("driver", driver, t, "2026-01-10");
  ok("a driver holds all four training types current at once", (await current("driver", driver, "hazmat_training")).length === 4);
  const renewed = await train("driver", driver, "safety", "2026-06-01");
  ok("renewing one type supersedes only that type", renewed.superseded_id !== null && (await current("driver", driver, "hazmat_training")).length === 4);
}

// ── 10. an office person holds hazmat training, and nothing else (0710, Q-LW6) ─────────────────────
{
  const user = (await one(`insert into auth.users (id) values (gen_random_uuid()) returning id`)).id;
  await train("user", user, "function_specific", "2026-02-01");
  ok("an office person's training is filed", (await current("user", user, "hazmat_training")).length === 1);
  const code = await sqlstate(
    `select * from insert_certification(p_id => gen_random_uuid(), p_org_id => $1, p_subject_type => 'user', p_subject_id => $2, p_kind => 'cdl', p_expires_at => '2030-01-01')`,
    [ORG, user],
  );
  ok("a login refuses any other paper", code === "23514", `got ${code}`);
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
