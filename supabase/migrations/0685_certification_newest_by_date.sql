-- 0685 — the newest paper by DATE is current, whatever order papers were entered in
-- (UNIT-RECORDS-PLAN UR0, D-UR3; UNIT-PAPER-INTAKE-PLAN Q-UPI7 (a), ruled 2026-12-01).
--
-- ── THE DEFECT ──────────────────────────────────────────────────────────────────────────────────
-- 0127's `insert_certification` made the row entered LAST current and superseded whatever was current,
-- whatever the papers' dates. Two collectors are about to file old papers late: the reader's proposals
-- for the 1,359 McLeod-imported unit papers (UR1) and the office's scanned stacks (UPI5). Measured
-- 2026-12-01: 96 units inspected in 360 also carry an older imported annual. Filed under 0127, a 2025
-- McLeod annual accepted after the 2026 360 inspection would become current and turn the truck overdue;
-- a scanned 2019 CDL would replace the current one.
--
-- ── THE RULE ────────────────────────────────────────────────────────────────────────────────────
-- The new row goes straight into history (inserted already superseded by the current row, which is left
-- alone) when it is OLDER than the current row. Otherwise 0127's behaviour, unchanged. "Older", in order:
--   1. Both rows have a paper date and they differ → the earlier paper date is older.
--      A paper date is `issued_at`, else an `effective_from` someone actually gave. `effective_from`
--      defaults to the day of entry (0127) and nearly every caller leaves it to that default, so an
--      `effective_from` equal to the row's own entry day is treated as NO paper date — otherwise "newest
--      by date" would quietly mean "entered last" again. The entry day is `created_at::date` in the
--      session's own time zone — the zone `current_date` filled the default in. Cast at UTC instead, a
--      row entered on a Chicago evening reads as entered tomorrow and its default looks like a real date
--      (caught by the matrix, run at 19:00 CT).
--   2. Else both have an expiry and they differ → the earlier expiry is older. This is how a synced
--      CDL or medical card (expiry only, `syncedCredentials.ts`) meets a scan of a card: the scan of the
--      SAME card ties and, by 3, becomes current with its paper; a scan of an expired one goes to history.
--   3. Else the later entry wins — 0127's behaviour.
-- Paper date before expiry, on purpose: a FAILED annual inspection expires on the day it was done
-- (`finalize.ts`), earlier than the pass it follows; by date of inspection it is the newer paper and must
-- be current, which is exactly what makes the unit due.
--
-- ── WHAT DOES NOT CHANGE ────────────────────────────────────────────────────────────────────────
-- The signature and the return shape (`id`, `superseded_id`): no caller changes, so no deploy-window
-- ordering. `superseded_id` is the row this insert superseded, so it is NULL when the new row went into
-- history — nothing was superseded. A retry with the same id still fails on the primary key, which every
-- caller already treats as "already filed". The chain stays a set of rows pointing at a successor;
-- history readers list superseded rows and do not walk the chain (checked 2026-12-01).
--
-- Pinned by supabase/tests/certification-order.test.mjs.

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
  v_prior        uuid;
  v_prior_date   date;
  v_prior_expiry date;
  v_new_date     date := coalesce(p_issued_at, nullif(p_effective_from, current_date));
  v_older        boolean := false;
begin
  select c.id,
         coalesce(c.issued_at, nullif(c.effective_from, c.created_at::date)),
         c.expires_at
    into v_prior, v_prior_date, v_prior_expiry
    from public.certifications c
   where c.org_id = p_org_id
     and c.subject_type = p_subject_type
     and c.subject_id = p_subject_id
     and c.kind = p_kind
     and coalesce(c.qualifier, '') = coalesce(p_qualifier, '')
     and c.superseded_by is null
   for update;

  if v_prior is not null then
    if v_new_date is not null and v_prior_date is not null and v_new_date <> v_prior_date then
      v_older := v_new_date < v_prior_date;
    elsif p_expires_at is not null and v_prior_expiry is not null and p_expires_at <> v_prior_expiry then
      v_older := p_expires_at < v_prior_expiry;
    end if;
  end if;

  if v_prior is not null and not v_older then
    update public.certifications c
       set superseded_by = v_prior, superseded_at = now()
     where c.id = v_prior;
  end if;

  insert into public.certifications
    (id, org_id, subject_type, subject_id, kind, qualifier, training_type, identifier,
     issuing_authority, issued_at, effective_from, expires_at,
     training_provider_name, training_provider_address, training_materials, training_certified,
     superseded_by, superseded_at,
     document_id, notes, created_by)
  values
    (p_id, p_org_id, p_subject_type, p_subject_id, p_kind, p_qualifier, p_training_type, p_identifier,
     p_issuing_authority, p_issued_at, coalesce(p_effective_from, current_date), p_expires_at,
     p_training_provider_name, p_training_provider_address, p_training_materials, p_training_certified,
     case when v_older then v_prior end, case when v_older then now() end,
     p_document_id, p_notes, p_created_by);

  if v_older then
    return query select p_id, null::uuid;
    return;
  end if;

  if v_prior is not null then
    update public.certifications c
       set superseded_by = p_id
     where c.id = v_prior;
  end if;

  return query select p_id, v_prior;
end;
$$;
