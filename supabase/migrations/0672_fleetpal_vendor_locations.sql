-- 0672 — FleetPal vendor LOCATIONS, staged (REPAIR-SEARCH-PLAN.md RS1, D-IRS1, D-IRS3)
--
-- ── WHY A SECOND VENDOR LIST ──────────────────────────────────────────────────────────────────────
-- `fleetpal_vendors` (0349) is the business — "Love's". A purchase order names the STORE that did
-- the work in `vendor_location` — "Love's 0595 Gulfport" — and that id lives in a different list,
-- `/v1/vendor-locations`, which nothing staged until now. That is why 0351's bridge matched 0 of
-- 4,416 purchase orders to a staged vendor: it was comparing ids from two different lists.
--
-- Measured 2026-11-30 on the live account: 2,795 locations; the 797 used on a purchase order since
-- 2026-03-01 ALL resolve here. Love's 230 used stores, TA Petro 117, Pilot 43. The breakdown search's
-- "used before near here" (D-IRS3) is a reader over this table joined to purchase orders, work orders
-- and jobs; nothing about a repair is copied out of FleetPal.
--
-- ── CONTACT DATA IS KEPT, FOR REPAIR LOCATIONS ONLY (owner, 2026-11-30, Q-IRS3 → D-IRS1) ────────
-- 0349 dropped every supplier's phone and street on purpose: a repair REPORT never calls anybody.
-- The breakdown search does — "call this shop" is the feature — so the owner ruled that a repair
-- shop's business phone, street and website are ours to hold. The ruling is narrow and the schema
-- holds it to that: a location that supplies only parts keeps its name and town, and the CHECK below
-- refuses a phone, street or website on it. The staging function blanks them before the CHECK ever
-- sees them, so a parts-only store never fails a sweep; the CHECK is what stops a later hand-written
-- insert from widening the ruling quietly. Email is not kept for anyone: nothing in the plan emails a
-- shop.
--
-- raw-access-waiver: this migration CREATES the fleetpal raw staging table it names, and its staging
-- function is the collector's own writer (the `fleetpal` module calls it); nothing outside the module reads it.
--
-- ── SHAPE, THE SAME AS EVERY 0349 STAGING TABLE ───────────────────────────────────────────────────
-- Raw layer of the `fleetpal` collector (D-ARC1). Deny-all RLS with no client policy: the web reads
-- through the API, and the API through `fleetpal`'s exported readers. No foreign key to
-- `fleetpal_vendors`: the sweep pages each resource on its own, so a location can arrive before its
-- vendor, and a foreign key would turn that ordinary case into a failed sweep (0349's header).

create table if not exists fleetpal_vendor_locations (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references organizations(id) on delete cascade,
  fleetpal_id        text not null check (length(btrim(fleetpal_id)) > 0),
  -- The `/v1/vendors` id this store belongs to. Text, not a foreign key — see the header.
  vendor_fleetpal_id text,
  -- Unique per company in FleetPal, compared case-insensitively. Chains put the store number here,
  -- which is how a Love's or Pilot store is placed on the map from `fuel_stations` (RS2).
  name               text,
  -- What the location supplies: REPAIR_SERVICES, PARTS_SUPPLY, or both. Kept as sent; a member we
  -- have not seen stays rather than failing the row (FLEETPAL_VENDOR_LOCATION_KINDS).
  kinds              text[] not null default '{}',
  phone              text,
  address            text,
  address_2          text,
  website            text,
  city               text,
  state              text,
  zip_code           text,
  country            text,
  -- When FleetPal archived the store, null while it is active.
  archived_at        timestamptz,
  vendor_created_at  timestamptz,
  vendor_updated_at  timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint fleetpal_vendor_locations_org_location_key unique (org_id, fleetpal_id),
  -- D-IRS1, held by the schema: contact data only on a store that does repairs.
  constraint fleetpal_vendor_locations_contact_only_for_repair check (
    'REPAIR_SERVICES' = any (kinds)
    or (phone is null and address is null and address_2 is null and website is null)
  )
);

comment on table fleetpal_vendor_locations is
  'FleetPal vendor locations — one row per STORE (RS1, D-IRS3). A purchase order''s vendor_location points here. Phone, street and website are kept only for stores that do repairs (owner ruling Q-IRS3 / D-IRS1, 2026-11-30); email is never kept.';

create index if not exists idx_fleetpal_vendor_locations_org_vendor
  on fleetpal_vendor_locations (org_id, vendor_fleetpal_id);

alter table fleetpal_vendor_locations enable row level security;

create trigger trg_fleetpal_vendor_locations_updated before update on fleetpal_vendor_locations
  for each row execute function set_updated_at();
create trigger trg_fleetpal_vendor_locations_org_immutable before update on fleetpal_vendor_locations
  for each row execute function forbid_org_change();

-- ── the ingest, set-based (0349's three properties: idempotent, never partial, tenant from the
--    parameter) ──────────────────────────────────────────────────────────────────────────────────
-- Every column is in both the INSERT and the DO UPDATE, so a re-staged store never meets a NOT NULL
-- against a half-built tuple (`lint:upserts`). Contact fields are blanked here for a parts-only store,
-- which is what keeps the CHECK from failing a sweep when FleetPal holds a parts supplier's phone.
create or replace function public.stage_fleetpal_vendor_locations(p_org uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare written int;
begin
  insert into public.fleetpal_vendor_locations as t (
    org_id, fleetpal_id, vendor_fleetpal_id, name, kinds, phone, address, address_2, website,
    city, state, zip_code, country, archived_at, vendor_created_at, vendor_updated_at
  )
  select p_org, r.fleetpal_id, r.vendor_fleetpal_id, r.name, coalesce(r.kinds, '{}'),
         case when 'REPAIR_SERVICES' = any (coalesce(r.kinds, '{}')) then nullif(btrim(r.phone), '') end,
         case when 'REPAIR_SERVICES' = any (coalesce(r.kinds, '{}')) then nullif(btrim(r.address), '') end,
         case when 'REPAIR_SERVICES' = any (coalesce(r.kinds, '{}')) then nullif(btrim(r.address_2), '') end,
         case when 'REPAIR_SERVICES' = any (coalesce(r.kinds, '{}')) then nullif(btrim(r.website), '') end,
         nullif(btrim(r.city), ''), nullif(btrim(r.state), ''), nullif(btrim(r.zip_code), ''),
         nullif(btrim(r.country), ''), r.archived_at, r.vendor_created_at, r.vendor_updated_at
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(
           fleetpal_id text, vendor_fleetpal_id text, name text, kinds text[], phone text,
           address text, address_2 text, website text, city text, state text, zip_code text,
           country text, archived_at timestamptz, vendor_created_at timestamptz,
           vendor_updated_at timestamptz)
  on conflict (org_id, fleetpal_id) do update
    set vendor_fleetpal_id = excluded.vendor_fleetpal_id, name = excluded.name,
        kinds = excluded.kinds, phone = excluded.phone, address = excluded.address,
        address_2 = excluded.address_2, website = excluded.website, city = excluded.city,
        state = excluded.state, zip_code = excluded.zip_code, country = excluded.country,
        archived_at = excluded.archived_at, vendor_created_at = excluded.vendor_created_at,
        vendor_updated_at = excluded.vendor_updated_at, updated_at = now();
  get diagnostics written = row_count;
  return written;
end;
$$;

-- EXECUTE is granted to PUBLIC by default; without this a browser holding the anon key could write a
-- carrier's vendor list through PostgREST, straight past the deny-all table (0349's revoke block).
revoke all on function public.stage_fleetpal_vendor_locations(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.stage_fleetpal_vendor_locations(uuid, jsonb) to service_role;
