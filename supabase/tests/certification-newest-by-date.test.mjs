// Silvicom 360 — `insert_certification` keeps the NEWEST-DATED record current (migration 0685,
// UNIT-RECORDS-PLAN UR0, D-UR3).
//
// What can be wrong, and what each block pins:
//
//   · ORDER OF ENTRY MUST NOT DECIDE. An older paper filed after a newer one goes straight into history,
//     pointing at the current row, and the current row is untouched — the 96 units whose imported McLeod
//     annual is older than their 360 inspection (measured 2026-12-01).
//   · THE ORDINARY CASE IS UNCHANGED. A newer paper supersedes the current one exactly as 0127 did.
//   · THE KEY IS THE PAPER'S DATE. `issued_at` first: a paper filed today about last year carries
//     `effective_from` = today, and ordering by that would call it the newest.
//   · THE SWEEPS KEEP SUPERSEDING. A row with neither date (the McLeod / Med-Stop sweeps) is keyed on
//     today and still replaces an older current row.
//   · A TIE GOES TO THE NEW ROW, so a correction of the same paper still replaces it.
//   · A RETRY IS A NO-OP: the same id twice returns the row and supersedes nothing.
//   · ONE CURRENT ROW, ALWAYS — the partial unique index never trips on any path.
//
// Run: node supabase/tests/certification-newest-by-date.test.mjs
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
for (const f of MIGRATIONS) {
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
}

const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Carrier A') returning id`)).id;
const uuid = async () => (await one(`select gen_random_uuid() as id`)).id;

/** File one certification; `dates` = { issued, effective, expires } as ISO days or null. */
const file = async (subjectType, subjectId, kind, dates, id = null) => {
  const certId = id ?? (await uuid());
  const r = await one(
    `select * from insert_certification(
       p_id => $1, p_org_id => $2, p_subject_type => $3, p_subject_id => $4, p_kind => $5,
       p_issued_at => $6, p_effective_from => $7, p_expires_at => $8)`,
    [certId, ORG, subjectType, subjectId, kind, dates.issued ?? null, dates.effective ?? null, dates.expires ?? null],
  );
  return { id: certId, superseded: r.superseded_id };
};
const row = (id) => one(`select id, superseded_by, superseded_at, effective_from::text as eff from certifications where id = $1`, [id]);
const current = (subjectId, kind) =>
  db.query(`select id from certifications where org_id = $1 and subject_id = $2 and kind = $3 and superseded_by is null`, [ORG, subjectId, kind]).then((r) => r.rows.map((x) => x.id));

// ── 1. The ordinary case: a newer paper supersedes the current one (0127's behaviour) ────────────
{
  const truck = await uuid();
  const a = await file("tractor", truck, "annual_inspection", { issued: "2025-03-01", effective: "2025-03-01", expires: "2026-03-31" });
  const b = await file("tractor", truck, "annual_inspection", { issued: "2026-03-01", effective: "2026-03-01", expires: "2027-03-31" });
  ok("newer after older: the newer row is current", JSON.stringify(await current(truck, "annual_inspection")) === JSON.stringify([b.id]));
  ok("newer after older: the older row points at the newer", (await row(a.id)).superseded_by === b.id);
  ok("newer after older: the RPC reports what it superseded", b.superseded === a.id, JSON.stringify(b));
}

// ── 2. The bug this migration removes: an older paper filed late ─────────────────────────────────
{
  const truck = await uuid();
  const inspected360 = await file("tractor", truck, "annual_inspection", { issued: "2026-10-01", effective: "2026-10-01", expires: "2027-10-31" });
  const imported = await file("tractor", truck, "annual_inspection", { issued: "2025-09-15", effective: "2025-09-15", expires: "2026-09-30" });
  ok("older after newer: the 360 inspection stays current", JSON.stringify(await current(truck, "annual_inspection")) === JSON.stringify([inspected360.id]));
  const r = await row(imported.id);
  ok("older after newer: the imported paper goes straight to history, pointing at the current row", r.superseded_by === inspected360.id && r.superseded_at !== null, JSON.stringify(r));
  ok("older after newer: the current row is untouched", (await row(inspected360.id)).superseded_by === null);
  ok("older after newer: the RPC reports nothing superseded", imported.superseded === null, JSON.stringify(imported));
}

// ── 3. The key is the paper's date, not the filing day ───────────────────────────────────────────
{
  const driver = await uuid();
  // Driver paper intake files `issued_at` only; `effective_from` defaults to TODAY on both rows.
  const newer = await file("driver", driver, "medical_card", { issued: "2026-06-01", expires: "2028-06-01" });
  const older = await file("driver", driver, "medical_card", { issued: "2024-05-01", expires: "2026-05-01" });
  ok("issued_at decides even when effective_from is today on both", JSON.stringify(await current(driver, "medical_card")) === JSON.stringify([newer.id]));
  ok("a late-filed older medical card is history", (await row(older.id)).superseded_by === newer.id);
  ok("the parked row still gets effective_from = today (0127's default)", (await row(older.id)).eff === (await one(`select current_date::text as d`)).d);
}

// ── 4. The sweeps keep superseding: no dates means today ─────────────────────────────────────────
{
  const driver = await uuid();
  const paper = await file("driver", driver, "cdl", { issued: "2025-01-10", expires: "2029-01-10" });
  const sweep = await file("driver", driver, "cdl", { expires: "2030-01-10" });
  ok("an undated sweep row replaces a dated older paper", JSON.stringify(await current(driver, "cdl")) === JSON.stringify([sweep.id]));
  ok("…and supersedes it", (await row(paper.id)).superseded_by === sweep.id && sweep.superseded === paper.id);
}

// ── 5. A tie goes to the new row ─────────────────────────────────────────────────────────────────
{
  const trailer = await uuid();
  const first = await file("trailer", trailer, "registration", { issued: "2026-01-05", effective: "2026-01-05", expires: "2026-12-31" });
  const correction = await file("trailer", trailer, "registration", { issued: "2026-01-05", effective: "2026-01-05", expires: "2027-01-31" });
  ok("same date: the correction becomes current", JSON.stringify(await current(trailer, "registration")) === JSON.stringify([correction.id]));
  ok("same date: the first filing is superseded by it", (await row(first.id)).superseded_by === correction.id);
}

// ── 6. A retry is a no-op ────────────────────────────────────────────────────────────────────────
{
  const truck = await uuid();
  const a = await file("tractor", truck, "irp", { issued: "2026-02-01", effective: "2026-02-01", expires: "2027-01-31" });
  let threw = null;
  let again = null;
  try { again = await file("tractor", truck, "irp", { issued: "2026-02-01", effective: "2026-02-01", expires: "2027-01-31" }, a.id); }
  catch (e) { threw = e.message; }
  ok("the same id twice does not error", threw === null, threw ?? "");
  ok("…returns the same id and supersedes nothing", again?.id === a.id && again?.superseded === null, JSON.stringify(again));
  ok("…and the row is still current", JSON.stringify(await current(truck, "irp")) === JSON.stringify([a.id]));
  const n = await one(`select count(*)::int as n from certifications where subject_id = $1`, [truck]);
  ok("…with one row on file", n.n === 1, JSON.stringify(n));

  // An id reused for a DIFFERENT subject is a caller bug, not a retry: it still fails on the key.
  let other = null;
  try { await file("tractor", await uuid(), "irp", { issued: "2026-02-01" }, a.id); }
  catch (e) { other = e.message; }
  ok("an id reused for another subject still fails loudly", /duplicate key|unique/i.test(other ?? ""), other ?? "no error");
}

// ── 7. History of three, entered out of order: one current row, newest first ─────────────────────
{
  const truck = await uuid();
  const mid = await file("tractor", truck, "irp", { issued: "2025-02-01", effective: "2025-02-01" });
  const newest = await file("tractor", truck, "irp", { issued: "2026-02-01", effective: "2026-02-01" });
  const oldest = await file("tractor", truck, "irp", { issued: "2024-02-01", effective: "2024-02-01" });
  ok("three filed out of order: exactly one current, the newest", JSON.stringify(await current(truck, "irp")) === JSON.stringify([newest.id]));
  const hist = (await db.query(
    `select id from certifications where subject_id = $1 and kind = 'irp' order by coalesce(issued_at, effective_from) desc`, [truck])).rows.map((r) => r.id);
  ok("history reads newest → oldest by the paper's date", JSON.stringify(hist) === JSON.stringify([newest.id, mid.id, oldest.id]));
  ok("the older two are both history", (await row(mid.id)).superseded_by === newest.id && (await row(oldest.id)).superseded_by === newest.id);
}

// ── 8. 0686: a review row about a paper already on file — one per paper, filed ⇔ a filed document ─
{
  const truck = await uuid();
  const paper = await uuid();
  await db.query(
    `insert into documents (id, org_id, subject_type, subject_id, kind, storage_path, content_type, sha256)
     values ($1, $2, 'tractor', $3, 'annual_inspection', 'x/annual.pdf', 'application/pdf', repeat('a', 64))`,
    [paper, ORG, truck]);
  const batch = await uuid();
  const source = await uuid();
  const insertRow = () => db.query(
    `insert into file_intake_items (org_id, batch_id, source_id, scope_subject_type, scope_subject_id,
       proposed_subject_type, proposed_subject_id, proposed_kind, match_basis, on_file_document_id)
     values ($1, $2, $3, 'tractor', $4, 'tractor', $4, 'annual_inspection', 'scope', $5) returning id`,
    [ORG, batch, source, truck, paper]);
  const first = (await insertRow()).rows[0].id;
  ok("a pending row may name the paper on file", typeof first === "string");
  let dup = null;
  try { await insertRow(); } catch (e) { dup = e.message; }
  ok("a second row for the same paper is refused (the backfill re-runs safely)", /duplicate key|unique/i.test(dup ?? ""), dup ?? "no error");
  // An uploaded paper's rows (the driver flow) carry no paper on file, and any number of them coexist.
  for (const page of [1, 2]) {
    await db.query(
      `insert into file_intake_items (org_id, batch_id, source_id, page_from, page_to) values ($1, $2, $3, $4, $4)`,
      [ORG, batch, await uuid(), page]);
  }
  const legacy = await one(`select count(*)::int as n from file_intake_items where on_file_document_id is null`);
  ok("rows with no paper on file are not constrained by it", legacy.n === 2, JSON.stringify(legacy));

  let pendingWithFiled = null;
  try {
    await db.query(`update file_intake_items set filed_document_id = $2 where id = $1`, [first, paper]);
  } catch (e) { pendingWithFiled = e.message; }
  ok("0505's rule still holds: a PENDING row cannot carry filed_document_id", /check|constraint/i.test(pendingWithFiled ?? ""), pendingWithFiled ?? "no error");

  const user = (await one(`insert into auth.users (email) values ('shop@example.com') returning id`)).id;
  await db.query(
    `update file_intake_items set status = 'filed', decided_by = $2, decided_at = now(), changed = false,
       filed_document_id = on_file_document_id where id = $1`, [first, user]);
  const filed = await one(`select status, filed_document_id = on_file_document_id as same from file_intake_items where id = $1`, [first]);
  ok("accepting files the row with filed_document_id = the paper on file", filed.status === "filed" && filed.same === true, JSON.stringify(filed));

  let deleted = null;
  try { await db.query(`delete from documents where id = $1`, [paper]); } catch (e) { deleted = e.message; }
  ok("the paper cannot be deleted from under its review row", /foreign key|violates|restrict/i.test(deleted ?? ""), deleted ?? "no error");
}

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
