-- RW-S1a (REPAIR-SEARCH-PLAN RS4, D-IRS10; REPAIR-WORKER-PLAN RW-S1): Overture's open map layer of US truck repair,
-- tow and tire places, and US localities, loaded one monthly release at a time.
--
-- A monthly GitHub Action (.github/workflows/overture-places.yml, scripts/overture/extract.sql) extracts the places
-- and localities of one Overture release and publishes them as gzip CSV assets of the public release
-- `overture-<release>`. The worker (apps/api/src/modules/overture/) loads a newer release through the four functions
-- below. Owner: module `overture`, a new collector (docs/ARCHITECTURE.md D-ARC3); raw layer, GLOBAL — open data,
-- the same for every carrier, no org_id, like `fuel_stations` and `geocode_cache`.
--
-- Why a release table and not "replace the rows":
--   · A failed or half-finished load must never leave the search reading a half table (§5.3). The rows of a release
--     are staged under their own `release` key while the current release keeps serving; one call then moves
--     current → previous and loading → current, inside one transaction.
--   · The previous release is kept until the next one loads (§4 retention), so a bad release can be judged against
--     the one before it. The release before the previous is deleted at the flip.
--   · A load is complete only when the staged counts equal the counts the extract wrote (the workflow's manifest).
--     Anything else is refused at the flip (OV003) and the current release keeps serving.
--
-- raw-access-waiver: the four functions are the `overture` collector's own load doors over its own raw tables,
-- called only from apps/api/src/modules/overture/ — no other module's code reaches these tables through them.
--
-- Functions (service role only; anon and authenticated cannot execute):
--   overture_begin_release(p_release, p_places, p_localities)  start (or restart) loading a release
--   overture_stage_places(p_release, p_rows jsonb)               add up to one batch of places; a repeat is a no-op
--   overture_stage_localities(p_release, p_rows jsonb)           the same for localities
--   overture_finish_release(p_release)                           check the counts, then flip
-- Error codes:
--   OV001  the release is already loaded (current or previous)
--   OV002  the release is not loading (begin it first)
--   OV003  the staged counts differ from the extract's counts — nothing flipped
--
-- RLS on, no client policies: nothing outside the service role reads or writes these tables.
--
-- ⚠ DEPLOY WINDOW: new tables and new functions, read and called by nothing before the loader's later merge;
-- exempt from the column-then-reader rule (docs/MIGRATION-DISCIPLINE.md).
--
-- Rollback: drop the three tables and four functions (nothing references them).

create table if not exists public.overture_releases (
  -- Overture's own release name, e.g. 2026-11-18.0.
  release text primary key check (release ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}\.[0-9]+$'),
  state text not null check (state in ('loading', 'current', 'previous')),
  places_expected integer not null check (places_expected >= 0),
  localities_expected integer not null check (localities_expected >= 0),
  places_loaded integer check (places_loaded >= 0),
  localities_loaded integer check (localities_loaded >= 0),
  started_at timestamptz not null default now(),
  loaded_at timestamptz,
  -- A release that serves (or served) is a finished load, with its counts.
  check (state = 'loading' or (loaded_at is not null and places_loaded is not null and localities_loaded is not null))
);
-- At most one release in each state: one loading, one current, one previous.
create unique index if not exists uq_overture_releases_state on public.overture_releases (state);
alter table public.overture_releases enable row level security;
comment on table public.overture_releases is
  'RW-S1a (REPAIR-SEARCH RS4): which Overture release is loading, current and previous, with its counts. Global, service-role only (RLS, no policies).';

create table if not exists public.overture_places (
  release text not null references public.overture_releases (release) on delete cascade,
  overture_id text not null check (length(overture_id) between 1 and 64),
  category text not null check (category in (
    'truck_repair', 'trailer_repair', 'towing_service', 'tire_dealer_and_repair',
    'truck_dealer', 'roadside_assistance', 'truck_stop'
  )),
  name text not null check (length(name) between 1 and 300),
  -- Digits of the place's first phone (Overture stores E.164); the location ladder matches on it (§5.2 rungs 2–3).
  phone_digits text check (phone_digits ~ '^[0-9]{7,15}$'),
  street text check (length(street) <= 300),
  city text check (length(city) <= 120),
  -- Two-letter state, as repair_shops.region holds it.
  region text check (region ~ '^[A-Z]{2}$'),
  zip text check (zip ~ '^[0-9]{5}$'),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  confidence real check (confidence between 0 and 1),
  operating_status text check (operating_status in ('open', 'permanently_closed', 'temporarily_closed')),
  -- The contributing datasets (sources[].dataset), for attribution and for judging a place.
  sources text[] not null default '{}',
  primary key (release, overture_id)
);
-- The search's bounding box (§6.6): latitude first, inside one release.
create index if not exists idx_overture_places_box on public.overture_places (release, lat, lng);
create index if not exists idx_overture_places_phone on public.overture_places (release, phone_digits)
  where phone_digits is not null;
alter table public.overture_places enable row level security;
comment on table public.overture_places is
  'RW-S1a (REPAIR-SEARCH RS4): Overture US truck repair, trailer repair, tow, tire, truck dealer, roadside assistance and truck stop places, per release. Open data (CDLA-Permissive-2.0 / Apache-2.0 / CC0-1.0). Global, service-role only.';

create table if not exists public.overture_localities (
  release text not null references public.overture_releases (release) on delete cascade,
  overture_id text not null check (length(overture_id) between 1 and 64),
  name text not null check (length(name) between 1 and 200),
  region text check (region ~ '^[A-Z]{2}$'),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  primary key (release, overture_id)
);
-- The location ladder's rung 5 finds a city centre by state and name.
create index if not exists idx_overture_localities_name on public.overture_localities (release, region, lower(name));
alter table public.overture_localities enable row level security;
comment on table public.overture_localities is
  'RW-S1a (REPAIR-SEARCH RS4): Overture US localities (label points), per release — the city centre of the location ladder (§5.2 rung 5). Global, service-role only.';

-- ── begin: start, or restart, loading one release ────────────────────────────────────────────────────
-- A release already loading (the same one after a crash, or an older attempt) is dropped with its rows first, so
-- a restart never mixes two attempts. A release that already serves is refused: loading it again would delete
-- what the search reads.
create or replace function public.overture_begin_release(p_release text, p_places integer, p_localities integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.overture_releases where release = p_release and state <> 'loading') then
    raise exception 'Overture release % is already loaded', p_release using errcode = 'OV001';
  end if;
  delete from public.overture_releases where state = 'loading';
  insert into public.overture_releases (release, state, places_expected, localities_expected)
  values (p_release, 'loading', p_places, p_localities);
end;
$$;

-- ── stage: one batch of rows into the loading release ────────────────────────────────────────────────
-- Keyed on (release, overture_id), so a batch sent twice (a retry after a timeout) adds nothing the second time.
create or replace function public.overture_stage_places(p_release text, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare written int;
begin
  if not exists (select 1 from public.overture_releases where release = p_release and state = 'loading') then
    raise exception 'Overture release % is not loading', p_release using errcode = 'OV002';
  end if;
  insert into public.overture_places (
    release, overture_id, category, name, phone_digits, street, city, region, zip, lat, lng, confidence,
    operating_status, sources
  )
  select p_release, r.overture_id, r.category, r.name, r.phone_digits, r.street, r.city, r.region, r.zip,
         r.lat, r.lng, r.confidence, r.operating_status, coalesce(r.sources, '{}')
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(
           overture_id text, category text, name text, phone_digits text, street text, city text, region text,
           zip text, lat double precision, lng double precision, confidence real, operating_status text,
           sources text[])
  on conflict (release, overture_id) do nothing;
  get diagnostics written = row_count;
  return written;
end;
$$;

create or replace function public.overture_stage_localities(p_release text, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare written int;
begin
  if not exists (select 1 from public.overture_releases where release = p_release and state = 'loading') then
    raise exception 'Overture release % is not loading', p_release using errcode = 'OV002';
  end if;
  insert into public.overture_localities (release, overture_id, name, region, lat, lng)
  select p_release, r.overture_id, r.name, r.region, r.lat, r.lng
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(
           overture_id text, name text, region text, lat double precision, lng double precision)
  on conflict (release, overture_id) do nothing;
  get diagnostics written = row_count;
  return written;
end;
$$;

-- ── finish: check the counts, then flip ──────────────────────────────────────────────────────────────
-- In order, inside this one call: the release before the previous is deleted (its rows cascade), the current
-- becomes the previous, the loading release becomes current. The unique index on state holds at every step.
create or replace function public.overture_finish_release(p_release text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  rel public.overture_releases;
  n_places int;
  n_localities int;
  dropped text;
begin
  select * into rel from public.overture_releases where release = p_release and state = 'loading' for update;
  if not found then
    raise exception 'Overture release % is not loading', p_release using errcode = 'OV002';
  end if;
  select count(*) into n_places from public.overture_places where release = p_release;
  select count(*) into n_localities from public.overture_localities where release = p_release;
  if n_places <> rel.places_expected or n_localities <> rel.localities_expected then
    raise exception 'Overture release %: staged % places and % localities, the extract has % and %',
      p_release, n_places, n_localities, rel.places_expected, rel.localities_expected using errcode = 'OV003';
  end if;
  delete from public.overture_releases where state = 'previous' returning release into dropped;
  update public.overture_releases set state = 'previous' where state = 'current';
  update public.overture_releases
     set state = 'current', loaded_at = now(), places_loaded = n_places, localities_loaded = n_localities
   where release = p_release;
  return jsonb_build_object('release', p_release, 'places', n_places, 'localities', n_localities, 'dropped', dropped);
end;
$$;

revoke all on function public.overture_begin_release(text, integer, integer) from public, anon, authenticated;
revoke all on function public.overture_stage_places(text, jsonb) from public, anon, authenticated;
revoke all on function public.overture_stage_localities(text, jsonb) from public, anon, authenticated;
revoke all on function public.overture_finish_release(text) from public, anon, authenticated;
grant execute on function public.overture_begin_release(text, integer, integer) to service_role;
grant execute on function public.overture_stage_places(text, jsonb) to service_role;
grant execute on function public.overture_stage_localities(text, jsonb) to service_role;
grant execute on function public.overture_finish_release(text) to service_role;
