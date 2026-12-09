-- Fold the 54 zero-padded Pilot stations into the real stations they duplicate.
--
-- WHAT THEY ARE. Until 2026-11-10 Pilot's daily "Better Of" price file printed low site numbers
-- zero-padded (`001` … `097`). The registry did not know those spellings, because Pilot's locations
-- export files the same sites as `1` … `97` with exact coordinates, so the price ingest geocoded each
-- one to its city centre and inserted a second station: `pilot / 031 / geocoded_city` beside
-- `pilot / 31 / exact_export`, same store, same state. From 2026-11-11 the file prints `31`, the price
-- lands on the real station, and the duplicate keeps nothing but a price history that stops on 11-10.
--
-- WHY IT MATTERS. The Truck Stops page lists every active station, so each duplicate showed as an
-- unpriced (estimated) stop beside its correctly priced twin — 54 of the rows the owner reported as
-- "prices not filled in" on 2026-12-09. The EFS fill matcher (`stationMatch.ts`) also tries the raw
-- store number first, so 1,418 fills printed `031` were pinned to the duplicate's city-centre point
-- instead of the real station, splitting one store's spend in two.
--
-- WHAT THIS DOES, measured on production 2026-12-09: 54 duplicates, each with exactly one twin whose
-- store number is its own with the zeros stripped, always in the same state; 4,212 price rows and
-- 1,418 fills on the duplicates; no price row clashes with one the twin already has. Every row that
-- points at a duplicate is moved to its twin, then the duplicate is deleted. A price row that WOULD
-- clash (none today) is left on the duplicate and goes with it: the twin's own row for that day is
-- the one from the current file. The match is narrow on purpose — Pilot family, zero-padded, placed
-- by the price ingest, twin in the same state — so on a database without these rows (staging, a
-- fresh build) it does nothing.
--
-- The ingest now matches a site by its number with the zeros stripped (`pilotSiteKey`), so a backfill
-- of a pre-11-11 file finds the real station and cannot recreate a duplicate.

-- raw-access-waiver: a one-off data move that repoints rows from a deleted duplicate station to its
-- twin; it reads no owner's data across a module line, it only rewrites a station id the FK names.

create temporary table zero_padded_pilot_twins as
select g.id as dup_id, r.id as twin_id
from fuel_stations g
join fuel_stations r
  on r.id <> g.id
 and r.brand in ('pilot', 'flying_j', 'one9')
 and r.store_number = ltrim(g.store_number, '0')
 and r.state is not distinct from g.state
where g.brand in ('pilot', 'flying_j', 'one9')
  and g.store_number ~ '^0+[0-9]'
  and g.coord_source = 'geocoded_city'
  and g.source = 'pilot_email';

-- A duplicate with more than one candidate twin is not folded: guessing between them is worse than
-- leaving the duplicate where it is.
delete from zero_padded_pilot_twins t
where (select count(*) from zero_padded_pilot_twins u where u.dup_id = t.dup_id) > 1;

update fuel_prices p
set station_id = t.twin_id
from zero_padded_pilot_twins t
where p.station_id = t.dup_id
  and not exists (
    select 1 from fuel_prices q
    where q.station_id = t.twin_id
      and q.org_id = p.org_id
      and q.source = p.source
      and q.product = p.product
      and q.observed_at = p.observed_at
  );

update fuel_transactions f set station_id = t.twin_id
from zero_padded_pilot_twins t where f.station_id = t.dup_id;

update fuel_statement_lines l set station_id = t.twin_id
from zero_padded_pilot_twins t where l.station_id = t.dup_id;

update fuel_exceptions e set station_id = t.twin_id
from zero_padded_pilot_twins t where e.station_id = t.dup_id;

update repair_shops s set fuel_station_id = t.twin_id
from zero_padded_pilot_twins t where s.fuel_station_id = t.dup_id;

-- `fuel_prices_posted` cascades with the station; the duplicates never had a posted quote (0 rows).
delete from fuel_stations s
using zero_padded_pilot_twins t
where s.id = t.dup_id;

-- Dropped by hand rather than `on commit drop`: the runner may apply statements outside one transaction.
drop table zero_padded_pilot_twins;
