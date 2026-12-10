-- 0763 — Adopt an Overture place into an org's repair shops (REPAIR-SEARCH-PLAN §7.4–§7.5; lane S, MAIN's audit ruling
-- Q3 of 2026-12-09, number reserved for lane S).
--
-- The repair search ranks two kinds of row: our own `repair_shops` (FleetPal stores, shops staff add) and Overture's
-- open-map places (0739), which belong to no org. Everything an org RECORDS about a shop names a `repair_shops` id:
-- a call's claims (`repair_shop_claims.shop_id`, 0673) and the shop a breakdown is sent to (`breakdowns.chosen_shop_id`,
-- 0681). So a place that is only on the open map cannot be called about, nor chosen, until it is in the org's list.
-- This door puts it there, once:
--
--   adopt_overture_place(org, actor, overture_id) → { id, created }
--
--   · Idempotent per (org, overture_id): 0673's `uq_repair_shops_overture` holds one row, and a second adoption, or a
--     race between two, returns that row (`created: false`).
--   · The place must be in the SERVING release (state 'current'). A place from an old release, or an id nobody loaded,
--     is refused (RS003): the org keeps only what the open map says now.
--   · It copies the place's name, phone, address and point, and records where the point came from
--     (`location_source = 'overture_place'`, precision `exact`; a new value, below). It copies nothing else:
--     Overture's confidence and status stay on the open-map row, which the search reads fresh each release.
--   · Its kind follows the place's category, as the search reads it (`rank.ts` `placeKind`): towing_service → tow,
--     roadside_assistance → mobile, every other category → shop.
--   · Its phone is the place's digits as E.164 (10 digits → +1…, 11 starting 1 → +…, anything else none), the same
--     reading as `placePhoneE164` (shared `roadRepair/dedupe.ts`).
--   · `created_by` is the person (`p_actor`), or null when a policy adopts (the road worker choosing an open-map
--     candidate, RW-R4), as 0673 lets a builder-made row carry no person.
--
-- Licence (D-IRS4): Overture is open data (CDLA-Permissive 2.0 / ODbL by source; 0739's header), which an org may keep.
-- No HERE, Google or TruckDown content exists in the database to be copied.
--
-- A FleetPal store that is the same shop as the place (same phone within 300 m) is not merged here: the search
-- already shows them as one row (§6.5), and a person who adopts the open-map twin of a store we use has two rows the
-- search still shows as one. Linking a store to its place is the builder's job (`overture_id` on the FleetPal row).
--
-- ── WHY A CHANGED CHECK IS SAFE IN ONE MERGE ────────────────────────────────────────────────────────────────────────
-- `location_source` gains 'overture_place'. Only this function writes it, and it ships in the same migration; no API
-- code reads or writes the value until the next merge (`lint:migration-ordering`). The API side (the adopt route, and
-- `ShopRecord.locationSource` / `CandidateFact.source` learning the value) follows once this is on staging.
--
-- raw-access-waiver: the function READS the serving release of overture_places / overture_releases (the `overture`
-- collector's raw layer, 0739) to copy one place into roadrepair's repair_shops. Both modules are lane S's; the read is
-- the same one `overture`'s exported `readOverturePlacesNear` makes for the search, one row by its id.
--
-- Service role only, like every roadrepair door.

alter table public.repair_shops drop constraint if exists repair_shops_location_source_check;
alter table public.repair_shops add constraint repair_shops_location_source_check check (location_source in (
  'fuel_station', 'overture_phone', 'overture_place', 'census_exact', 'census_non_exact', 'city_centre', 'staff'));

alter table public.repair_shops drop constraint if exists repair_shops_source_fits_precision;
alter table public.repair_shops add constraint repair_shops_source_fits_precision check (
  location_source is null
  or (location_source in ('fuel_station', 'overture_phone', 'staff') and location_precision in ('exact', 'city'))
  or (location_source = 'overture_place' and location_precision = 'exact')
  or (location_source = 'census_exact' and location_precision = 'approximate')
  or (location_source in ('census_non_exact', 'city_centre') and location_precision = 'city')
);

create or replace function public.adopt_overture_place(p_org uuid, p_actor uuid, p_overture_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  existing uuid;
  adopted uuid;
  p record;
begin
  if p_org is null or p_overture_id is null or length(btrim(p_overture_id)) = 0 then
    raise exception 'missing_value: an org and an Overture id are required' using errcode = 'RS004';
  end if;

  select id into existing from public.repair_shops where org_id = p_org and overture_id = p_overture_id;
  if existing is not null then
    return jsonb_build_object('id', existing, 'created', false);
  end if;

  select op.* into p
    from public.overture_places op
    join public.overture_releases r on r.release = op.release and r.state = 'current'
   where op.overture_id = p_overture_id;
  if not found then
    raise exception 'not_found: % is not in the serving Overture release', p_overture_id using errcode = 'RS003';
  end if;

  insert into public.repair_shops (
    org_id, display_name, kind, phone_e164, street, city, region, zip,
    lat, lng, location_precision, location_source, located_at, overture_id, created_by
  ) values (
    p_org,
    p.name,
    case p.category when 'towing_service' then 'tow' when 'roadside_assistance' then 'mobile' else 'shop' end,
    case
      when p.phone_digits ~ '^[2-9][0-9]{9}$' then '+1' || p.phone_digits
      when p.phone_digits ~ '^1[2-9][0-9]{9}$' then '+' || p.phone_digits
      else null
    end,
    p.street, p.city, p.region, p.zip,
    p.lat, p.lng, 'exact', 'overture_place', now(), p.overture_id, p_actor
  )
  on conflict (org_id, overture_id) where overture_id is not null do nothing
  returning id into adopted;

  if adopted is null then
    -- Another caller adopted it between our read and our insert: theirs is the row.
    select id into adopted from public.repair_shops where org_id = p_org and overture_id = p_overture_id;
    return jsonb_build_object('id', adopted, 'created', false);
  end if;
  return jsonb_build_object('id', adopted, 'created', true);
end;
$$;

revoke all on function public.adopt_overture_place(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.adopt_overture_place(uuid, uuid, text) to service_role;

comment on function public.adopt_overture_place(uuid, uuid, text) is
  '0763 (REPAIR-SEARCH §7.4): put a serving-release Overture place into one org''s repair_shops, once, so a call''s claims and a breakdown''s chosen shop can name it. Idempotent per (org, overture_id); RS003 when the place is not in the current release.';
