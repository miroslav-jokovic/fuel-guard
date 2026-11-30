-- 0673 — Repair shops and what we know about them (REPAIR-SEARCH-PLAN.md RS2a, D-IRS1, D-IRS7, D-IRS11)
--
-- ── TWO TABLES, ONE RULE EACH ─────────────────────────────────────────────────────────────────────
-- `repair_shops` is OUR list of places a broken-down truck can be sent: every FleetPal store that does
-- repairs (RS1), and later shops a dispatcher adds. It holds who the shop is, where it is, and how well
-- we know where it is. `repair_shop_claims` holds what we have been TOLD about a shop, one fact per row,
-- each with its source, when it was observed and when it stops being true. The search ranks on these
-- two and on our own repair history (a reader over FleetPal, RS3) — nothing from a licensed third party
-- is ever written here (D-IRS4).
--
-- ── WHERE A SHOP IS, AND HOW SURE WE ARE (D-IRS11) ──────────────────────────────────────────────────
-- Every coordinate carries its precision and the rung of the location ladder that produced it
-- (`packages/shared/src/roadRepair/locate.ts`, RS2b). Measured 2026-11-30 on the 748 FleetPal stores used
-- for repairs: 243 are placed exactly by chain store number, 188 exactly by an Overture place with the
-- same phone, the rest by the US Census geocoder or the town centre. Spike S3 (1,541 of our own
-- addresses against their known exact point): a Census EXACT match is a median 124 m off, 484 m at the
-- 90th percentile, so it is `approximate`; a NON-EXACT match is 2.3 km off at the 90th, so it is only
-- `city`. The CHECKs make a coordinate without its precision, or a precision without a coordinate,
-- impossible. A staff pin is `exact` and the sync function below never overwrites one.
--
-- ── CLAIMS ARE EVIDENCE, AND EVIDENCE IS APPEND-ONLY ────────────────────────────────────────────────
-- "Called 14 min ago: open, can do brakes" is a statement somebody made at a time. A correction is a
-- new claim with a newer `observed_at`, never an edit — the same rule as `follow_up_actions` (0653) and
-- every evidence table in this product. "Available now" exists only as a staff call result and expires
-- (D-IRS7: the UI never says "open now" from data alone).
--
-- RLS on both with no client policy: the web reads through the API, and the API through the
-- `roadrepair` module (D-ARC3).

create table if not exists public.repair_shops (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.organizations(id) on delete cascade,
  display_name          text not null check (length(btrim(display_name)) > 0),
  -- `chain_store` when the shop is a truck-stop chain's own service centre (placed by store number);
  -- `tow` and `mobile` when the shop says so; `shop` otherwise. A kind is a hint for the search's
  -- "can it move?" filter, never proof of capability — that is a claim.
  kind                  text not null default 'shop' check (kind in ('shop', 'mobile', 'tow', 'chain_store')),
  -- E.164, normalised by the builder. A shop whose number cannot be normalised has none here; the raw
  -- text stays on the FleetPal location it came from.
  phone_e164            text check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  street                text,
  city                  text,
  region                text,
  zip                   text,
  lat                   double precision,
  lng                   double precision,
  location_precision    text check (location_precision in ('exact', 'approximate', 'city')),
  location_source       text check (location_source in (
                          'fuel_station', 'overture_phone', 'census_exact', 'census_non_exact',
                          'city_centre', 'staff')),
  located_at            timestamptz,
  -- The address, normalised, that the builder last sent to the US Census geocoder — whatever came back,
  -- including no match. Measured 2026-11-30 (spike S3): 32 % of our repair addresses do not match, and
  -- without this memo every nightly run would re-send them. A changed address re-geocodes; an unchanged
  -- one never does.
  geocoded_address      text,
  fleetpal_location_id  text,
  overture_id           text,
  fuel_station_id       uuid references public.fuel_stations(id) on delete set null,
  -- When FleetPal archived the store. Kept, not deleted: an archived store is still where old repairs
  -- were done, and the search says "archived in FleetPal" rather than pretending it never existed.
  fleetpal_archived_at  timestamptz,
  preferred             boolean not null default false,
  blocked               boolean not null default false,
  blocked_reason        text,
  -- Null when the builder created the row; the person when a dispatcher added the shop.
  created_by            uuid references auth.users(id),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint repair_shops_location_whole check (
    (lat is null and lng is null and location_precision is null and location_source is null and located_at is null)
    -- `is not null` spelled out: `lat between …` on a null lat is NULL, and a CHECK passes on NULL —
    -- the first version of this constraint let a precision through with no coordinate (caught by the matrix).
    or (lat is not null and lng is not null and lat between -90 and 90 and lng between -180 and 180
        and location_precision is not null and location_source is not null and located_at is not null)
  ),
  constraint repair_shops_source_fits_precision check (
    location_source is null
    or (location_source in ('fuel_station', 'overture_phone', 'staff') and location_precision in ('exact', 'city'))
    or (location_source = 'census_exact' and location_precision = 'approximate')
    or (location_source in ('census_non_exact', 'city_centre') and location_precision = 'city')
  ),
  constraint repair_shops_block_has_reason check (not blocked or length(btrim(coalesce(blocked_reason, ''))) > 0),
  constraint repair_shops_not_both check (not (preferred and blocked))
);

comment on table public.repair_shops is
  'RS2a (REPAIR-SEARCH-PLAN): the shops a broken-down unit can be sent to — FleetPal repair stores and shops staff add. Every coordinate carries its precision and source (D-IRS11); a staff pin is never overwritten. Nothing from a licensed third party is stored here (D-IRS4).';

create unique index if not exists uq_repair_shops_fleetpal_location
  on public.repair_shops (org_id, fleetpal_location_id) where fleetpal_location_id is not null;
create unique index if not exists uq_repair_shops_overture
  on public.repair_shops (org_id, overture_id) where overture_id is not null;
-- The search's first step is a bounding box around the truck (no PostGIS on this database, measured
-- 2026-11-30); a plain btree on (org_id, lat) narrows it and the API filters lng and distance.
create index if not exists idx_repair_shops_org_lat on public.repair_shops (org_id, lat) where lat is not null;

alter table public.repair_shops enable row level security;

create trigger trg_repair_shops_updated before update on public.repair_shops
  for each row execute function set_updated_at();
create trigger trg_repair_shops_org_immutable before update on public.repair_shops
  for each row execute function forbid_org_change();

create table if not exists public.repair_shop_claims (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations(id) on delete cascade,
  -- No cascade from the shop: shops are blocked, never deleted, and evidence outlives its subject.
  shop_id      uuid not null references public.repair_shops(id),
  claim        text not null check (claim in (
                 'exists', 'closed', 'phone_works', 'can_do', 'available_now', 'mobile', 'tow_heavy',
                 'open_24h', 'hazmat_ok', 'reefer_ok', 'pays_efs_check')),
  -- The problem chip a `can_do` is about (`packages/shared/src/roadRepair/chips.ts`, RS6). Required for
  -- `can_do` and meaningless for everything else.
  chip         text,
  value        boolean not null,
  source       text not null check (source in ('call', 'staff', 'repair_feedback')),
  -- What was said, in the recorder's words or the shop's: "said 2 bays free, ETA 1 h". Never text copied
  -- from a third-party listing (D-IRS4).
  note         text check (note is null or length(note) <= 500),
  observed_at  timestamptz not null,
  expires_at   timestamptz,
  -- Null only for a system-recorded claim; a call or staff claim names its person.
  recorded_by  uuid references auth.users(id),
  created_at   timestamptz not null default now(),
  constraint repair_shop_claims_chip_for_can_do check ((claim = 'can_do') = (chip is not null)),
  constraint repair_shop_claims_expiry_after check (expires_at is null or expires_at > observed_at),
  -- "Available now" without an expiry would read as true for ever; the plan's 2-hour window is set by
  -- the writer, the CHECK only refuses the open-ended version.
  constraint repair_shop_claims_available_expires check (claim <> 'available_now' or expires_at is not null),
  constraint repair_shop_claims_person_recorded check (source = 'repair_feedback' or recorded_by is not null)
);

comment on table public.repair_shop_claims is
  'RS2a (REPAIR-SEARCH-PLAN, D-IRS7): append-only facts about a repair shop — one statement per row with its source, when it was observed and when it expires. A correction is a newer claim.';

create index if not exists idx_repair_shop_claims_shop
  on public.repair_shop_claims (org_id, shop_id, claim, observed_at desc);

alter table public.repair_shop_claims enable row level security;

create or replace function public.guard_repair_shop_claims_append_only()
returns trigger language plpgsql as $$
begin
  raise exception 'repair_shop_claims is append-only: a correction is a new claim' using errcode = 'RS001';
end;
$$;

drop trigger if exists trg_repair_shop_claims_append_only on public.repair_shop_claims;
create trigger trg_repair_shop_claims_append_only before update or delete on public.repair_shop_claims
  for each row execute function public.guard_repair_shop_claims_append_only();

-- ── the builder's one door (RS2b) ─────────────────────────────────────────────────────────────────
-- Set-based, keyed on (org_id, fleetpal_location_id), every column in both INSERT and UPDATE (never a
-- partial upsert). Two things it will not do, whatever the payload says:
--   1. **Overwrite a staff pin.** A row whose location came from a person keeps it; the shop's name,
--      phone and address still follow FleetPal.
--   2. **Take the tenant from the payload.** `p_org` is written into every row.
-- `preferred`, `blocked` and `created_by` are a person's and are never touched here.
create or replace function public.sync_repair_shops_from_fleetpal(p_org uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare written int;
begin
  insert into public.repair_shops as t (
    org_id, fleetpal_location_id, display_name, kind, phone_e164, street, city, region, zip,
    lat, lng, location_precision, location_source, located_at, geocoded_address, fuel_station_id,
    overture_id, fleetpal_archived_at
  )
  select p_org, r.fleetpal_location_id, r.display_name, r.kind, r.phone_e164, r.street, r.city,
         r.region, r.zip, r.lat, r.lng, r.location_precision, r.location_source,
         case when r.lat is null then null else now() end,
         r.geocoded_address, r.fuel_station_id, r.overture_id, r.fleetpal_archived_at
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(
           fleetpal_location_id text, display_name text, kind text, phone_e164 text, street text,
           city text, region text, zip text, lat double precision, lng double precision,
           location_precision text, location_source text, geocoded_address text,
           fuel_station_id uuid, overture_id text, fleetpal_archived_at timestamptz)
  on conflict (org_id, fleetpal_location_id) where fleetpal_location_id is not null do update
    set display_name = excluded.display_name,
        kind = excluded.kind,
        phone_e164 = excluded.phone_e164,
        street = excluded.street, city = excluded.city, region = excluded.region, zip = excluded.zip,
        fuel_station_id = excluded.fuel_station_id,
        overture_id = excluded.overture_id,
        fleetpal_archived_at = excluded.fleetpal_archived_at,
        geocoded_address = excluded.geocoded_address,
        lat = case when t.location_source = 'staff' then t.lat else excluded.lat end,
        lng = case when t.location_source = 'staff' then t.lng else excluded.lng end,
        location_precision = case when t.location_source = 'staff' then t.location_precision else excluded.location_precision end,
        located_at = case
          when t.location_source = 'staff' then t.located_at
          when excluded.lat is null then null
          when t.lat is not distinct from excluded.lat and t.lng is not distinct from excluded.lng
               and t.location_source is not distinct from excluded.location_source then t.located_at
          else now() end,
        location_source = case when t.location_source = 'staff' then t.location_source else excluded.location_source end;
  get diagnostics written = row_count;
  return written;
end;
$$;

revoke all on function public.sync_repair_shops_from_fleetpal(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.sync_repair_shops_from_fleetpal(uuid, jsonb) to service_role;

-- A claim's one door: the API records what a person said on a call (RS7). Validated by the CHECKs above;
-- the function exists so the writer is one place the matrix can test and EXECUTE can be fenced.
create or replace function public.record_repair_shop_claims(p_org uuid, p_actor uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare written int; missing int;
begin
  select count(*) into missing
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(shop_id uuid)
   where not exists (select 1 from public.repair_shops s where s.id = r.shop_id and s.org_id = p_org);
  if missing > 0 then
    raise exception 'a claim names a shop outside this organization' using errcode = 'RS002';
  end if;
  insert into public.repair_shop_claims (org_id, shop_id, claim, chip, value, source, note, observed_at, expires_at, recorded_by)
  -- The person is the parameter, like the tenant: a payload cannot name who said something.
  select p_org, r.shop_id, r.claim, r.chip, r.value, r.source, r.note, r.observed_at, r.expires_at, p_actor
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(
           shop_id uuid, claim text, chip text, value boolean, source text, note text,
           observed_at timestamptz, expires_at timestamptz);
  get diagnostics written = row_count;
  return written;
end;
$$;

revoke all on function public.record_repair_shop_claims(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_repair_shop_claims(uuid, uuid, jsonb) to service_role;
