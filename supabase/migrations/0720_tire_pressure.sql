-- Silvicom 360 — 0720 ORC-P3: truck tire pressure, kept as a per-position baseline and low-pressure episodes
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC21.2, step ORC-P3; orchestrator-log
-- 2026-12-04-ORC-T1-detector.md)
--
-- Samsara's Readings API reports each tire's pressure (`axle{1-6}tirefromleft{1-4}pressure`, kPa) about 124
-- times a tire a day on the 61 trucks with sensors (measured 2026-12-01). The raw stream is NOT stored (plan §9):
-- the collector polls the newest reading every five minutes and folds it (`foldTireReadings`, @silvicom/shared)
-- into these two tables, which are all the `tires` playbook reads.
--
-- · tire_pressure_baselines — one row per truck × tire position, overwritten in place each poll: the newest
--   reading, the position's BASELINE (an estimate of its usual pressure from its own healthy readings — dropouts
--   and lows excluded; true cold pressure is not observable from these readings, tirePressure.ts says why), and
--   the short state the fold needs between polls (the current run of low readings, of in-band readings, and of
--   dropouts). Grows with the fleet, not with time.
-- · tire_pressure_episodes — one row per low-pressure episode: opened only on two low readings at least ten
--   minutes apart, never on a reading of 0 / near 0 (a sensor dropout, not a flat), ended when two in-band
--   readings ten minutes apart say the tire is back. `severity` is the band of the newest low reading. A signal
--   table (D-ORC7): the case, if any, is a follow-up; nothing here grows assignee or snooze columns.
--
-- · RLS on, no client policies: the API reads and writes with the service role and filters on org_id.
-- · Both cascade with their truck: the readings mean nothing without it, and no evidence lives here (the
--   playbook's steps keep what it decided, and why).
--
-- ⚠ DEPLOY WINDOW: new tables only, read by nothing before the code that writes them; exempt from the
-- column-then-reader rule. The collector's first poll is 5 minutes after boot, and a poll inside the window
-- fails and is repeated by the next one.
--
-- Rollback: drop both tables (nothing references them; ops runs name an episode by `source_id` text).

create table if not exists public.tire_pressure_baselines (
  org_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  position text not null check (position ~ '^axle[1-6]tirefromleft[1-4]$'),
  -- Null until the first healthy reading; judged against only after `samples` reaches the bootstrap (12).
  baseline_kpa numeric(7, 2) check (baseline_kpa > 0),
  samples integer not null default 0 check (samples >= 0),
  last_kpa numeric(7, 2) check (last_kpa >= 0),
  last_at timestamptz,
  last_healthy_at timestamptz,
  dropout_since timestamptz,
  dropout_count integer not null default 0 check (dropout_count >= 0),
  low_since timestamptz,
  low_count integer not null default 0 check (low_count >= 0),
  low_min_kpa numeric(7, 2) check (low_min_kpa >= 0),
  ok_since timestamptz,
  ok_count integer not null default 0 check (ok_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (org_id, vehicle_id, position),
  check ((low_since is null) = (low_count = 0)),
  check ((ok_since is null) = (ok_count = 0)),
  check ((dropout_since is null) = (dropout_count = 0))
);
alter table public.tire_pressure_baselines enable row level security;
comment on table public.tire_pressure_baselines is
  'ORC-P3 (0720, D-ORC21.2): per truck × tire position, the newest TPMS reading and the position''s baseline (an estimate of its usual pressure from its own healthy readings), overwritten each poll. Service-role only (RLS, no policies).';

create table if not exists public.tire_pressure_episodes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  position text not null check (position ~ '^axle[1-6]tirefromleft[1-4]$'),
  -- The first low reading of the run that opened it, and the newest.
  started_at timestamptz not null,
  last_low_at timestamptz not null,
  ended_at timestamptz,
  min_kpa numeric(7, 2) not null check (min_kpa > 0),
  baseline_kpa numeric(7, 2) not null check (baseline_kpa > 0),
  severity text not null check (severity in ('check_next_stop', 'stop_safe_place', 'do_not_move_call')),
  -- D-ORC21.2: never fewer than two low readings.
  low_count integer not null check (low_count >= 2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (last_low_at >= started_at),
  check (ended_at is null or ended_at >= last_low_at)
);
-- One open episode per tire: the fold's own invariant, held by the database too.
create unique index if not exists tire_pressure_episodes_one_open
  on public.tire_pressure_episodes (org_id, vehicle_id, position) where ended_at is null;
create index if not exists tire_pressure_episodes_org_started_idx on public.tire_pressure_episodes (org_id, started_at desc);
alter table public.tire_pressure_episodes enable row level security;
comment on table public.tire_pressure_episodes is
  'ORC-P3 (0720, D-ORC21.2): one row per truck tire low-pressure episode — two low readings ≥ 10 min apart, dropouts ignored — the tires playbook''s signal. Service-role only (RLS, no policies).';
