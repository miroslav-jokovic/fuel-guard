-- 0675: the Fuel Costs report filtered by station BRAND, and its fuel per DRIVER.
--
-- ─────────────────────────────────────────────────────────────────────────────────────────────────
-- WHY (2026-11-30)
--
-- The owner asked Ask 360 "which drivers use ONE9 truck stops all the time". It refused: no tool joined
-- a station to a driver. The data could answer — every fill carries its driver and its station, and
-- `fuel_stations.brand` names the chain (43 of the 48 production fills over 90 days whose vendor text
-- starts "ONE9" resolve to brand `one9`; the other 5 are dealer sites of other brands that carry the
-- name). Measured on production the same day: one driver bought 14 of their 27 fills at ONE9, the next
-- highest share was 27% of 11.
--
-- D-AIN4 (docs/plans/architecture/AI-NATIVE-PLATFORM-PLAN.md, Q-AIN8 (a), ruled 2026-11-29) says an
-- assistant figure is a page's figure, so the page grows the view first and the assistant reads it:
--   · `fuel_report_days` gains `p_brands` — the Fuel Costs page's Brand filter. The NETWORK filter is a
--     different question (in / out / unknown against the carrier's list) and cannot name one chain:
--     ONE9 is simply "out", beside Love's and TA.
--   · `fuel_report_drivers` is new — the page's Drivers table: per driver, the fills, gallons and spend
--     that match every filter, and beside them ALL of that driver's fills on the same trucks and days,
--     so "14 of 27" is one row and the share is TypeScript's division (D-FSV6: SQL sums).
--
-- ─────────────────────────────────────────────────────────────────────────────────────────────────
-- THE NEW PARAMETER IS DEFAULTED, AND THE OLD SIGNATURE IS DROPPED IN THIS TRANSACTION
--
-- `create or replace` with an extra parameter would make a SECOND `fuel_report_days` (a different
-- signature), and PostgREST refuses a named-argument call that two functions can satisfy — the trap
-- 0669 documented for `record_assistant_answer`. So the old one is dropped and the new one created in one
-- transaction. The deployed API calls it by name without `p_brands`, which still resolves to exactly
-- one function and means "every brand": migration-first is safe through the deploy window
-- (docs/MIGRATION-DISCIPLINE.md), and the reader of `p_brands` ships in a later merge.
--
-- Tractor AND reefer rows stay in `fuel_report_days` as before. The Drivers table counts TRACTOR fuel
-- only, as the page's figures do ("Tractor fuel only"): a reefer top-up at the same stop is the same
-- visit, and counting it would make a driver who pulls a reefer look twice as loyal to a brand.
--
-- Drivers are grouped by `fuel_spend_lines.driver` (the driver's full name), the column every reader of
-- that function has. A fill with no driver on it is one row with a null name, shown as such, never
-- dropped: dropping it would make the column total disagree with the page's spend.
--
-- SCOPE: as 0405 — `security invoker`, `p_org` LAST and defaulted, org scope inside `fuel_spend_lines`.

drop function if exists fuel_report_days(date, date, text[], uuid[], text[], uuid[], text[], uuid);

create function fuel_report_days(
  p_from date,
  p_to date,
  -- D-FSV2: the carrier's network brands, passed in. NO DEFAULT — see 0405's header.
  p_in_network_brands text[],
  p_vehicles uuid[] default null,
  p_states text[] default null,
  p_sites uuid[] default null,
  -- Any of 'in', 'out', 'unknown'; null = all three.
  p_network text[] default null,
  -- 0674: station brands as `fuel_stations.brand` spells them; null = every brand. A fill with no
  -- station has no brand, so a brand filter never matches it (as a site filter never does).
  p_brands text[] default null,
  -- LAST, DEFAULTED (0258).
  p_org uuid default null
)
returns table (
  day date,
  network text,
  tank text,
  fills int,
  gallons numeric,
  spend numeric,
  retail_fills int,
  retail_gallons numeric,
  retail_spend numeric,
  retail numeric,
  contract_fills int,
  contract_gallons numeric,
  contract_spend numeric,
  contract numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  with lines as (
    select l.*,
      case
        when l.brand is null then 'unknown'
        when l.brand = any (p_in_network_brands) then 'in'
        else 'out'
      end as network
    from fuel_spend_lines(p_from, p_to, p_vehicles, p_org) l
  )
  select
    l.tran_date                                                              as day,
    l.network,
    l.tank,
    count(*)::int                                                            as fills,
    coalesce(sum(l.gallons), 0)                                              as gallons,
    coalesce(sum(l.net_amount), 0)                                           as spend,
    (count(*) filter (where l.retail_amount is not null))::int               as retail_fills,
    coalesce(sum(l.gallons)    filter (where l.retail_amount is not null), 0) as retail_gallons,
    coalesce(sum(l.net_amount) filter (where l.retail_amount is not null), 0) as retail_spend,
    coalesce(sum(l.retail_amount), 0)                                        as retail,
    (count(*) filter (where l.contract_amount is not null))::int             as contract_fills,
    coalesce(sum(l.gallons)    filter (where l.contract_amount is not null), 0) as contract_gallons,
    coalesce(sum(l.net_amount) filter (where l.contract_amount is not null), 0) as contract_spend,
    coalesce(sum(l.contract_amount), 0)                                      as contract
  from lines l
  -- The fill's own state, which an unknown-station fill carries too. A site or brand filter can never
  -- match an unknown-station fill: it has no station to name.
  where (p_states  is null or l.state = any (p_states))
    and (p_sites   is null or l.station_id = any (p_sites))
    and (p_network is null or l.network = any (p_network))
    and (p_brands  is null or l.brand = any (p_brands))
  group by l.tran_date, l.network, l.tank
  order by l.tran_date, array_position(array['in', 'out', 'unknown'], l.network), l.tank;
$$;

revoke all on function fuel_report_days(date, date, text[], uuid[], text[], uuid[], text[], text[], uuid) from public;
grant execute on function fuel_report_days(date, date, text[], uuid[], text[], uuid[], text[], text[], uuid) to authenticated, service_role;

-- ── the report's fuel per driver ────────────────────────────────────────────────────────────────
-- Same filters as `fuel_report_days`, same order of arguments. `fills`/`gallons`/`spend` are the
-- driver's TRACTOR fills that match every filter; `all_fills` is the same driver's tractor fills on the
-- same trucks and days at ANY station — the denominator of "14 of 27". Only drivers with at least one
-- matching fill are returned: the table answers "who buys here", not "who drove".
create function fuel_report_drivers(
  p_from date,
  p_to date,
  p_in_network_brands text[],
  p_vehicles uuid[] default null,
  p_states text[] default null,
  p_sites uuid[] default null,
  p_network text[] default null,
  p_brands text[] default null,
  p_org uuid default null
)
returns table (
  driver text,
  fills int,
  gallons numeric,
  spend numeric,
  all_fills int
)
language sql
stable
security invoker
set search_path = public
as $$
  with lines as (
    select l.*,
      case
        when l.brand is null then 'unknown'
        when l.brand = any (p_in_network_brands) then 'in'
        else 'out'
      end as network
    from fuel_spend_lines(p_from, p_to, p_vehicles, p_org) l
    where l.tank = 'tractor'
  ),
  marked as (
    select l.*,
      (p_states  is null or l.state = any (p_states))
      and (p_sites   is null or l.station_id = any (p_sites))
      and (p_network is null or l.network = any (p_network))
      and (p_brands  is null or l.brand = any (p_brands)) as matches
    from lines l
  )
  select
    m.driver,
    (count(*) filter (where m.matches))::int                      as fills,
    coalesce(sum(m.gallons)    filter (where m.matches), 0)      as gallons,
    coalesce(sum(m.net_amount) filter (where m.matches), 0)      as spend,
    count(*)::int                                                 as all_fills
  from marked m
  group by m.driver
  having count(*) filter (where m.matches) > 0
  order by count(*) filter (where m.matches) desc, coalesce(sum(m.net_amount) filter (where m.matches), 0) desc, m.driver nulls last;
$$;

revoke all on function fuel_report_drivers(date, date, text[], uuid[], text[], uuid[], text[], text[], uuid) from public;
grant execute on function fuel_report_drivers(date, date, text[], uuid[], text[], uuid[], text[], text[], uuid) to authenticated, service_role;
