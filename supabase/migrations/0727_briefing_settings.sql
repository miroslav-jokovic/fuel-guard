-- Silvicom 360 — 0727 `briefing_settings`: whether each operations briefing email is sent at all
-- (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1, D-ORC25; owner ruling 2026-12-06).
--
-- ── WHY ─────────────────────────────────────────────────────────────────────────────────────────
-- The daily and weekly briefings went to every admin and fleet manager from the first morning the
-- scheduler ran (`ops_briefing_*` alert defaults, briefingAlerts.ts). Owner, 2026-12-06: "stop sending
-- these emails by default", with an on/off switch per briefing on Settings › Notifications, and for us
-- only the daily, to him. Routing alone cannot say "off": an alert routed to nobody is refused
-- (`alertRoutesProblem`, "An alert cannot be sent to nobody"), so the only way to stop one was the
-- carrier's whole `notifications_enabled` switch, which silences every other email too.
--
-- So: one row per carrier per briefing, `sending_on`, who switched it and when. No row = OFF. The
-- scheduler skips a briefing that is off before reading a single figure (`runBriefing`). Who receives a
-- briefing that is on stays its alert route — this table never names a person.
--
-- WHAT WAS REJECTED: a column on `organizations` (one feature's state with its own audit trail; same
-- reasoning as 0624's `lumper_reminder_settings`), and an environment variable (one answer for every
-- carrier, changed by a deploy, recorded nowhere).
--
-- ── CARRY-OVER ──────────────────────────────────────────────────────────────────────────────────
-- A carrier that already chose a named person for the DAILY briefing (a saved, enabled `user` email route
-- on `ops_briefing_daily`) chose to receive it, so its daily starts ON. Every other briefing starts OFF.
-- On production that is exactly the owner's ruling: the daily was routed to him by name on 2026-12-06,
-- the weekly is off. Derived from the routes rather than written as an org id: the repo is public, and a
-- staging carrier that never chose anybody correctly ends up off.
--
-- ── DEPLOY WINDOW ───────────────────────────────────────────────────────────────────────────────
-- A new table (exempt from lint:migration-ordering). In a release the migration lands first. On staging,
-- if the code is served before this applies, the hourly briefing tick logs a failed read and sends
-- nothing — which is also what "off" does — and tries again next hour.
--
-- Rollback: drop the table (the old code never reads it; briefings then go back to their routes alone).

create table if not exists public.briefing_settings (
  org_id      uuid not null references public.organizations(id) on delete cascade,
  kind        text not null check (kind in ('daily', 'weekly')),
  sending_on  boolean not null,
  updated_by  uuid references auth.users(id) on delete set null,
  updated_at  timestamptz not null default now(),
  primary key (org_id, kind)
);

alter table public.briefing_settings enable row level security;

comment on table public.briefing_settings is
  'ORC-R1 (0727, owner ruling 2026-12-06): whether the daily / weekly operations briefing email is sent for this carrier. No row = off. Who receives it is notification_routes (ops_briefing_*). Written by an admin from Settings › Notifications, audited. Service-role only (RLS, no policies).';

insert into public.briefing_settings (org_id, kind, sending_on, updated_by, updated_at)
select distinct on (r.org_id) r.org_id, 'daily', true, r.updated_by, now()
from public.notification_routes r
where r.alert = 'ops_briefing_daily'
  and r.recipient_kind = 'user'
  and r.channel = 'email'
  and r.enabled
order by r.org_id, r.updated_at desc
on conflict (org_id, kind) do nothing;
