-- Silvicom 360 — 0702 ORC-M4: a driver's opt-out is per message category, across every channel
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC37, step ORC-M4)
--
-- ── WHAT THIS IS ───────────────────────────────────────────────────────────────────────────────
-- One append-only row per fact: driver D opted out of (or resumed) category C, on channel `all`, said
-- through source S, at time T. A STOP to an idle reminder ends idle reminders by text AND in our driver
-- app; safety and dispatch messages are other categories and continue (Q-ORC16). The FCC order in force
-- since 2026-11-25 lets an opt-out from informational messages be limited to the category that prompted
-- it (plan §3); an app reminder after a driver said STOP reads as pressure, whatever the law.
--
-- ── WHAT IT IS NOT ─────────────────────────────────────────────────────────────────────────────
-- SMS consent stays where it is: `driver_text_numbers` (0666) holds the number's agreement and its STOP,
-- for every text on the driver line. This table never decides whether a NUMBER may be texted; it decides
-- whether a DRIVER may be sent a CATEGORY of message, on any channel. Both are read before a playbook's
-- text (`messaging.text_driver`); only this one before an app message (`messaging.message_driver`).
--
-- ── THE CATEGORY IS THE CASE CATEGORY ─────────────────────────────────────────────────────────
-- A message is about a case, and the case's category is the one vocabulary (`FOLLOW_UP_CATEGORIES`,
-- D-ORC41's map to sections). So the CHECK below is `follow_ups_category_check` as 0684 left it,
-- `idling` included. ops-communications-optouts.test.mjs's "the category CHECK is exactly follow_ups'
-- category CHECK (one vocabulary, idling included)" compares the two, so a category added to the desk
-- without this table fails CI rather than a driver's STOP.
--
-- ── APPEND-ONLY, EVIDENCE ──────────────────────────────────────────────────────────────────────
-- The newest row per (driver, category) decides. A START is a NEW row (`resumed`), never an UPDATE: what a
-- driver asked, and when, is the record a harm check (D-ORC33 `after_opt_out`) and counsel read later. In
-- RETENTION_FORBIDDEN. One move is allowed: the roster merge moves `driver_id` to the surviving driver,
-- and nothing else (CM030). Any other UPDATE, and every DELETE (CM031), is refused for every role, the
-- service role included.
--
-- ── THE APPLICANT PURGE ────────────────────────────────────────────────────────────────────────
-- `purge_applicant` does not own this table, so it refuses (PA011, naming it) to purge an applicant who
-- holds an opt-out, rather than deleting one. In practice none can: a category opt-out follows a
-- playbook's message to a driver on a truck, and the app's own control needs an app login, which PA012
-- already refuses. Re-issuing purge_applicant's whole body for a row that cannot exist was not worth the
-- risk; the day one does, PA011 says so and the purge owns it then.
--
-- Rollback: drop table public.driver_message_optouts; drop function public.guard_driver_message_optouts().
-- No other object refers to either.

create table if not exists public.driver_message_optouts (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations(id) on delete cascade,
  driver_id    uuid not null,
  category     text not null check (category in ('maintenance', 'safety', 'compliance', 'route', 'idling')),
  channel      text not null default 'all' check (channel in ('all')),
  state        text not null check (state in ('opted_out', 'resumed')),
  source       text not null check (source in ('sms_stop', 'sms_start', 'driver_app')),
  recorded_at  timestamptz not null default now(),
  -- A text's STOP can only opt out, its START only resume; the app's control may say either.
  constraint driver_message_optouts_source_state check (
    case source
      when 'sms_stop'  then state = 'opted_out'
      when 'sms_start' then state = 'resumed'
      else true
    end),
  -- The composite key keeps the driver inside the carrier; restrict, so a driver delete the merge did not
  -- prepare stops here instead of losing the person's word.
  foreign key (org_id, driver_id) references public.drivers (org_id, id) on delete restrict
);
alter table public.driver_message_optouts enable row level security;
-- No client policies: deny-all for anon and authenticated. The API reads with the service role, org-filtered.

create index if not exists ix_driver_message_optouts_driver
  on public.driver_message_optouts (org_id, driver_id, category, recorded_at desc);

comment on table public.driver_message_optouts is
  'ORC-M4 (D-ORC37): a driver''s opt-out of one message category, on every channel. Append-only; the newest row per (driver, category) decides. SMS consent stays in driver_text_numbers.';

create or replace function public.guard_driver_message_optouts()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'driver message opt-outs are never deleted' using errcode = 'CM031';
  end if;
  -- The roster merge moves the person's word to the surviving driver; nothing else about it ever changes.
  if (to_jsonb(new) - 'driver_id') is distinct from (to_jsonb(old) - 'driver_id') then
    raise exception 'driver message opt-outs are never edited' using errcode = 'CM030';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_driver_message_optouts on public.driver_message_optouts;
create trigger trg_guard_driver_message_optouts before update or delete on public.driver_message_optouts
  for each row execute function public.guard_driver_message_optouts();
revoke all on function public.guard_driver_message_optouts() from public, anon, authenticated;
