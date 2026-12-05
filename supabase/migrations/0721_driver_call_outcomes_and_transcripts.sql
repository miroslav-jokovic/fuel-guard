-- Silvicom 360 — 0721 ORC-V1: an AI call's outcome in the communication ledger, and its spoken transcript kept
-- one year (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC75; orchestrator-log
-- 2026-12-04-ORC-V1-calls-tab.md D-ORC97, D-ORC99, D-ORC100; step ORC-V1, lane V).
--
-- ── WHAT GAP ─────────────────────────────────────────────────────────────────────────────────────────
-- V1 places the first automated call (`messaging.call_driver`). A call does not end the way a text does: it is
-- answered by a person, picked up by voicemail, rings out or is busy. `communication_events.kind` (0694) has words
-- for a message — `sent · delivered · read` — and none for those, so "how did Tuesday's call to driver 4411 end?"
-- would have to be read out of a free-text `provider_status`. D-ORC75 named the five kinds; this adds them.
--
-- And the words spoken on the call. D-ORC97: Telnyx keeps nothing (`data_retention:false`), so the transcript we
-- take from the call's own events is the only copy, and it is personal data — a driver's own words. D-ORC100 (owner,
-- 2026-12-04): kept ONE YEAR, then deleted by the retention job. The call's summary, outcome and cost stay forever on
-- its `communication_events` row; an opt-out stays forever in `driver_message_optouts` and `driver_contact_consents`.
-- So the transcript cannot live in the ledger (RETENTION_FORBIDDEN, nothing there ever ages out): it gets its own
-- table, keyed to the call's `communications` row.
--
-- ── 1. communication_events.kind gains the call's five outcomes ──────────────────────────────────────
--   · `answered`   — a person picked up (Telnyx `AnsweredBy=human*` or `not_sure`, which Telnyx says to treat as human).
--   · `voicemail`  — a machine picked up (`machine*`, `fax_detected`); the assistant left its one fixed sentence.
--   · `no_answer`  — rang out (`CallStatus=no-answer`).
--   · `busy`       — `CallStatus=busy`.
--   · `completed`  — the call ended (`CallStatus=completed`), and the facts written after it: our summary
--                    (`call:summary`) and Telnyx's cost (`telnyx:analyzed`).
-- `canceled` and `failed` (V0's open point, row 5) are filed under the existing `failed`, with Telnyx's own word in
-- `provider_status` — both mean "nobody was reached and nothing more will come", which is what `failed` already says.
-- `communicationStatus` (shared) reads the new kinds; nothing else derives from the column.
--
-- ⚠ DEPLOY WINDOW: the CHECK is WIDENED. Old code writes only values the new CHECK still allows. The only writer of
-- the new values is the call channel, which dials only where TELNYX_VOICE_APP_ID and TELNYX_VOICE_ASSISTANT_ID are
-- set — production alone (staging has no Telnyx key, D-ORC94) — and a release applies migrations BEFORE code. So the
-- writer and this CHECK ship in one merge: on staging nothing can write the new values, and on production the CHECK
-- is always first.
--
-- ── 2. call_transcripts ──────────────────────────────────────────────────────────────────────────────
-- One row per call. `lines` is the SPOKEN transcript only —
-- `[{ "who": "assistant" | "driver", "text": "…" }]` with every `<…>` tag and any reasoning stripped (test log
-- 2026-12-04: Haiku wrote `<thinking>` into a reply; a prompt alone is no guarantee). `stripped` counts what was
-- removed — a defect signal the daily numbers read (checklist F). Never the raw Telnyx event (3–5 KB of settings
-- and tool schemas, measured), never audio (recording is off, D-ORC75).
--   · No driver column ON PURPOSE: the driver is the call's `communications.driver_id`, one column the roster merge
--     already moves. A second copy here would be a second thing the merge must list (`mergeDriver.ts`).
--   · `on delete cascade` from `communications`: the ledger is deleted only by the applicant purge, and a purged
--     person's words must go with them.
--   · `lines` may be REPLACED while the call runs, and nothing else may change (CT010). D-ORC97: with Telnyx's
--     retention off, the transcript comes from the live `message_history_updated` stream, which sends the whole
--     history so far each time; the writer keeps the longest. Not evidence — the summary and outcome are, on the
--     ledger — so a growing row is honest here, where it would not be on `communication_events`.
--   · A DELETE is allowed — it is the retention job's (D-ORC100) and the purge's cascade; nothing else deletes.
--   · Size, measured on the nine test calls: 0.1–0.5 KB a call; ~4 MB a year at 20 calls a day.
--
-- Rollback: drop table public.call_transcripts; drop function public.guard_call_transcripts(); and restore 0694's
-- kind CHECK (refused while any row holds a new kind — which is the point).

-- ── 1. ───────────────────────────────────────────────────────────────────────────────────────────────
alter table public.communication_events drop constraint if exists communication_events_kind_check;
alter table public.communication_events add constraint communication_events_kind_check
  check (kind in ('queued', 'sent', 'delivered', 'read', 'failed', 'replied', 'opted_out',
                  'answered', 'voicemail', 'no_answer', 'busy', 'completed'));

-- ── 2. ───────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.call_transcripts (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.organizations(id) on delete cascade,
  communication_id  uuid not null,
  lines             jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) <= 400),
  stripped          integer not null default 0 check (stripped >= 0),
  created_at        timestamptz not null default now(),
  unique (org_id, communication_id),
  foreign key (org_id, communication_id) references public.communications (org_id, id) on delete cascade
);
alter table public.call_transcripts enable row level security;
-- No client policies: deny-all for anon and authenticated. The API reads with the service role, org-filtered; the
-- Calls tab on Settings → Audit (D-ORC99, the web lane's) reads through it.

create index if not exists ix_call_transcripts_created on public.call_transcripts (created_at);

comment on table public.call_transcripts is
  'ORC-V1 (D-ORC97, D-ORC100): the spoken words of one automated call — driver and assistant lines, tags and reasoning stripped — keyed to the call''s communications row. Kept one year, then deleted by the retention job; the call''s summary and outcome stay in communication_events. Only lines/stripped may be replaced, while the call runs (CT010); service-role only.';

create or replace function public.guard_call_transcripts()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- The words may grow while the call runs; whose call they are, and when the row was born, never change.
  if (to_jsonb(new) - 'lines' - 'stripped') is distinct from (to_jsonb(old) - 'lines' - 'stripped') then
    raise exception 'a call transcript only ever gains lines' using errcode = 'CT010';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_call_transcripts on public.call_transcripts;
create trigger trg_guard_call_transcripts before update on public.call_transcripts
  for each row execute function public.guard_call_transcripts();
revoke all on function public.guard_call_transcripts() from public, anon, authenticated;
