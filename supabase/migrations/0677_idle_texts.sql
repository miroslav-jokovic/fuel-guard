-- Silvicom 360 — 0677 idle texts IT2: the episodes, the texts, and the switch
-- (docs/plans/maintenance/IDLE-TEXTS-PLAN.md D-IT1, D-IT3, D-IT7; owner rulings 2026-11-30)
--
-- A parked truck idling past 20 minutes for no reason texts its driver. The decision is
-- `idleTextDecision` (@silvicom/shared, IT1); these three tables are what the detector (IT3) writes and
-- the Idling tab (IT4) reads.
--
-- · idle_episodes — one row per stop at which a truck's ECU said Idle: keyed on (vehicle, the instant
--   the state turned Idle), so a detector that looks every minute writes one row per stop however many
--   times it looks. Its decision columns are the LATEST answer (what the tab shows); they change while
--   the stop lasts. Ends when the engine leaves Idle, the truck moves, or the data goes stale.
-- · idle_texts — every text decided for an episode: in Watch mode the text that WOULD have gone, in On
--   mode the one that went, with the provider's id or its error. Evidence of what a driver was sent:
--   append-only (UPDATE and DELETE refused), pinned in RETENTION_FORBIDDEN.
-- · idle_text_settings — the switch, one row per org: off | watch | on (D-IT7). No row = watch, so
--   detection runs from the first deploy and nothing is sent until an admin says so.
--
-- · RLS on, no client policies: the API reads and writes with the service role and filters on org_id.
-- · driver_id on both tables is reassigned by merge_driver (mergeDriver.ts DRIVER_REASSIGNMENTS), and
--   `on delete set null` so a removed driver never takes the record of what was sent with it.
--
-- ⚠ DEPLOY WINDOW: new tables only, read by nothing before the code that writes them (IT3, a later
-- merge). Exempt from the column-then-reader rule.
--
-- Rollback: drop the three tables (nothing else references them).

create table if not exists public.idle_episodes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  -- The ECU's own time the state turned Idle (vehicle_positions.engine_state_at).
  idle_since timestamptz not null,
  started_lat double precision not null check (started_lat between -90 and 90),
  started_lng double precision not null check (started_lng between -180 and 180),
  -- Two-letter state from Samsara's formatted location: the recipient's time zones for quiet hours.
  state text check (state ~ '^[A-Z]{2}$'),
  samsara_driver_id text,
  driver_id uuid references public.drivers(id) on delete set null,
  -- The Samsara idle alert incident for the same stop, when one fired (D-IT1: evidence, not the trigger).
  samsara_incident_url text,
  last_checked_at timestamptz not null,
  idle_minutes integer not null default 0 check (idle_minutes >= 0),
  ended_at timestamptz,
  end_reason text check (end_reason in ('engine_off', 'engine_on', 'moved', 'stale')),
  -- The latest decision (D-IT4): `hold_reason` is a key of IDLE_TEXT_HOLDS.
  decision text not null default 'watching' check (decision in ('watching', 'would_text', 'texted', 'held')),
  hold_reason text check (hold_reason ~ '^[a-z_]{2,40}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, vehicle_id, idle_since),
  check ((ended_at is null) = (end_reason is null))
);
create index if not exists idle_episodes_org_open_idx on public.idle_episodes (org_id) where ended_at is null;
create index if not exists idle_episodes_org_since_idx on public.idle_episodes (org_id, idle_since desc);
alter table public.idle_episodes enable row level security;
comment on table public.idle_episodes is
  'IDLE-TEXTS D-IT3 (0677): one row per stop at which a truck idled, with the latest text decision and its reason. Service-role only (RLS, no policies).';

create table if not exists public.idle_texts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  episode_id uuid not null references public.idle_episodes(id) on delete restrict,
  driver_id uuid references public.drivers(id) on delete set null,
  kind text not null check (kind in ('first', 'second', 'evening')),
  -- watch = decided and not sent (Watch mode); sent = the provider accepted it; failed = it refused.
  mode text not null check (mode in ('watch', 'sent', 'failed')),
  -- +1 and ten digits, as driver_text_numbers holds it; null in Watch mode when no consent exists yet.
  phone text check (phone ~ '^\+1[2-9][0-9]{9}$'),
  body text not null check (length(body) between 10 and 320),
  provider_message_id text,
  error text check (length(error) <= 500),
  decided_at timestamptz not null default now(),
  unique (episode_id, kind)
);
create index if not exists idle_texts_org_driver_idx on public.idle_texts (org_id, driver_id, decided_at desc);
alter table public.idle_texts enable row level security;
comment on table public.idle_texts is
  'IDLE-TEXTS D-IT3 (0677): every idle text decided for an episode — would-have-sent (watch), sent, or failed. Append-only evidence of what a driver was sent; RETENTION_FORBIDDEN.';

-- Append-only, with ONE exception: merge_driver_v2 moves `driver_id` from a duplicate to the canonical
-- driver (DRIVER_REASSIGNMENTS). An UPDATE that changes nothing else passes; any other change, and every
-- DELETE, is refused — a correction is a new row (the evidence rule, CLAUDE.md).
create or replace function public.idle_texts_append_only() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and (to_jsonb(new) - 'driver_id') = (to_jsonb(old) - 'driver_id') then
    return new;
  end if;
  raise exception 'idle_texts is append-only evidence: a correction is a new row' using errcode = 'IT001';
end;
$$;
drop trigger if exists idle_texts_append_only on public.idle_texts;
create trigger idle_texts_append_only before update or delete on public.idle_texts
  for each row execute function public.idle_texts_append_only();

create table if not exists public.idle_text_settings (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  mode text not null default 'watch' check (mode in ('off', 'watch', 'on')),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.idle_text_settings enable row level security;
comment on table public.idle_text_settings is
  'IDLE-TEXTS D-IT7 (0677): idle texts off | watch | on, per org. No row = watch. Changed only through the audited settings route.';

-- A trigger function, not callable on its own; stated anyway (supabase/CLAUDE.md, 0412).
revoke all on function public.idle_texts_append_only() from public, anon, authenticated;
