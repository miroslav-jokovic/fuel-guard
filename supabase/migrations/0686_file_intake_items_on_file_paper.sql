-- 0686 — a review row can be about a paper ALREADY ON FILE (UNIT-RECORDS-PLAN UR1, D-UR2; owner ruled
-- the plan "as recommended" 2026-12-01).
--
-- ── THE GAP ──────────────────────────────────────────────────────────────────────────────────────
-- `file_intake_items` (0505) was built for papers ARRIVING: a scan is uploaded, the reader proposes what
-- each paper is and whose, a person files it, and filing creates the `documents` row
-- (`filed_document_id`). The 1,359 truck and trailer papers imported from McLeod on 2026-10-20 are the
-- other case: the paper is already filed, and only its RECORD is missing (Q-UF13 (b), measured again
-- 2026-12-01 — 0 records behind 976 registration/IRP papers, 382 imported annuals likewise). The review
-- is the same — the reader proposes kind and dates, a person accepts or corrects — but nothing is cut
-- or filed; accepting writes the certification that cites the paper.
--
-- ── THE SHAPE ────────────────────────────────────────────────────────────────────────────────────
-- `on_file_document_id` names that paper. Set at proposal, never changed. When the row is accepted,
-- `filed_document_id` is set to the SAME id (0505's `file_intake_items_filed` check keeps holding:
-- filed ⇔ a filed document) and the certification lands in `filed_certification_ids`.
-- Rejected: relaxing 0505's checks so a pending row could carry `filed_document_id` — that column means
-- "what filing wrote", and the driver flow and its tests read it that way.
--
-- One row per paper, at most: the backfill is re-runnable and a second run must find the first run's
-- rows rather than propose the paper again. A partial unique index, so every existing row (all null)
-- is untouched. `on delete restrict`: the paper is evidence (append-only, RETENTION_FORBIDDEN) and
-- cannot be deleted anyway; the FK says which row is about which paper without a join through bytes.
--
-- New nullable column with no reader yet: the code that writes and reads it ships in the next merge
-- (`lint:migration-ordering`, MIGRATION-DISCIPLINE §the-deploy-window).
--
-- Pinned by supabase/tests/certification-newest-by-date.test.mjs (its 0686 block).

alter table public.file_intake_items
  add column if not exists on_file_document_id uuid references public.documents(id) on delete restrict;

create unique index if not exists file_intake_items_on_file_once_idx
  on public.file_intake_items (org_id, on_file_document_id)
  where on_file_document_id is not null;

comment on column public.file_intake_items.on_file_document_id is
  'UNIT-RECORDS-PLAN UR1 (0686): the paper ALREADY on file this row proposes a record for (the McLeod-imported unit papers). Null for an uploaded paper, whose document is created at filing. Accepting sets filed_document_id to the same id.';
