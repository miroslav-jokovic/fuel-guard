-- 0674 — "Used before near here": the repairs done at a set of FleetPal stores (REPAIR-SEARCH-PLAN.md RS3, D-IRS3)
--
-- raw-access-waiver: a `fleetpal` read over its own staging tables (purchase orders, work orders, jobs, units),
-- called only through `fleetpal`'s exported `readRepairsAtLocations`; nothing outside the module reads them.
--
-- ── WHY A FUNCTION, AND WHY IT STORES NOTHING ─────────────────────────────────────────────────────
-- The breakdown search shows, for each of our shops near a truck, what that store has fixed for us: "Brakes
-- ×3, last Oct · came back once · median $640". The plan's rule is that this is DERIVED, never copied
-- (D-IRS3): FleetPal is the record, and a second table of "repair facts" would be a copy with a delay fuse.
-- So it is one read over the four staging tables, in one round trip, for the handful of stores near one
-- truck — measured 2026-11-30, the tables are small (4,499 purchase orders, 5,990 work orders, 14,722 jobs).
--
-- ── WHO DID THE WORK: THE PURCHASE ORDER, NOT THE SERVICE HISTORY ─────────────────────────────────────
-- Measured 2026-11-30: `fleetpal_service_history.vendor_fleetpal_id` names a vendor on 33 jobs a week in
-- September and on NONE in November — the shop stopped recording it there. The purchase order still names
-- the store (`vendor_location_fleetpal_id`, all 797 used since March resolve, 0672). So a repair belongs to
-- a store when a WORK_ORDER purchase order at that store points at it.
--
-- ── WHAT "CAME BACK" NEEDS, AND WHAT IT LEAVES TO THE CALLER ─────────────────────────────────────────
-- A repair "came back" when the same unit had the same SYSTEM worked on again within 30 days, at any
-- vendor or our own shop. A job's `component` is a FleetPal id; its VMRS code (and so its system) is
-- resolved live and cached by `fleetpal/vmrs.ts` — codes may be stored, descriptions never (D-FP8) — and
-- that mapping lives in TypeScript. So this function returns, for each repair, the components of the
-- unit's OTHER completed work orders in the following 30 days, and the caller decides which are the same
-- system. The 30 days is a parameter so the rule lives in one place (`packages/shared/src/roadRepair`).
--
-- Money is the store's invoices on that work order (`total_invoices`, filled on 1,206 of 1,234 repair
-- purchase orders since March), falling back to the ordered items — what we paid THAT store, not the
-- whole work order, which can include our own shop's labour.

-- The search asks by store; without this every call scans the purchase orders.
create index if not exists idx_fleetpal_purchase_orders_org_vendor_location
  on public.fleetpal_purchase_orders (org_id, vendor_location_fleetpal_id)
  where vendor_location_fleetpal_id is not null;

create or replace function public.fleetpal_repairs_at_locations(
  p_org            uuid,
  p_location_ids   text[],
  p_since          timestamptz,
  p_comeback_days  integer
)
returns table (
  vendor_location_id  text,
  work_order_id       text,
  reference_number    text,
  unit_fleetpal_id    text,
  vehicle_id          uuid,
  trailer_id          uuid,
  completed           timestamptz,
  amount              numeric,
  component_ids       text[],
  later_component_ids text[]
)
language sql stable security definer set search_path = '' as $$
  with repairs as (
    select po.vendor_location_fleetpal_id as loc,
           w.fleetpal_id                  as wo,
           w.reference_number,
           w.unit_fleetpal_id,
           w.completed,
           sum(coalesce(po.total_invoices, po.total_items)) as amount
      from public.fleetpal_purchase_orders po
      join public.fleetpal_work_orders w
        on w.org_id = po.org_id and w.fleetpal_id = po.work_order_fleetpal_id
     where po.org_id = p_org
       and po.vendor_location_fleetpal_id = any (p_location_ids)
       and po.work_order_fleetpal_id is not null
       and w.completed is not null
       and w.completed >= p_since
     group by 1, 2, 3, 4, 5
  )
  select r.loc,
         r.wo,
         r.reference_number,
         r.unit_fleetpal_id,
         u.vehicle_id,
         u.trailer_id,
         r.completed,
         r.amount,
         coalesce((select array_agg(distinct j.component order by j.component)
                     from public.fleetpal_jobs j
                    where j.org_id = p_org and j.work_order_fleetpal_id = r.wo and j.component is not null), '{}'),
         coalesce((select array_agg(distinct j.component order by j.component)
                     from public.fleetpal_work_orders later
                     join public.fleetpal_jobs j
                       on j.org_id = later.org_id and j.work_order_fleetpal_id = later.fleetpal_id
                    where later.org_id = p_org
                      and later.unit_fleetpal_id = r.unit_fleetpal_id
                      and later.fleetpal_id <> r.wo
                      and later.completed > r.completed
                      and later.completed <= r.completed + make_interval(days => p_comeback_days)
                      and j.component is not null), '{}')
    from repairs r
    left join public.fleetpal_units u
      on u.org_id = p_org and u.fleetpal_id = r.unit_fleetpal_id
   order by r.loc, r.completed desc;
$$;

revoke all on function public.fleetpal_repairs_at_locations(uuid, text[], timestamptz, integer) from public, anon, authenticated;
grant execute on function public.fleetpal_repairs_at_locations(uuid, text[], timestamptz, integer) to service_role;
