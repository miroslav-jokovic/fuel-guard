-- 0710 — an office person can hold hazmat training, and a subject can hold all four training types at once
-- (LOAD-WIZARD-PLAN Q-LW6 (b), ruled by the owner 2026-12-03; and a defect found building it).
--
-- ── WHY OFFICE TRAINING ─────────────────────────────────────────────────────────────────────────
-- D-LW15 lets the load's dispatcher approve the placards a driver's BOL proposed. Approving placards is
-- hazmat-employee work (§171.8, §172.704): the person must be trained, and the record of it kept. The owner
-- ruled the clear's Subpart H attestation stands for now and that 360 records office training next and refuses
-- an approval without a current one. `certifications` already IS that record for drivers — the §172.704(d)
-- fields (`cert_training_fields`), the supersede chain, the newest-by-date rule (0685), append-only — so an
-- office person becomes one more subject of it (`subject_type = 'user'`, `subject_id` = their auth user), and
-- only for `hazmat_training`: nothing else 360 files belongs on a login. Rejected: a second training table for
-- office staff — a second answer to "is this person trained" with none of the chain's rules.
--
-- ── THE DEFECT ──────────────────────────────────────────────────────────────────────────────────
-- §172.704(a) is four requirements (general awareness, function-specific, safety, security awareness; a fifth
-- with a security plan), each recurrent on its own date, and the qualification gate checks each type
-- (`qualificationGate.ts`). But the one-current-row key (0127's `uq_cert_current`, and the supersede lookup in
-- `insert_certification`) is (subject, kind, qualifier), and a training row's qualifier is null — so filing a
-- driver's safety training superseded their general-awareness row, and a subject could never hold more than one
-- current training type. The gate reads current rows only, so every type but the last filed would read as
-- missing. Production held no `hazmat_training` row when this was found (measured 2026-12-03), so nothing to
-- repair: the key gains the training type — `coalesce(qualifier, training_type, '')` — in both places.
--
-- Old code meets this schema unchanged: the function's signature and return are 0685's, and the check only
-- widens. Pinned by supabase/tests/certification-order.test.mjs.

alter table public.certifications drop constraint certifications_subject_type_check;
alter table public.certifications add constraint certifications_subject_type_check
  check (subject_type = any (array['organization', 'driver', 'tractor', 'trailer', 'user']));
-- A login holds hazmat training and nothing else.
alter table public.certifications add constraint certifications_user_subject_kind
  check (subject_type <> 'user' or kind = 'hazmat_training');

drop index public.uq_cert_current;
create unique index uq_cert_current on public.certifications
  (org_id, subject_type, subject_id, kind, coalesce(qualifier, training_type, ''))
  where superseded_by is null;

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
     and coalesce(c.qualifier, c.training_type, '') = coalesce(p_qualifier, p_training_type, '')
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
