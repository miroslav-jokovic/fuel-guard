-- 0705 — a hazmat record remembers the driver's BOL read it was proposed from (LOAD-WIZARD-PLAN W6b, D-LW7).
--
-- THE GAP THIS CLOSES. A driver's stop BOL now reaches the document reader (W1), the read is judged
-- fail-closed (W4 `stopReadVerdict`) and tied out against McLeod (W6b0 `bolTieOut`). What does not exist
-- is the step after: the engine proposing placards for that read and a person approving them (D-LW2.7).
-- W6b builds that step ON the HazmatGuard record — `hazmat_loads` already carries the lines, the engine's
-- runs, the reviewer queue, the attested clear and the driver's outcome push — rather than beside it in a
-- `placard_proposals` table, which would have been a second approval flow for the same shipment.
--
-- WHY A COLUMN AND NOT A FLAG IN `bol_fields`. HazmatGuard auto-clears a green run (`analysis_green`,
-- hazmatLifecycle.ts). A record proposed from a driver's scan must never clear without a person (D-LW2.7),
-- and that has to hold on EVERY run of the record, a re-run included — so the analysis must be able to
-- tell where the record came from by reading the record, not by being told so by whichever caller queued
-- it. A typed, foreign-keyed column is that fact; a key inside a jsonb bag of printed BOL fields is not.
--
-- WHY ONLY THE READ. The stop is derived from the read (stop → photos → sources → assembly → read, the join
-- stopDocumentRead.ts already walks), so a `stop_id` beside it would be a copy that can disagree.
--
-- ONE PROPOSAL PER READ. The partial unique index is what makes the post-read job idempotent: a replayed
-- job finds the record it made instead of making a second one. A reviewer's correction is a NEW record
-- (`supersedes_load_id`) that does not carry the read, so the index never blocks a correction.
--
-- SAME-TENANT IS ENFORCED, as in 0148: the foreign key is composite against document_reads(id, org_id).
-- A deleted read leaves the hazmat record (evidence, RETENTION_FORBIDDEN) and clears only this column.
--
-- New column, no reader in this merge (lint:migration-ordering): the post-read job ships in the next one.

alter table public.hazmat_loads add column if not exists source_read_id uuid;

do $$ begin
  alter table public.hazmat_loads
    add constraint hazmat_loads_source_read_fk
    foreign key (source_read_id, org_id) references public.document_reads(id, org_id)
    on delete set null (source_read_id);
exception when duplicate_object then null;
end $$;

create unique index if not exists uq_hazmat_loads_source_read
  on public.hazmat_loads (source_read_id)
  where source_read_id is not null;

comment on column public.hazmat_loads.source_read_id is
  'The driver stop BOL read this record was proposed from (W6b). Non-null means a person must approve: '
  'a green run never auto-clears it (D-LW2.7).';
