-- 0671 — add an applicant, then send only the parts they still owe; and the office's own way to finish a
-- step (ADD-AND-SEND-PLAN.md AS-1, D-AS1…D-AS10, owner 2026-11-30).
--
-- cross-module-waiver: finishing Part 1 files the applicant's photographs into evidence's `documents` and
-- reads the office's CDL scans there, exactly as the applicant's own `complete_applicant_intake` (0605) does;
-- the paper application's scan is a `documents` row by the same rule. Recruiting writes no other evidence table.
--
-- SCHEMA ONLY. Nothing reads these columns or calls these functions in the release that applies them —
-- the readers are AS-2…AS-5, each a later merge (`lint:migration-ordering`, MIGRATION-DISCIPLINE.md).
--
-- ── 1. WHAT A LINK WAS SENT FOR (D-AS9, D-AS10) ───────────────────────────────────────────────
-- `application_invitations` had no column saying which parts of the application a link opens, so every
-- link walked the whole chain and the nudge sweep folded on phase stamps alone. `requested_parts`:
--   · NULL   — the full application, which is every link written before this migration and the default
--              send (D-AS8). Nothing existing changes meaning.
--   · '{}'   — added, nothing sent yet (D-AS1's "Add"). The row exists so that paper permissions recorded
--              at the desk attach to it (`routes/authorizations.ts` files a grant against the newest live
--              invitation, and before this there was none to find, so a later link asked again).
--   · {…}    — exactly these parts.
-- The vocabulary is `APPLICATION_PARTS` in packages/shared/src/applicationParts.ts; the CHECK restates it
-- because a CHECK cannot import, and a test pins the two together.
--
-- Rejected: a child table of (invitation, part, sent_at). It would answer "when was each part sent", which
-- nobody asked, and turn the one-row read every bundle does into a join. The audit log records each send.
--
-- ── 2. PART 1 FINISHED AT THE DESK ────────────────────────────────────────────────────────────
-- `complete_applicant_intake` is the applicant's and stays exactly as 0605 wrote it. The office's act is
-- its own function, with three differences, each one deliberate:
--   · **The FCRA summary.** §604(b)(2)(B) owes a remote applicant "A Summary of Your Rights" before a
--     report is pulled; Part 1 stamps `fcra_summary_shown_at` when its screen 12 is shown. An applicant at
--     the desk is handed it on paper, and the office says so (`p_summary_on_paper`). That is recorded as
--     ITS OWN fact — `fcra_summary_paper_at/_by` — and never as `fcra_summary_shown_at`, which would claim
--     a screen nobody saw. Refused (AS002) when neither is true.
--   · **The CDL's two sides** are on file either as the applicant's photographs (`application_captures`)
--     or as the office's upload (`documents`, kind `cdl`, pages 1 and 2 — `registerApplicantDocument`
--     derives them), because at the desk the office scans the card in hand. Refused (AS003) otherwise.
--   · **The medical card is not required** (D-AS5): it is offered and tracked, never a condition.
--   · The link's own end date does not apply — it bounds the APPLICANT's access, not the office's act.
--     A revoked or already-submitted application is still refused.
-- Identity (date of birth, CDL number and state) must be on the driver (AS004): the office enters it with
-- the existing identity correction first, which is the one place that write lives.
-- `intake_completed_by` names who did it; null keeps meaning "the applicant, on the link".
--
-- ── 3. A PAPER APPLICATION (D-AS6) ────────────────────────────────────────────────────────────
-- The scan of a §391.21 application signed in ink. A scan always carries its time (CHECK); one direction
-- only, because `on delete set null` must be able to clear the scan when the applicant is purged. The FK sets null on
-- delete because `purge_applicant` is the only thing that deletes a `documents` row of an applicant, and
-- it deletes this invitation in the same transaction.
--
-- ── 4. VIDEOS WATCHED IN THE OFFICE ───────────────────────────────────────────────────────────
-- An attestation the office records carries `recorded_by`; null keeps meaning the applicant's own "I
-- watched these". No FK: OV021 refuses every edit, and `on delete set null` from auth.users would be one.
-- The guard is re-declared with `recorded_by` on its immutable list — otherwise the new column would be
-- the one field of an append-only row that could be rewritten.

-- ── 1 ──
alter table public.application_invitations
  add column if not exists requested_parts text[];
alter table public.application_invitations drop constraint if exists application_invitations_requested_parts_check;
alter table public.application_invitations add constraint application_invitations_requested_parts_check
  check (requested_parts is null
         or requested_parts <@ array['part1','permissions','documents','application','packet','handbook','videos']::text[]);

comment on column public.application_invitations.requested_parts is
  'AS-1 (0671): which parts of the application this link opens. NULL = the full application (every link before 0671, and the default send); ''{}'' = added, nothing sent; otherwise exactly these. Written only by add_invitation_parts. Vocabulary: APPLICATION_PARTS (packages/shared/src/applicationParts.ts).';

-- ── 2 ──
alter table public.application_invitations
  add column if not exists intake_completed_by uuid references auth.users(id) on delete set null;
comment on column public.application_invitations.intake_completed_by is
  'AS-1 (0671): the office user who finished Part 1 at the desk (complete_applicant_intake_by_office). NULL with intake_completed_at set = the applicant finished it on the link.';

alter table public.application_intakes
  add column if not exists fcra_summary_paper_at timestamptz,
  add column if not exists fcra_summary_paper_by uuid references auth.users(id) on delete set null;
alter table public.application_intakes drop constraint if exists application_intakes_fcra_summary_paper_check;
alter table public.application_intakes add constraint application_intakes_fcra_summary_paper_check
  check (fcra_summary_paper_by is null or fcra_summary_paper_at is not null);
comment on column public.application_intakes.fcra_summary_paper_at is
  'AS-1 (0671): the office handed the applicant the FCRA "Summary of Your Rights" on paper (§604(b)(2)(B)). Its own fact — never fcra_summary_shown_at, which means the Part 1 screen was shown.';

-- ── 3 ──
alter table public.application_invitations
  add column if not exists paper_application_document_id uuid references public.documents(id) on delete set null,
  add column if not exists paper_application_recorded_at timestamptz,
  add column if not exists paper_application_recorded_by uuid references auth.users(id) on delete set null;
alter table public.application_invitations drop constraint if exists application_invitations_paper_application_check;
alter table public.application_invitations add constraint application_invitations_paper_application_check
  check (paper_application_document_id is null or paper_application_recorded_at is not null);
comment on column public.application_invitations.paper_application_document_id is
  'AS-1 (0671, D-AS6): the scan of the applicant''s §391.21 application signed in ink. Set = "Application filled in" and "Application signed" are done on paper.';

-- ── 4 ──
alter table public.orientation_video_attestations
  add column if not exists recorded_by uuid;
comment on column public.orientation_video_attestations.recorded_by is
  'AS-1 (0671): the office user who recorded that the applicant watched these in the office. NULL = the applicant''s own "I watched these" on the link. No FK on purpose: OV021 refuses every edit, and ON DELETE SET NULL would be one.';

create or replace function public.guard_orientation_video_attestations()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if public.purging_applicant(old.driver_id) then
      return old;
    end if;
    raise exception 'orientation_video_attestations are never deleted' using errcode = 'OV020';
  end if;
  if new.id <> old.id or new.org_id <> old.org_id or new.invitation_id <> old.invitation_id
     or new.video_ids <> old.video_ids or new.videos <> old.videos or new.signer_name <> old.signer_name
     or new.attested_at <> old.attested_at or new.ip is distinct from old.ip
     or new.user_agent is distinct from old.user_agent
     or new.recorded_by is distinct from old.recorded_by then
    raise exception 'orientation_video_attestations are never edited' using errcode = 'OV021';
  end if;
  -- The roster merge moves an attestation to the canonical driver; it must stay in the same carrier.
  if new.driver_id <> old.driver_id
     and not exists (select 1 from public.drivers d where d.id = new.driver_id and d.org_id = new.org_id) then
    raise exception 'orientation_video_driver_not_in_org' using errcode = 'OV022';
  end if;
  return new;
end;
$$;

-- ── add_invitation_parts ──
-- Set-based union, never a client-composed array (no partial upsert, CLAUDE.md). A full link (NULL) already
-- opens everything, so adding to it changes nothing and says so by returning NULL.
create or replace function public.add_invitation_parts(
  p_org        uuid,
  p_invitation uuid,
  p_parts      text[]
)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_revoked timestamptz;
  v_parts   text[];
  v_found   boolean;
begin
  select true, revoked_at, requested_parts into v_found, v_revoked, v_parts
    from public.application_invitations
   where id = p_invitation and org_id = p_org
   for update;
  if v_found is null then
    raise exception 'application_invitation_not_found' using errcode = 'AS001';
  end if;
  if v_revoked is not null then
    raise exception 'application_invitation_revoked' using errcode = 'AS005';
  end if;
  if v_parts is null then
    return null;
  end if;

  update public.application_invitations
     set requested_parts = array(
           select distinct p from unnest(v_parts || coalesce(p_parts, '{}'::text[])) as p order by p)
   where id = p_invitation and org_id = p_org
   returning requested_parts into v_parts;
  return v_parts;
end;
$$;

revoke all on function public.add_invitation_parts(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.add_invitation_parts(uuid, uuid, text[]) to service_role;

-- ── complete_applicant_intake_by_office ──
create or replace function public.complete_applicant_intake_by_office(
  p_org              uuid,
  p_invitation       uuid,
  p_driver           uuid,
  p_actor            uuid,
  p_summary_on_paper boolean,
  p_captures         jsonb
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_revoked   timestamptz;
  v_submitted timestamptz;
  v_completed timestamptz;
  v_shown     timestamptz;
  v_paper     timestamptz;
  v_intake    uuid;
begin
  select revoked_at, submitted_at, intake_completed_at
    into v_revoked, v_submitted, v_completed
    from public.application_invitations
   where id = p_invitation and org_id = p_org and driver_id = p_driver
   for update;
  if not found then
    raise exception 'application_invitation_not_found' using errcode = 'AS001';
  end if;
  if v_revoked is not null then
    raise exception 'application_invitation_revoked' using errcode = 'AS005';
  end if;
  if v_submitted is not null then
    raise exception 'application_already_submitted' using errcode = 'AI003';
  end if;
  if v_completed is not null then
    return v_completed;
  end if;

  select id, fcra_summary_shown_at, fcra_summary_paper_at into v_intake, v_shown, v_paper
    from public.application_intakes
   where invitation_id = p_invitation and org_id = p_org;
  if v_intake is null then
    raise exception 'application_intake_not_found' using errcode = 'AS001';
  end if;

  if v_shown is null and v_paper is null and not coalesce(p_summary_on_paper, false) then
    raise exception 'fcra_summary_not_given' using errcode = 'AS002';
  end if;

  if not exists (
       select 1 from public.drivers d
        where d.id = p_driver and d.org_id = p_org
          and d.date_of_birth is not null
          and nullif(btrim(d.cdl_number), '') is not null
          and nullif(btrim(d.cdl_state), '') is not null) then
    raise exception 'identity_missing' using errcode = 'AS004';
  end if;

  -- Each side of the CDL: the applicant's photograph or the office's scan.
  if not (
       (exists (select 1 from public.application_captures
                 where invitation_id = p_invitation and org_id = p_org and slot = 'cdl_front')
        or exists (select 1 from public.documents
                    where org_id = p_org and subject_type = 'driver' and subject_id = p_driver
                      and kind = 'cdl' and page = 1))
       and
       (exists (select 1 from public.application_captures
                 where invitation_id = p_invitation and org_id = p_org and slot = 'cdl_back')
        or exists (select 1 from public.documents
                    where org_id = p_org and subject_type = 'driver' and subject_id = p_driver
                      and kind = 'cdl' and page = 2))) then
    raise exception 'cdl_not_on_file' using errcode = 'AS003';
  end if;

  if v_shown is null and v_paper is null then
    update public.application_intakes
       set fcra_summary_paper_at = now(), fcra_summary_paper_by = p_actor
     where id = v_intake;
  end if;

  -- Whatever the applicant already photographed is filed exactly as their own completion files it (0605).
  with promoted as (
    insert into public.documents
      (id, org_id, subject_type, subject_id, kind, storage_path, content_type, bytes, sha256, page,
       captured_at, uploaded_by)
    select ac.id, p_org, 'driver', p_driver, c.kind, c.storage_path, ac.content_type, ac.bytes,
           ac.sha256, c.page, ac.captured_at, null::uuid
      from jsonb_to_recordset(coalesce(p_captures, '[]'::jsonb)) as c(
             capture_id uuid, kind text, page int, storage_path text)
      join public.application_captures ac
        on ac.id = c.capture_id and ac.invitation_id = p_invitation and ac.org_id = p_org
     where ac.slot <> 'selfie'
       and ac.promoted_document_id is null
    returning id
  )
  update public.application_captures
     set promoted_document_id = promoted.id
    from promoted
   where application_captures.id = promoted.id;

  update public.application_invitations
     set intake_completed_at = coalesce(intake_completed_at, now()),
         intake_completed_by = p_actor
   where id = p_invitation and org_id = p_org
   returning intake_completed_at into v_completed;

  return v_completed;
end;
$$;

revoke all on function public.complete_applicant_intake_by_office(uuid, uuid, uuid, uuid, boolean, jsonb)
  from public, anon, authenticated;
grant execute on function public.complete_applicant_intake_by_office(uuid, uuid, uuid, uuid, boolean, jsonb)
  to service_role;

comment on function public.complete_applicant_intake_by_office(uuid, uuid, uuid, uuid, boolean, jsonb) is
  'AS-1 (0671): the office finishes Part 1 at the desk. Refuses AS001 (no such invitation/intake), AS005 (revoked), AI003 (submitted), AS002 (FCRA summary neither shown on the link nor handed on paper), AS004 (DOB/CDL number/state not on the driver), AS003 (a CDL side neither photographed nor scanned). The medical card is never required (D-AS5). Records fcra_summary_paper_at/_by and intake_completed_by.';
