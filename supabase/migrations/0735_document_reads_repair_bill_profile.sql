-- RW-B1a (REPAIR-WORKER-PLAN D-RW4, D-RW29 A2): the document reader's fifth profile, `repair_bill`.
--
-- The `repair_bills` worker reads a shop's bill — a PDF or a photo that arrives in the maintenance mailbox
-- (D-RW21, D-RW23) — through document-reading, as 0478, 0508 and 0555 did for their papers: reading is a
-- PROFILE and nothing else (a contract, a prompt, a criticality map), so the only schema it needs is this word
-- in the profile CHECK. The pre-build audit (D-RW29 A2, 2026-12-07) found the CHECK lists exactly the four
-- profiles below and nothing more, so the profile cannot be written until this lands.
--
-- DEPLOY ORDER. A CHECK widening: old code never writes the word. Its first writer is RW-B1 (the
-- `DOCUMENT_PROFILES` entry, its schema and prompt), a later merge that waits for this migration on staging,
-- so on staging and in a release this migration is in place before anything asks. Until RW-B1 merges,
-- `document-reader-tables.test.mjs` names `repair_bill` as the one value the CHECK holds ahead of
-- `DOCUMENT_PROFILE_IDS`; that allowance fails the matrix the moment the contract gains the word, so RW-B1
-- must remove it in the same change.

alter table public.document_reads drop constraint if exists document_reads_profile_check;
alter table public.document_reads
  add constraint document_reads_profile_check
  check (profile in ('shipping_document', 'roadside_inspection_report', 'compliance_paper', 'mvr_report',
                     'repair_bill'));
