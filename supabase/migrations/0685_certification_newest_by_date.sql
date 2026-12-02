-- 0685 — `insert_certification` makes the NEWEST-DATED record current, not the one entered last
-- (UNIT-RECORDS-PLAN UR0, D-UR3; owner ruled the plan "as recommended" 2026-12-01).
--
-- ── THE GAP ──────────────────────────────────────────────────────────────────────────────────────
-- 0127's function supersedes whatever row is current and makes the new row current, unconditionally.
-- That was right while every filing was "the paper that just arrived". It stops being right the moment
-- an OLDER paper is filed after a newer one — which is exactly what UR1/UR2 are about to do: 1,359
-- McLeod-imported unit papers, measured 2026-12-01, of which 96 sit on units that already carry a
-- NEWER annual inspection done in 360. Under 0127, accepting a 2025 annual on such a truck would make
-- the 2025 paper current and the truck would read OVERDUE — a compliance fact made wrong by the order
-- somebody clicked in.
--
-- ── THE RULE ─────────────────────────────────────────────────────────────────────────────────────
-- Each row's DATE is the paper's own date: `issued_at`, else `effective_from` (which defaults to the
-- filing day). If the current row's date is LATER than the new row's, the new row is inserted already
-- superseded — straight into history, pointing at the current row — and the current row is untouched.
-- Otherwise 0127's behaviour exactly: the new row becomes current and the old one is superseded. A TIE
-- goes to the new row, as before, so a correction filed for the same paper still replaces it.
--
-- `issued_at` first rather than `effective_from`, measured against the callers on 2026-12-01:
--   · the 360 finalize sets both to the inspection day — same answer either way;
--   · driver paper intake (`paperIntakeFiling.ts`) sets `issued_at` to the paper's date and leaves
--     `effective_from` to default to TODAY — ordering by `effective_from` would call every late-filed
--     old paper the newest, the bug this migration exists to remove;
--   · the McLeod / Med-Stop credential sweeps set NEITHER (expiry only), so their key is today and they
--     keep superseding exactly as they always have.
-- `expires_at` was rejected as the key: a FAILED annual is filed with `expires_at` = the inspection day
-- (finalize.ts), so ordering by expiry would bury a later failure under the earlier pass it overturned.
--
-- ── AND A RETRY IS A NO-OP (the comment that was not true) ─────────────────────────────────────
-- `lib/derivedUuid.ts` says `insertCertification` "returns the existing row for an id it has seen".
-- Under 0127 it did not: a retried id first parked the CURRENT row (itself) and then failed on the
-- primary key, so the caller got an error and had to pattern-match "duplicate key"
-- (`paperIntakeFiling.ts` does). Now a row already holding `p_id` for the same org, subject and kind is
-- returned as-is with nothing superseded. A `p_id` that exists for anything else still fails loudly on
-- the primary key — that is a caller bug, not a retry.
--
-- Same signature and return type, so no code ships with this and the deploy-window ordering does not
-- arise (MIGRATION-DISCIPLINE §the-deploy-window). Grants are untouched: `create or replace` keeps the
-- function's ACL, and nothing outside the API's service role calls it.
--
-- Pinned by supabase/tests/certification-newest-by-date.test.mjs.

create or replace function public.insert_certification(
  p_id                        uuid,
  p_org_id                    uuid,
  p_subject_type              text,
  p_subject_id                uuid,
  p_kind                      text,
  p_qualifier                 text default null,
  p_training_type             text default null,
  p_identifier                text default null,
  p_issuing_authority         text default null,
  p_issued_at                 date default null,
  p_effective_from            date default null,
  p_expires_at                date default null,
  p_training_provider_name    text default null,
  p_training_provider_address text default null,
  p_training_materials        text default null,
  p_training_certified        boolean default null,
  p_document_id               uuid default null,
  p_notes                     text default null,
  p_created_by                uuid default null
) returns table (id uuid, superseded_id uuid)
language plpgsql
as $$
declare
  v_prior      uuid;
  v_prior_date date;
  v_effective  date := coalesce(p_effective_from, current_date);
  v_new_date   date := coalesce(p_issued_at, coalesce(p_effective_from, current_date));
begin
  -- A retry of a filing already made: hand back the row, change nothing.
  if exists (
    select 1 from public.certifications c
     where c.id = p_id and c.org_id = p_org_id and c.subject_type = p_subject_type
       and c.subject_id = p_subject_id and c.kind = p_kind
  ) then
    return query select p_id, null::uuid;
    return;
  end if;

  select c.id, coalesce(c.issued_at, c.effective_from) into v_prior, v_prior_date
    from public.certifications c
   where c.org_id = p_org_id
     and c.subject_type = p_subject_type
     and c.subject_id = p_subject_id
     and c.kind = p_kind
     and coalesce(c.qualifier, '') = coalesce(p_qualifier, '')
     and c.superseded_by is null
   for update;

  -- An older paper than the one on file: straight into history, the current row untouched.
  if v_prior is not null and v_prior_date > v_new_date then
    insert into public.certifications
      (id, org_id, subject_type, subject_id, kind, qualifier, training_type, identifier,
       issuing_authority, issued_at, effective_from, expires_at,
       training_provider_name, training_provider_address, training_materials, training_certified,
       document_id, notes, created_by, superseded_by, superseded_at)
    values
      (p_id, p_org_id, p_subject_type, p_subject_id, p_kind, p_qualifier, p_training_type, p_identifier,
       p_issuing_authority, p_issued_at, v_effective, p_expires_at,
       p_training_provider_name, p_training_provider_address, p_training_materials, p_training_certified,
       p_document_id, p_notes, p_created_by, v_prior, now());
    return query select p_id, null::uuid;
    return;
  end if;

  -- 0127's path, unchanged: park the prior row on itself (out of the partial-unique predicate), insert
  -- the new current row, repoint the prior row at it.
  if v_prior is not null then
    update public.certifications c
       set superseded_by = v_prior, superseded_at = now()
     where c.id = v_prior;
  end if;

  insert into public.certifications
    (id, org_id, subject_type, subject_id, kind, qualifier, training_type, identifier,
     issuing_authority, issued_at, effective_from, expires_at,
     training_provider_name, training_provider_address, training_materials, training_certified,
     document_id, notes, created_by)
  values
    (p_id, p_org_id, p_subject_type, p_subject_id, p_kind, p_qualifier, p_training_type, p_identifier,
     p_issuing_authority, p_issued_at, v_effective, p_expires_at,
     p_training_provider_name, p_training_provider_address, p_training_materials, p_training_certified,
     p_document_id, p_notes, p_created_by);

  if v_prior is not null then
    update public.certifications c
       set superseded_by = p_id
     where c.id = v_prior;
  end if;

  return query select p_id, v_prior;
end;
$$;
