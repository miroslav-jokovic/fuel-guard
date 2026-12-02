// Silvicom 360 — a scanned piece names its subject: a driver, a truck, a trailer or the Company
// (migration 0686, UNIT-PAPER-INTAKE-PLAN UPI1).
//
// What must hold: a piece under a cover sheet has an owner and one with none has none, through either
// `subject_*` or the old `driver_id` (old code writes only that during the deploy window); half a subject
// is refused; `driver_id` beside a unit, or naming another driver, is refused; and the review queue takes
// the Company as a subject.
//
// Run: node supabase/tests/paper-intake-subjects.test.mjs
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
const STACK = (await one(
  `insert into paper_intake_stacks (id, org_id, batch_id, file_name, sha256, byte_size) values (gen_random_uuid(), $1, gen_random_uuid(), 'stack.pdf', repeat('a', 64), 1000) returning id`,
  [ORG],
)).id;
const uuid = async () => (await one(`select gen_random_uuid() as id`)).id;
const DRIVER = await uuid();
const TRUCK = await uuid();
let index = 0;
const part = (cols, vals, params) =>
  sqlstate(
    `insert into paper_intake_parts (org_id, stack_id, part_index, basis, stack_pages, object_path, sha256${cols}) values ($1, $2, ${index++}, ${vals.basis}, '{1}', 'p.pdf', repeat('b', 64)${vals.rest})`,
    [ORG, STACK, ...params],
  );

// ── pieces ───────────────────────────────────────────────────────────────────────────────────────
ok("a truck's piece under its cover sheet", (await part(", subject_type, subject_id", { basis: "'cover_sheet'", rest: ", 'tractor', $3" }, [TRUCK])) === null);
ok("a trailer's piece", (await part(", subject_type, subject_id", { basis: "'cover_sheet'", rest: ", 'trailer', $3" }, [await uuid()])) === null);
ok("the Company's piece", (await part(", subject_type, subject_id", { basis: "'cover_sheet'", rest: ", 'organization', $3" }, [ORG])) === null);
ok("a driver's piece, both columns, new code", (await part(", driver_id, subject_type, subject_id", { basis: "'cover_sheet'", rest: ", $3, 'driver', $3" }, [DRIVER])) === null);
ok("a driver's piece, driver_id only, old code in the deploy window", (await part(", driver_id", { basis: "'cover_sheet'", rest: ", $3" }, [DRIVER])) === null);
ok("a piece with no sheet and no owner", (await part("", { basis: "'none'", rest: "" }, [])) === null);
ok("refused: a cover-sheet piece with no owner", (await part("", { basis: "'cover_sheet'", rest: "" }, [])) === "23514");
ok("refused: an unsheeted piece with an owner", (await part(", subject_type, subject_id", { basis: "'none'", rest: ", 'tractor', $3" }, [TRUCK])) === "23514");
ok("refused: half a subject", (await part(", subject_type", { basis: "'none'", rest: ", 'tractor'" }, [])) === "23514");
ok("refused: an unknown subject type", (await part(", subject_type, subject_id", { basis: "'cover_sheet'", rest: ", 'load', $3" }, [TRUCK])) === "23514");
ok("refused: driver_id beside a truck", (await part(", driver_id, subject_type, subject_id", { basis: "'cover_sheet'", rest: ", $3, 'tractor', $4" }, [DRIVER, TRUCK])) === "23514");
ok("refused: driver_id and subject naming two drivers", (await part(", driver_id, subject_type, subject_id", { basis: "'cover_sheet'", rest: ", $3, 'driver', $4" }, [DRIVER, await uuid()])) === "23514");

// ── the backfill: a driver piece written before 0686 reads as a driver subject ────────────────────
{
  const migration = read("migrations/0686_paper_intake_subjects.sql");
  const backfill = migration.match(/update public\.paper_intake_parts[\s\S]*?;/)[0];
  const id = (await one(`select id from paper_intake_parts where driver_id is not null and subject_id is null limit 1`)).id;
  await db.exec(backfill);
  const r = await one(`select subject_type, subject_id, driver_id from paper_intake_parts where id = $1`, [id]);
  ok("the backfill names an old driver piece's subject", r.subject_type === "driver" && r.subject_id === r.driver_id);
}

// ── the review queue takes the Company ───────────────────────────────────────────────────────────
const item = (cols, vals, params) =>
  sqlstate(`insert into file_intake_items (org_id, batch_id, source_id${cols}) values ($1, gen_random_uuid(), gen_random_uuid()${vals})`, [ORG, ...params]);
ok("a review row scoped to the Company", (await item(", scope_subject_type, scope_subject_id", ", 'organization', $2", [ORG])) === null);
ok("a review row proposing the Company", (await item(", proposed_subject_type, proposed_subject_id", ", 'organization', $2", [ORG])) === null);
ok("a review row proposing a truck, as before", (await item(", proposed_subject_type, proposed_subject_id", ", 'tractor', $2", [TRUCK])) === null);
ok("refused: a review row for an unknown subject type", (await item(", proposed_subject_type, proposed_subject_id", ", 'load', $2", [TRUCK])) === "23514");

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
