-- RW-R5 (REPAIR-WORKER-PLAN; MAIN's board orders-v 15 and v16, rulings D-RW80–D-RW82, 2026-12-11): the road worker's
-- closing loop — a case closes when its repair is done, reopens when the driver says it is not, and a repeat soon
-- after names the case before it. One lane-R migration for all of RW-R5 (orders-v 15).
--
-- ── WHY THREE NEW DOORS ──────────────────────────────────────────────────────────────────────────────────────
-- 0681's `act_on_breakdown` is the person's door and refuses a null actor (BD004). A policy's acts get their own,
-- narrower doors, as 0740 (open), 0753 (issue), 0762 (close not_needed) and 0772 (shop, driver) did; each limit
-- below is a ruling. Every door names its policy (`breakdown_events_policy_shape`, 0740) and never a person.
--
-- ── 1. close_breakdown_on_completed_order_as_policy(org, policy, run, id, version, repair_work_order) ────────
-- RW-R5 slice 1: a 360 work order linked to the case reaches `completed` (0737: `in_fleetpal → completed`, recorded by
-- lane W/F) → the case closes `repaired_in_shop`. Only when ALL hold:
--   • the run is this org's and the policy is shaped `policy:<playbook>` (`breakdown_issue_check_run`, 0753);
--   • the case is at the version the run decided on, and took no detector signal after the run started (BD002,
--     0772's `breakdown_policy_assert_no_newer_signal`): a new lamp while in the shop is a new question;
--   • the case went to a shop — `shop_chosen`, `driver_sent` or `in_repair` (BD003): an open case has no shop's
--     order to finish, and a closed one is done;
--   • the order is THIS org's order for THIS case (`repair_work_orders.breakdown_id`, BD001 otherwise — an order
--     completed for another case closes nothing, the orders-v 15 test);
--   • the order is `completed` (BD003): approved, in FleetPal or billed is not done.
-- The row change is a person's close (0681: status, version + 1, `close_reason`, `closed_at` in one statement, so
-- `breakdowns_closed_whole` holds). The `closed` event carries 0681's `reason` plus `run_id` and the order.
-- No new close reason: `repaired_in_shop` is 0681's own.
--
-- ── 2. reopen_breakdown_as_policy(org, policy, run, id, version, why) ─────────────────────────────────────────
-- RW-R5 slice 2: 24 hours after a repair close the driver is asked once "fixed?" (consent + pilot, D-RW65); a "no"
-- reopens the case. The run is the check-back's. Only when ALL hold:
--   • the run and policy as above; the case at the version the run read (BD002) — a person's act since is theirs;
--   • the case is closed AS REPAIRED — `repaired_in_shop` or `repaired_on_road` (BD003). A `not_needed`,
--     `duplicate` or `towed_in` close was no repair the driver could find unfixed;
--   • the unit has no other case open (BD003): 0681 keeps one open case per unit (`uq_breakdowns_open_*`). A new
--     case opened since is where the problem now lives — the check-back's "no" goes to a person, never a second
--     open case;
--   • a reason is given, at most 400 characters (BD004): the desk reads why a closed case came back.
-- `closed → open`, `close_reason`/`closed_at`/`closed_by` cleared (so `breakdowns_closed_whole` holds), version + 1.
-- `chosen_shop_id` stays — history, and 0681 only demands it on `shop_chosen`/`driver_sent`. The `reopened` event
-- carries the run, the reason, and the close it undid.
--
-- ── 3. link_breakdown_repeat_as_policy(org, policy, id, prior, system) ────────────────────────────────────────
-- RW-R5 slice 3 (D-RW81): a new signal on the same unit within 30 days of a repair close opens a NEW case LINKED to
-- the closed one, never a reopen — on the same VMRS system (`packages/shared`'s one table, tire → `017`) or, for a
-- signal the table does not map, on the same unit alone (`p_system` null). The detector opens the case (0740) and
-- then names the case before it here; a detector is no run, so the policy's shape is checked and no run is asked.
-- Only when ALL hold:
--   • both cases are this org's (BD001) and the same unit (BD003);
--   • the prior case is closed as repaired (as door 2) within the last 30 days (BD003) — orders-v 15's window;
--   • the new case is not closed (BD003);
--   • `p_system` is null or a VMRS system code, three digits (BD004).
-- Idempotent per (case, prior): a retried detector answers `linked: false` and writes nothing. No status change and
-- no version move: the case's own run reads its events every cycle, and a version move here would refuse a decision
-- taken on the case the detector just opened (BD002) for no new fact.
--
-- ── THE DEPLOY WINDOW (MIGRATION-DISCIPLINE.md) ──────────────────────────────────────────────────────────────
-- New functions and one widened CHECK (two new event kinds), no column: old code never calls the functions or writes
-- the kinds, and reads event kinds as text (`readBreakdown`), so a row of a new kind is safe to read in the window.
-- The callers (the repairs runtime's slice 1–3 executors, the detector's link) merge after this is on staging.
--
-- Rollback: delete `reopened` / `repeat_of` events, re-run 0772's `breakdown_events_kind_check`, and
--   drop function public.close_breakdown_on_completed_order_as_policy(uuid, text, uuid, uuid, integer, uuid);
--   drop function public.reopen_breakdown_as_policy(uuid, text, uuid, uuid, integer, text);
--   drop function public.link_breakdown_repeat_as_policy(uuid, text, uuid, uuid, text);
-- A reopened case stays open (a person closes it); a policy close reads as any close.

alter table public.breakdown_events
  drop constraint if exists breakdown_events_kind_check,
  add constraint breakdown_events_kind_check check (kind in (
    'opened', 'located', 'described', 'searched', 'called', 'chosen', 'sent_to_driver', 'linked_work_order', 'note',
    'closed', 'signal', 'issue_proposed', 'issue_approved', 'issue_recorded', 'linked_repair_work_order',
    'reopened', 'repeat_of'));

-- ── 1 ──────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.close_breakdown_on_completed_order_as_policy(
  p_org uuid, p_policy text, p_run uuid, p_id uuid, p_version integer, p_repair_work_order uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
  v_order_status text;
begin
  perform public.breakdown_issue_check_run(p_org, p_policy, p_run);
  r := public.breakdown_issue_lock(p_org, p_id, p_version);
  perform public.breakdown_policy_assert_no_newer_signal(p_org, p_id, p_run);
  if r.status not in ('shop_chosen', 'driver_sent', 'in_repair') then
    raise exception 'invalid_action: a policy closes on a finished order only a case that went to a shop (it is %)', r.status using errcode = 'BD003';
  end if;
  select status into v_order_status from public.repair_work_orders
   where id = p_repair_work_order and org_id = p_org and breakdown_id = p_id;
  if not found then
    raise exception 'not_found: work order % is not this organization''s order for breakdown %', p_repair_work_order, p_id using errcode = 'BD001';
  end if;
  if v_order_status <> 'completed' then
    raise exception 'invalid_action: work order % is % — not completed', p_repair_work_order, v_order_status using errcode = 'BD003';
  end if;

  update public.breakdowns
     set status = 'closed', version = version + 1, close_reason = 'repaired_in_shop', closed_at = now()
   where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, p_id, 'closed', r.status, 'closed',
          jsonb_build_object('reason', 'repaired_in_shop', 'run_id', p_run, 'repair_work_order_id', p_repair_work_order), p_policy);
  return jsonb_build_object('id', p_id, 'status', 'closed', 'version', r.version + 1, 'closeReason', 'repaired_in_shop');
end;
$$;

-- ── 2 ──────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.reopen_breakdown_as_policy(
  p_org uuid, p_policy text, p_run uuid, p_id uuid, p_version integer, p_why text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
  v_why text := nullif(btrim(coalesce(p_why, '')), '');
begin
  perform public.breakdown_issue_check_run(p_org, p_policy, p_run);
  r := public.breakdown_issue_lock(p_org, p_id, p_version);
  if r.status <> 'closed' or r.close_reason not in ('repaired_in_shop', 'repaired_on_road') then
    raise exception 'invalid_action: a policy reopens only a case closed as repaired (it is %, %)', r.status, coalesce(r.close_reason, '-') using errcode = 'BD003';
  end if;
  if v_why is null or length(v_why) > 400 then
    raise exception 'missing_value: a policy''s reason for reopening is required, at most 400 characters' using errcode = 'BD004';
  end if;
  if exists (select 1 from public.breakdowns b
              where b.org_id = p_org and b.id <> p_id and b.status <> 'closed'
                and ((r.vehicle_id is not null and b.vehicle_id = r.vehicle_id) or (r.trailer_id is not null and b.trailer_id = r.trailer_id))) then
    raise exception 'invalid_action: the unit of breakdown % has another case open; a person decides', p_id using errcode = 'BD003';
  end if;

  update public.breakdowns
     set status = 'open', version = version + 1, close_reason = null, closed_at = null, closed_by = null
   where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, p_id, 'reopened', 'closed', 'open',
          jsonb_build_object('run_id', p_run, 'why', v_why, 'undid', r.close_reason), p_policy);
  return jsonb_build_object('id', p_id, 'status', 'open', 'version', r.version + 1);
end;
$$;

-- ── 3 ──────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.link_breakdown_repeat_as_policy(
  p_org uuid, p_policy text, p_id uuid, p_prior uuid, p_system text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
  p public.breakdowns%rowtype;
begin
  if p_policy is null or p_policy !~ '^policy:[a-z][a-z0-9_]*$' then
    raise exception 'missing_value: a repeat is linked by a policy shaped policy:<playbook>' using errcode = 'BD004';
  end if;
  if p_system is not null and p_system !~ '^[0-9]{3}$' then
    raise exception 'missing_value: a VMRS system is three digits (got %)', p_system using errcode = 'BD004';
  end if;
  select * into r from public.breakdowns where id = p_id and org_id = p_org for update;
  if not found then
    raise exception 'not_found: breakdown % does not exist in org %', p_id, p_org using errcode = 'BD001';
  end if;
  select * into p from public.breakdowns where id = p_prior and org_id = p_org;
  if not found then
    raise exception 'not_found: breakdown % does not exist in org %', p_prior, p_org using errcode = 'BD001';
  end if;
  if r.status = 'closed' then
    raise exception 'invalid_action: breakdown % is closed', p_id using errcode = 'BD003';
  end if;
  if r.unit_kind <> p.unit_kind or r.vehicle_id is distinct from p.vehicle_id or r.trailer_id is distinct from p.trailer_id then
    raise exception 'invalid_action: breakdowns % and % are not the same unit', p_id, p_prior using errcode = 'BD003';
  end if;
  if p.status <> 'closed' or p.close_reason not in ('repaired_in_shop', 'repaired_on_road') or p.closed_at < now() - interval '30 days' then
    raise exception 'invalid_action: breakdown % is not a repair closed in the last 30 days', p_prior using errcode = 'BD003';
  end if;
  if exists (select 1 from public.breakdown_events where org_id = p_org and breakdown_id = p_id and kind = 'repeat_of'
               and payload->>'prior_breakdown_id' = p_prior::text) then
    return jsonb_build_object('id', p_id, 'linked', false);
  end if;

  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, p_id, 'repeat_of', r.status, r.status,
          jsonb_strip_nulls(jsonb_build_object('prior_breakdown_id', p_prior, 'vmrs_system', p_system)), p_policy);
  return jsonb_build_object('id', p_id, 'linked', true);
end;
$$;

revoke all on function public.close_breakdown_on_completed_order_as_policy(uuid, text, uuid, uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.close_breakdown_on_completed_order_as_policy(uuid, text, uuid, uuid, integer, uuid) to service_role;
revoke all on function public.reopen_breakdown_as_policy(uuid, text, uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.reopen_breakdown_as_policy(uuid, text, uuid, uuid, integer, text) to service_role;
revoke all on function public.link_breakdown_repeat_as_policy(uuid, text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.link_breakdown_repeat_as_policy(uuid, text, uuid, uuid, text) to service_role;

comment on function public.close_breakdown_on_completed_order_as_policy(uuid, text, uuid, uuid, integer, uuid) is
  '0774 (RW-R5 slice 1): the road worker closes a case repaired_in_shop once a 360 order drafted for THIS case is completed — only a case that went to a shop, at the version its run read, with no newer signal.';
comment on function public.reopen_breakdown_as_policy(uuid, text, uuid, uuid, integer, text) is
  '0774 (RW-R5 slice 2): the driver''s "not fixed" reopens a case closed as repaired — at the version its run read, with a reason, only while the unit has no other case open.';
comment on function public.link_breakdown_repeat_as_policy(uuid, text, uuid, uuid, text) is
  '0774 (RW-R5 slice 3, D-RW81): a detector names the repair closed in the last 30 days that a new case on the same unit repeats (same VMRS system, or null when unmapped). Never reopens; no status or version change; once per pair.';
