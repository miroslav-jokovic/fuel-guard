-- 0726 — an applicant's own email counts as typed in 360, so McLeod's hire never cuts it short
-- (OPERATIONS-ORCHESTRATOR-PLAN Q-ORC53 → (a), D-ORC119; follows 0724, D-ORC114).
--
-- ── WHY ─────────────────────────────────────────────────────────────────────────────────────────
-- An applicant types their address into the application, in 360, whole. When McLeod hires them, the sweep
-- (`hireApplicantsFromTms`) turns the row into an active driver and the next refresh writes McLeod's copy
-- of the email over it — and McLeod's copy lives in a 28-character field (`name_of_spouse`), so a longer
-- address arrives cut short ("…@gmail.co"). 0724 lets the sweep leave an email alone when
-- `email_source = 'manual'`. Since ORC-EM2 every NEW applicant row is stamped so at creation
-- (`createDriverRecord`, the roster's one door, which the lead queue and Add applicant both use). Two
-- writers were left:
--   · applicant rows created BEFORE 0724 carry an email and no source — 5 on production, 2026-12-06;
--   · 0594's `move_applicant_roster_email`, the office correcting an applicant's address, wrote the email
--     and not its source.
-- Options were (a) the application paths stamp 'manual', (b) leave it, McLeod's record wins and the office
-- re-types, (c) the sweep keeps whichever is longer. (a) because the applicant's is the only whole copy
-- and it was typed in 360; (c) is a guess dressed as a rule, and (b) makes the office repair every hire.
--
-- What 'manual' still allows: the office corrects it on the driver's Edit driver drawer, and clearing it
-- hands the email back to McLeod (resolveDriverUpdate rule 4).
--
-- ── DEPLOY WINDOW ───────────────────────────────────────────────────────────────────────────────
-- No new column. The backfill touches only applicant rows with an email and no source; the function is
-- replaced with the same signature and grants. Old code calls it unchanged.

update public.drivers
   set email_source = 'manual'
 where status = 'applicant'
   and email_source is null
   and nullif(btrim(email), '') is not null;

create or replace function public.move_applicant_roster_email(
  p_org        uuid,
  p_invitation uuid,
  p_from       text,
  p_to         text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_driver uuid;
  v_moved  uuid;
begin
  if nullif(btrim(p_to), '') is null then
    raise exception 'roster_email_blank' using errcode = 'RE001';
  end if;

  select driver_id into v_driver
    from public.application_invitations
   where id = p_invitation and org_id = p_org and submitted_at is null;
  if v_driver is null then
    return false;
  end if;

  -- 0594's rules unchanged; the address the office corrected is an address typed in 360 (D-ORC119).
  update public.drivers
     set email = btrim(p_to), email_source = 'manual', updated_at = now()
   where id = v_driver
     and org_id = p_org
     and status = 'applicant'
     and (nullif(btrim(email), '') is null or lower(btrim(email)) = lower(btrim(coalesce(p_from, ''))))
  returning id into v_moved;
  return v_moved is not null;
end;
$$;

revoke all on function public.move_applicant_roster_email(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.move_applicant_roster_email(uuid, uuid, text, text) to service_role;

comment on function public.move_applicant_roster_email(uuid, uuid, text, text) is
  'Q-AM16 (0594), D-ORC119 (0726): the roster''s one acceptance of an email from an application. Sets drivers.email to p_to, stamped email_source = ''manual'', for the invitation''s driver only while that driver is an applicant of this org, the invitation is unfiled, and the row holds p_from (case-insensitive) or no email. Returns whether it moved. RE001 for a blank p_to.';
