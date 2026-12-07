-- Overture's US repair, tow and tire places, and US localities, for one release (REPAIR-SEARCH-PLAN RS4, D-IRS10).
--
-- Run by .github/workflows/overture-places.yml with the DuckDB CLI; `__RELEASE__` is replaced with the release name
-- (e.g. 2026-11-18.0) before the run. It writes two gzip CSVs into the working directory, which the workflow
-- publishes as assets of the GitHub release `overture-<release>`, and the worker loads into `overture_places` and
-- `overture_localities` (apps/api/src/modules/overture/).
--
-- Every field read here was checked against the live 2026-11-18.0 schema on 2026-12-07
-- (docs/plans/architecture/orchestrator-log/2026-12-07-RW-S1a-overture.md §2):
--   · The category is `taxonomy.primary`. The `categories` column the 2026-11-30 research read no longer exists;
--     `basic_category` is a coarser parent (`automotive_service`, `vehicle_dealer`, …) and is not used.
--   · Only the PRIMARY category selects a place. A place whose repair category is only an alternate is left out
--     (490 in the research's IL/IN box), so the counts stay those REPAIR-SEARCH §1.4 measured.
--   · Phones: the first phone's digits, as Overture gives them. 2026-11-18.0 is E.164 throughout (84,686 of 86,127 are
--     eleven digits starting 1); 2026-10-21.0 had 10,803 ten-digit numbers with no country code. Digits are kept as
--     served; the matcher compares through the shared phone helper, never here.
--   · `addresses[1].region` is `US-XX`; the two-letter state is kept, as `repair_shops.region` holds it.
--   · Localities are `divisions/type=division` rows with subtype `locality` and country `US`; their geometry is a
--     POINT (the label point), which is the "city centre" the location ladder's rung 5 uses.
--   · `sources[].dataset` names the contributing dataset; its licence is CDLA-Permissive-2.0, Apache-2.0 (Foursquare)
--     or CC0-1.0 (AllThePlaces) — the release notes carry the attribution for all three.

install httpfs;
load httpfs;
install spatial;
load spatial;
set s3_region = 'us-west-2';

copy (
  select
    id as overture_id,
    taxonomy.primary as category,
    names.primary as name,
    nullif(regexp_replace(coalesce(phones[1], ''), '[^0-9]', '', 'g'), '') as phone_digits,
    addresses[1].freeform as street,
    addresses[1].locality as city,
    -- `US-XX` (or a bare `XX`) becomes the two-letter state; anything else is null, never guessed. Release
    -- 2026-10-21.0 carried 15 full names ('Pennsylvania', 'Ok') here, which the table's CHECK would refuse.
    case when regexp_matches(coalesce(addresses[1].region, ''), '^(US-)?[A-Z]{2}$') then right(addresses[1].region, 2) end as region,
    nullif(regexp_extract(coalesce(addresses[1].postcode, ''), '^([0-9]{5})', 1), '') as zip,
    round(st_y(geometry), 6) as lat,
    round(st_x(geometry), 6) as lng,
    round(confidence, 4) as confidence,
    operating_status,
    array_to_string(list_distinct([s.dataset for s in coalesce(sources, [])]), '|') as sources
  from read_parquet('s3://overturemaps-us-west-2/release/__RELEASE__/theme=places/type=place/*')
  where taxonomy.primary in (
          'truck_repair', 'trailer_repair', 'towing_service', 'tire_dealer_and_repair',
          'truck_dealer', 'roadside_assistance', 'truck_stop'
        )
    and addresses[1].country = 'US'
    and names.primary is not null
  order by id
) to 'overture-us-repair-__RELEASE__.csv.gz' (format csv, header true, compression gzip);

copy (
  select
    id as overture_id,
    names.primary as name,
    case when regexp_matches(coalesce(region, ''), '^(US-)?[A-Z]{2}$') then right(region, 2) end as region,
    round(st_y(geometry), 6) as lat,
    round(st_x(geometry), 6) as lng
  from read_parquet('s3://overturemaps-us-west-2/release/__RELEASE__/theme=divisions/type=division/*')
  where subtype = 'locality'
    and country = 'US'
    and names.primary is not null
    and st_geometrytype(geometry) = 'POINT'
  order by id
) to 'overture-us-localities-__RELEASE__.csv.gz' (format csv, header true, compression gzip);
