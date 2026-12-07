-- Silvicom 360 — 0731 ORC-T1 (trailers first): one row per trailer per day of what its ATIS lamp, 7-way voltage and
-- GPS speed say about the air its tires lose (docs/plans/architecture/orchestrator-log/2026-12-06-ORC-T1-trailer-tire-data.md
-- §5, corrected by §8; the derivation is packages/shared/src/samsara/trailerAir.ts, `deriveTrailerAirDay`).
--
-- Owned by the Samsara collector (module `samsara`, D-ARC3); written by the trailer air job in a later merge. The
-- 14-day verdict (`trailerAirVerdict`: a measured leak, or a refill that never finishes) is computed from these rows
-- on read and never stored, so a threshold the owner rules on (Q-T1) changes no data.
--
-- · A day is a Central calendar day (the fleet's day). Episodes and hook-ups belong to the day they START in.
-- · `refills_finished_min` holds only refills that finished while the tractor was still connected — the measured
--   leak. A refill the unhook cut short is a count (`refills_unhooked`), never a length: §8's correction.
-- · A day is re-derived until its data is complete (the job re-reads the last two days), so a row is overwritten
--   whole; `read_end` says how far the data went.
-- · RLS on, no client policies: the API reads and writes with the service role and filters on org_id.
-- · Cascades with its trailer: the rows are derived facts, re-derivable from Samsara for 30 days; no evidence lives
--   here (a maintenance case keeps its own numbers).
--
-- ⚠ DEPLOY WINDOW: a new table, read by nothing before code writes it; exempt from the column-then-reader rule
-- (docs/MIGRATION-DISCIPLINE.md).
--
-- Rollback: drop the table (nothing references it).

create table if not exists public.trailer_air_days (
  org_id uuid not null references public.organizations(id) on delete cascade,
  trailer_id uuid not null references public.trailers(id) on delete cascade,
  day date not null,
  powered_minutes integer not null check (powered_minutes between 0 and 1440),
  hookups integer not null check (hookups >= 0),
  -- Hook-ups whose refill started this day; a refill at 00:02 after a 23:59 hook-up counts here, so it may exceed
  -- `hookups` by one.
  lit_hookups integer not null check (lit_hookups >= 0),
  -- Minutes of each hook-up refill that finished on power, ascending.
  refills_finished_min numeric(7, 1)[] not null default '{}',
  refills_unhooked integer not null default 0 check (refills_unhooked >= 0),
  refills_open integer not null default 0 check (refills_open >= 0),
  on_road_minutes numeric(7, 1) not null default 0 check (on_road_minutes >= 0),
  on_road_episodes integer not null default 0 check (on_road_episodes >= 0),
  parked_minutes numeric(7, 1) not null default 0 check (parked_minutes >= 0),
  blips integer not null default 0 check (blips >= 0),
  lamp_on_unpowered integer not null default 0 check (lamp_on_unpowered >= 0),
  lamp_readings integer not null default 0 check (lamp_readings >= 0),
  volt_readings integer not null default 0 check (volt_readings >= 0),
  speed_readings integer not null default 0 check (speed_readings >= 0),
  read_end timestamptz not null,
  derived_at timestamptz not null default now(),
  primary key (org_id, trailer_id, day)
);
alter table public.trailer_air_days enable row level security;
create index if not exists trailer_air_days_org_day_idx on public.trailer_air_days (org_id, day desc);
comment on table public.trailer_air_days is
  'ORC-T1 (0731): per trailer per Central day, the ATIS lamp read against tractor power and speed — hook-ups, refills that finished on power (minutes), refills the unhook cut short, on-road lamp minutes. Service-role only (RLS, no policies).';
