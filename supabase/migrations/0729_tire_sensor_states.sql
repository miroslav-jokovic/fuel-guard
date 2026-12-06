-- Silvicom 360 — 0729 ORC-T1 v2 (T1-5): what the tire data contract keeps between polls
-- (docs/plans/architecture/orchestrator-log/2026-12-06-ORC-T1-v2-plan.md §2; the contract is
-- packages/shared/src/samsara/tireSignal.ts + tireFrame.ts, merged in #3106).
--
-- Three tables, all the TPMS collector's (module `samsara`, D-ARC3), written by `tireStateStore.ts`:
--
-- · tire_sensor_states — one row per truck × tire position: the contract's fold state (`TireSensorState`: the
--   tire's own temperature slope, its seven daily corrected medians, today's histogram, the newest readings and
--   the dropout / flat counters), overwritten each poll. Kept as one jsonb document validated by the contract's
--   schema on read: the fold owns the shape, and a shape change must not cost a migration and a deploy window.
--   A sensor that starts reporting gets its row on its first reading (plan §1 rule 1: discovered, never listed).
-- · tire_truck_states — one row per truck: the pressure ENCODING (absolute | gauge | unknown) with the evidence
--   it came from (tire_check > observed_flat > same_model > none, plan §1 rule 3), the truck's newest barometer,
--   its recent position swaps and each position's usual temperature excess (hot wheel, a Shadow fact).
--   `unknown` ⇔ `none` is a CHECK: an encoding is never stored without the evidence that set it.
-- · tire_signal_episodes — one row per signal episode (flat, air_loss, slow_leak, dead_sensor, hot_wheel) on one
--   tire, or on a swapped PAIR (plan §1 rule 5). The tire playbooks' signal (D-ORC7) from T1-8 on.
--
-- The 0720 tables (tire_pressure_baselines, tire_pressure_episodes) stay: the old fold keeps running beside the
-- new one until the playbook v2 that reads these is released, then retires a release later (plan T1-6).
--
-- · RLS on, no client policies: the API reads and writes with the service role and filters on org_id.
-- · Each cascades with its truck: readings mean nothing without it, and no evidence lives here (the playbook's
--   steps keep what decided and why). Trailers are not here: they send no per-tire pressure today (ATIS lamp
--   only); a retrofit that does will get its own trailer-keyed table, never a nullable second key here.
--
-- ⚠ DEPLOY WINDOW: new tables only, read by nothing before code writes them; exempt from the column-then-reader
-- rule (docs/MIGRATION-DISCIPLINE.md). The writer is called only from T1-6, a later merge.
--
-- Rollback: drop the three tables (nothing references them; ops runs name an episode by `source_id` text).

create table if not exists public.tire_sensor_states (
  org_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  position text not null check (position ~ '^axle[1-6]tirefromleft[1-4]$'),
  -- The contract's TireSensorState; `{}` never stays (the first fold writes a whole state).
  state jsonb not null default '{}'::jsonb check (jsonb_typeof(state) = 'object'),
  first_seen_at timestamptz,
  last_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (org_id, vehicle_id, position)
);
alter table public.tire_sensor_states enable row level security;
comment on table public.tire_sensor_states is
  'ORC-T1 v2 (0729): per truck × tire position, the tire data contract''s fold state (own temperature slope, 7 daily corrected medians, counters), overwritten each poll. Service-role only (RLS, no policies).';

create table if not exists public.tire_truck_states (
  org_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  encoding text not null default 'unknown' check (encoding in ('absolute', 'gauge', 'unknown')),
  encoding_source text not null default 'none' check (encoding_source in ('tire_check', 'observed_flat', 'same_model', 'none')),
  -- When the strongest evidence was recorded; null for `none`.
  encoding_proven_at timestamptz,
  baro_kpa numeric(6, 2) check (baro_kpa > 0),
  baro_at timestamptz,
  -- `{"<posA>|<posB>": "<last swap ISO time>"}` — tireFrame.activeSwaps reads it.
  swaps jsonb not null default '{}'::jsonb check (jsonb_typeof(swaps) = 'object'),
  -- `{"<position>": <°C>}` — each position's usual temperature over its truck's other tires.
  usual_excess jsonb not null default '{}'::jsonb check (jsonb_typeof(usual_excess) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (org_id, vehicle_id),
  check ((encoding = 'unknown') = (encoding_source = 'none')),
  check ((encoding_source = 'none') = (encoding_proven_at is null))
);
alter table public.tire_truck_states enable row level security;
comment on table public.tire_truck_states is
  'ORC-T1 v2 (0729): per truck, the TPMS pressure encoding with its evidence, the newest barometer, recent position swaps and usual temperature excess. Service-role only (RLS, no policies).';

create table if not exists public.tire_signal_episodes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  -- One position, or a swapped pair (sorted), e.g. {axle3tirefromleft1,axle3tirefromleft3}.
  positions text[] not null check (
    array_to_string(positions, ',') ~ '^axle[1-6]tirefromleft[1-4](,axle[1-6]tirefromleft[1-4])?$'
  ),
  kind text not null check (kind in ('flat', 'air_loss', 'slow_leak', 'dead_sensor', 'hot_wheel')),
  started_at timestamptz not null,
  last_at timestamptz not null,
  ended_at timestamptz,
  -- The episode's worst value in its kind's unit (air loss: fraction; slow leak: kPa a day; hot wheel: °C over
  -- usual; flat: lowest kPa reported); null for dead_sensor.
  peak numeric(9, 4),
  -- The facts at the worst moment (encoding, readiness, common-mode check), for the replay and the run.
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default now(),
  check (last_at >= started_at),
  check (ended_at is null or ended_at >= started_at)
);
alter table public.tire_signal_episodes enable row level security;
-- One open episode per tire (or pair) and kind: the collector updates it by id, never opens a second.
create unique index if not exists tire_signal_episodes_open_uq
  on public.tire_signal_episodes (org_id, vehicle_id, kind, positions) where ended_at is null;
create index if not exists tire_signal_episodes_org_recent_idx
  on public.tire_signal_episodes (org_id, started_at desc);
comment on table public.tire_signal_episodes is
  'ORC-T1 v2 (0729): tire signal episodes (flat, air_loss, slow_leak, dead_sensor, hot_wheel) on one tire or a swapped pair — the tire playbooks'' signal from T1-8. Service-role only (RLS, no policies).';
