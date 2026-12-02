-- 0686 — a scanned piece names its SUBJECT, not only a driver (UNIT-PAPER-INTAKE-PLAN UPI1, D-UPI1;
-- owner ruled Q-UPI1–Q-UPI7 as recommended, 2026-12-01).
--
-- ── WHY ─────────────────────────────────────────────────────────────────────────────────────────
-- 0572 built paper intake for driver folders: a piece of a stack is "this driver's" (`driver_id`) or
-- nobody's. The office is now to scan truck, trailer and Company papers through the same intake (D-UPI1):
-- a cover sheet may name a truck, a trailer or the Company (fleet insurance, IFTA — D-UF6), and one stack
-- may mix them. So a piece carries `subject_type` + `subject_id`, and the review queue (0505) admits the
-- Company as a subject.
--
-- ── WHAT THIS MIGRATION DOES ─────────────────────────────────────────────────────────────────────
--   paper_intake_parts  + subject_type ('driver' | 'tractor' | 'trailer' | 'organization'), subject_id.
--                       No FK, for D-PI1's reason (a key into `drivers` must join `merge_driver`'s list),
--                       and because one column cannot reference three tables. The service checks the id
--                       is the uploader's own organization's.
--                       Backfilled from `driver_id` (0 rows in production on 2026-12-01; the statement is
--                       for staging and for correctness).
--   file_intake_items   its two subject-type CHECKs admit 'organization'.
--
-- ── DEPLOY WINDOW ───────────────────────────────────────────────────────────────────────────────
-- New columns, read and written by the NEXT merge (UPI2), never by this one (`lint:migration-ordering`).
-- Old code keeps inserting pieces with `driver_id` alone, so the constraints accept a row that names its
-- owner through `driver_id` only. `driver_id` is dropped a release after its last reader is gone
-- (MIGRATION-DISCIPLINE); the basis rule then tightens to `subject_id` alone.
--
-- Pinned by supabase/tests/paper-intake-subjects.test.mjs.

alter table public.paper_intake_parts
  add column if not exists subject_type text
    check (subject_type in ('driver', 'tractor', 'trailer', 'organization')),
  add column if not exists subject_id uuid;

update public.paper_intake_parts
   set subject_type = 'driver', subject_id = driver_id
 where driver_id is not null and subject_id is null;

alter table public.paper_intake_parts drop constraint if exists paper_intake_parts_basis;
alter table public.paper_intake_parts
  -- Half a subject is nobody's and somebody's at once.
  add constraint paper_intake_parts_subject_pair check ((subject_type is null) = (subject_id is null)),
  -- When both name a driver they name the same one; `driver_id` never sits beside a unit.
  add constraint paper_intake_parts_driver_agrees check (
    driver_id is null or subject_id is null or (subject_type = 'driver' and subject_id = driver_id)
  ),
  -- A piece under a cover sheet has an owner; a piece with none has no owner until review (0572's rule).
  add constraint paper_intake_parts_basis check ((basis = 'cover_sheet') = (coalesce(subject_id, driver_id) is not null));

create index if not exists paper_intake_parts_org_subject_idx
  on public.paper_intake_parts (org_id, subject_type, subject_id);

alter table public.file_intake_items drop constraint if exists file_intake_items_scope_subject_type_check;
alter table public.file_intake_items drop constraint if exists file_intake_items_proposed_subject_type_check;
alter table public.file_intake_items
  add constraint file_intake_items_scope_subject_type_check
    check (scope_subject_type in ('driver', 'tractor', 'trailer', 'organization')),
  add constraint file_intake_items_proposed_subject_type_check
    check (proposed_subject_type in ('driver', 'tractor', 'trailer', 'organization'));

comment on column public.paper_intake_parts.subject_type is
  'UPI1 (0686): whose pages these are — the cover sheet''s subject. driver_id is its driver-only predecessor, dropped a release after its last reader.';
