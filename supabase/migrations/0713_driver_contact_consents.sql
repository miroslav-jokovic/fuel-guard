-- Silvicom 360 — 0713 ORC-CN0: a driver's consent to texts and to automated calls, as append-only evidence;
-- and a driver's opt-out may now name calls (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC72b,
-- D-ORC73, D-ORC80; step ORC-CN0).
--
-- ── WHAT GAP ─────────────────────────────────────────────────────────────────────────────────────────
-- `driver_text_numbers` (0666) is the driver line's send state, not evidence (audit 2026-12-03 §6.2): its
-- `stopped_at` is updated in place, it names a number and no driver, and it has no channel. So "what had this
-- driver agreed to on 12-10 at 14:02, in which words, and by what means?" has no answer today, and a call
-- (lane V) has nowhere to read a calls grant from. The owner ruled the consent comes by a signed web portal
-- sent to every driver (D-ORC80), texts and calls as two separate grants (D-ORC81); a verbal bridge is
-- Q-ORC45's, unanswered. Both write here.
--
-- ── THE SHAPE ────────────────────────────────────────────────────────────────────────────────────────
-- One row per fact: driver D, at number P, granted (or revoked) channel C, by method M, at time T, in these
-- words. The NEWEST row per (driver, channel) decides. A grant and a revocation are each a new row, never an
-- edit, so the answer for any past instant stays readable — the TCPA limitation period is four years from a
-- message, and this row is the answer to "why did you text (or call) this person".
--   · `channel` `texts · calls`. A grant names ONE channel: a form that asks both writes two rows, so a
--     driver can say yes to texts and no to calls, and a texts-only consent can never be read as covering a
--     call (D-ORC72e).
--   · `words` + `words_version`: the exact words the driver saw or heard, copied, so a later rewording does
--     not rewrite what an old grant meant. For a revocation, `words` is what the driver said or did ("STOP",
--     "stop calling", the app's control) and the version is optional.
--   · `method`: how it was given. Grants: `verbal` (the office read the filed script; Q-ORC45), `web_form`
--     (CN1's signed form, used for texts only once CN2's filing amendment is verified, D-ORC72d), `sms_start`
--     (the driver's own START restores the texts their STOP revoked — the carrier's rule, as 0666's).
--     Revocations (D-ORC73, every reasonable means): `sms_stop`, `call` (the voice assistant's opt-out tool),
--     `driver_app`, `reply` (opt-out intent the worker read in a reply), `office` (the driver told a person).
--   · `recorded_by`: the office member for `verbal` and `office` (required), null when the driver acted
--     themself. No foreign key ON PURPOSE: `on delete set null` is an UPDATE, which the guard below refuses,
--     so a user delete would stall on evidence; and the id is the record, kept even after the login is gone
--     (the audit row carries the same id).
--   · `ip` + `user_agent`: required for `web_form` (the ESIGN Act's record of the signing), null otherwise.
--   · `phone` is the number the grant names, `+1` and ten digits as 0666 holds it: consent is to be reached AT
--     a number, and a driver who changes phones has not agreed for the new one.
--   · `source_ref`: what the fact came from — the form submission, the STOP's ledger row — free text, so CN1's
--     tables and the communications ledger can both be named without a foreign key into either.
--
-- ── APPEND-ONLY, EVIDENCE ────────────────────────────────────────────────────────────────────────────
-- In RETENTION_FORBIDDEN. One move is allowed: the roster merge moves `driver_id` to the surviving driver,
-- and nothing else (DC010). Any other UPDATE, and every DELETE (DC011), is refused for every role, the service
-- role included. Why a move and not MD010's refusal (which `sms_consents` is in): a merge asserts the two
-- records are one person, and `driver_message_optouts` (0702) — the revocations of the same person's word —
-- already moves; a grant that stayed behind while its revocation moved would leave the survivor holding a
-- STOP with nothing it stops, and the duplicate holding a live grant nobody can see.
--
-- ── THE APPLICANT PURGE ──────────────────────────────────────────────────────────────────────────────
-- `purge_applicant` does not own this table, so its generic check refuses (PA011) to purge a person holding
-- a consent fact, rather than deleting one. The composite FK is `on delete restrict` for the same reason: a
-- driver delete the merge did not prepare stops here instead of losing the person's word.
--
-- ── driver_message_optouts (0702) gains `calls`, and two sources ────────────────────────────────────
-- D-ORC73: "stop calling" on a call must be honoured, and may be limited to calls (FCC 26-67, in force since
-- 2026-11-25, allows a category- and channel-specific revocation). So `channel` gains `calls` (an opt-out of
-- one category's CALLS; `all` stays every channel), and `source` gains `call` (the assistant's opt-out tool)
-- and `reply` (opt-out intent read in a reply; unclear intent is treated as an opt-out). Both new sources can
-- only opt out, like `sms_stop`.
--
-- ⚠ DEPLOY WINDOW: the consent table is NEW — nothing reads it before the code that does, so it is exempt
-- from the column-then-reader rule. The 0702 CHECKs are WIDENED: old code writes only values the new CHECK
-- still allows, and the code that writes `calls`, `call` or `reply` (lanes V and P) ships after this is on
-- production (D-ORC63's discipline; the ordering gate does not see a CHECK).
--
-- Rollback: drop table public.driver_contact_consents; drop function public.guard_driver_contact_consents();
-- and restore 0702's two CHECKs (refused while any row holds a new value — which is the point).

create table if not exists public.driver_contact_consents (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations(id) on delete cascade,
  driver_id      uuid not null,
  phone          text not null check (phone ~ '^\+1[2-9][0-9]{9}$'),
  channel        text not null check (channel in ('texts', 'calls')),
  state          text not null check (state in ('granted', 'revoked')),
  method         text not null check (method in ('verbal', 'web_form', 'sms_start', 'sms_stop', 'call', 'driver_app', 'reply', 'office')),
  words          text not null check (length(btrim(words)) between 1 and 4000),
  words_version  text check (words_version is null or length(btrim(words_version)) between 1 and 80),
  recorded_by    uuid,
  ip             inet,
  user_agent     text check (user_agent is null or length(user_agent) <= 1000),
  source_ref     text check (source_ref is null or length(btrim(source_ref)) between 1 and 200),
  recorded_at    timestamptz not null default now(),
  -- Which methods give and which take away. A grant always carries the version of the words it was given in.
  constraint driver_contact_consents_method_state check (
    case state
      when 'granted' then method in ('verbal', 'web_form', 'sms_start') and words_version is not null
      else method in ('sms_stop', 'call', 'driver_app', 'reply', 'office')
    end),
  -- A text's STOP and START speak for texts; the voice assistant's opt-out speaks for calls.
  constraint driver_contact_consents_method_channel check (
    case method
      when 'sms_stop'  then channel = 'texts'
      when 'sms_start' then channel = 'texts'
      when 'call'      then channel = 'calls'
      else true
    end),
  -- A person's word recorded by a person names that person; a signed form keeps where it was signed from.
  constraint driver_contact_consents_recorded_by check (method not in ('verbal', 'office') or recorded_by is not null),
  constraint driver_contact_consents_web_form check ((method = 'web_form') = (ip is not null)),
  foreign key (org_id, driver_id) references public.drivers (org_id, id) on delete restrict
);
alter table public.driver_contact_consents enable row level security;
-- No client policies: deny-all for anon and authenticated. The API reads with the service role, org-filtered.

create index if not exists ix_driver_contact_consents_driver
  on public.driver_contact_consents (org_id, driver_id, channel, recorded_at desc);
-- A STOP arrives with a number and nothing else (0666's reason for its phone index).
create index if not exists ix_driver_contact_consents_phone
  on public.driver_contact_consents (phone, channel, recorded_at desc);

comment on table public.driver_contact_consents is
  'ORC-CN0 (D-ORC72b, D-ORC80/81): a driver''s consent to texts and to automated calls — one append-only row per grant or revocation, per channel, with the exact words, the method and who recorded it. The newest row per (driver, channel) decides. driver_text_numbers stays the line''s send state until its reader moves here (D-ORC72c). Retention-forbidden.';

create or replace function public.guard_driver_contact_consents()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'driver contact consents are never deleted' using errcode = 'DC011';
  end if;
  -- The roster merge moves the person's word to the surviving driver; nothing else about it ever changes.
  if (to_jsonb(new) - 'driver_id') is distinct from (to_jsonb(old) - 'driver_id') then
    raise exception 'driver contact consents are never edited' using errcode = 'DC010';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_driver_contact_consents on public.driver_contact_consents;
create trigger trg_guard_driver_contact_consents before update or delete on public.driver_contact_consents
  for each row execute function public.guard_driver_contact_consents();
revoke all on function public.guard_driver_contact_consents() from public, anon, authenticated;

-- ── 0702: an opt-out may name calls; a call and a reply may opt out ─────────────────────────────────
alter table public.driver_message_optouts drop constraint if exists driver_message_optouts_channel_check;
alter table public.driver_message_optouts add constraint driver_message_optouts_channel_check
  check (channel in ('all', 'calls'));
alter table public.driver_message_optouts drop constraint if exists driver_message_optouts_source_check;
alter table public.driver_message_optouts add constraint driver_message_optouts_source_check
  check (source in ('sms_stop', 'sms_start', 'driver_app', 'call', 'reply'));
alter table public.driver_message_optouts drop constraint if exists driver_message_optouts_source_state;
alter table public.driver_message_optouts add constraint driver_message_optouts_source_state check (
  case source
    when 'sms_stop'  then state = 'opted_out'
    when 'sms_start' then state = 'resumed'
    when 'call'      then state = 'opted_out' and channel in ('all', 'calls')
    when 'reply'     then state = 'opted_out'
    else true
  end);

comment on table public.driver_message_optouts is
  'ORC-M4 (D-ORC37), widened by 0713 (D-ORC73): a driver''s opt-out of one message category, on every channel (`all`) or on calls only (`calls`). Append-only; the newest row per (driver, category, channel) decides. Consent itself is driver_contact_consents (0713) and the line''s driver_text_numbers.';
