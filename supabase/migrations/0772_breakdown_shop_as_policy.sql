-- RW-R4 (REPAIR-WORKER-PLAN; MAIN's board orders-v 10, rulings D-RW75–D-RW78, 2026-12-10): the road worker's two
-- acts on a `shop_now` case — choosing a shop, and, after a person approved the 360 work order, sending the driver.
--
-- ── WHY TWO NEW DOORS ────────────────────────────────────────────────────────────────────────────────────────
-- 0681's `act_on_breakdown` is the person's door and refuses a null actor (BD004). A policy's acts get their own doors,
-- narrower than a person's, as 0740 (open), 0753 (issue) and 0762 (close) did; each limit below is a ruling.
--
-- ── 1. choose_breakdown_shop_as_policy(org, policy, run, id, version, shop, why) ─────────────────────────────
-- `open → shop_chosen`, with `chosen_shop_id` set — the same row change as a person's `chosen`. Only when ALL hold:
--   • the run is this org's and the policy is shaped `policy:<playbook>` (`breakdown_issue_check_run`, 0753);
--   • the case is at the version the run decided on, and took no detector signal after the run started (BD002) —
--     0762's rule: a signal moves `updated_at`, never `version`, so the version alone would act on an older answer;
--   • the case is `open` (BD003). A policy never re-chooses: a chosen shop is a person's choice or the worker's own
--     earlier one, and either way a person now owns what happens next (D-ORC8);
--   • no PERSON has searched for or called a shop on it (BD003): a person is already choosing (D-ORC8). A note, a
--     location or a description does not block — the driver's report and the office's details are what the worker
--     decides from;
--   • the shop is this org's `repair_shops` row (BD001), not blocked and not archived in FleetPal (BD003), and has a
--     FleetPal store (BD004, D-RW77): the 360 draft is written for a FleetPal vendor location, and adopting a place
--     as a store is a person's act (0763).
-- `why` (optional, ≤ 400 characters) is the worker's one-sentence reason, kept on the `chosen` event.
--
-- ── 2. send_breakdown_driver_as_policy(org, policy, run, id, version) ────────────────────────────────────────
-- `shop_chosen → driver_sent`, the same row change as a person's `sent_to_driver`. The driver goes only after a
-- person approved the work order (D-RW24, D-RW78), so the door checks it rather than trusting the caller:
--   • run, policy and version as above (BD001/BD004/BD002);
--   • the case is `shop_chosen` (BD003): not sent yet, not in repair, not closed;
--   • a 360 work order drafted for THIS case (`repair_work_orders.breakdown_id`) is approved — `approved`,
--     `in_fleetpal` or `completed` (BD003 otherwise: nothing approved, nothing sent);
--   • that order is at the case's chosen shop: its `fleetpal_vendor_location_id` is the chosen shop's FleetPal store
--     (BD003 otherwise). The approver may edit the store before approving; then the case's choice is stale, and a
--     person sends the driver to the store they approved — the worker never sends a driver to a shop nobody approved.
-- The message itself is the runner's `messaging.notify_driver` (consent, texting hours, never while driving, pilot
-- vehicles, D-RW65); this door records the case's move. The `sent_to_driver` event carries the run and the order.
--
-- `chosen`'s and `sent_to_driver`'s events name the policy and no person (`breakdown_events_policy_shape`, 0740);
-- 0681's kinds already include both.
--
-- ── 3. link_breakdown_repair_work_order(org, actor, id, repair_work_order) — a PERSON's act ────────────────
-- (BLACK Q8 (a), board orders-v 11.) When a person approves a 360 work order drafted for a case, lane W's approve
-- route records it on the case: event `linked_repair_work_order`, naming the order. It is how the worker learns of
-- the approval — the case's version moves, so a new `repairs` run starts and may send the driver through door 2.
-- 0681's `linked_work_order` does not fit: it needs FleetPal's work-order id (the order is not in FleetPal at
-- approval) and moves the case to `in_repair`, which it is not. This act:
--   • names a person (BD004 without one) — approving is a person's act (D-RW24);
--   • takes no version: it records a fact that happened elsewhere, not a decision on the case, so a concurrent act
--     must not make the approval go unrecorded; the row is locked while it writes;
--   • names an order of this org drafted for THIS case (BD001 otherwise);
--   • refuses a closed case (BD003) — nothing left to send a driver for;
--   • changes no status and stores no FleetPal id; it moves `version`, which is what starts the run;
--   • is idempotent: the same order linked again (a retried approve) answers `linked: false` and writes nothing.
-- The kind CHECK gains `linked_repair_work_order`. Old code reads event kinds as text (`readBreakdown` casts), so a
-- row of the new kind is safe for it to read in the deploy window.
--
-- ── THE DEPLOY WINDOW (MIGRATION-DISCIPLINE.md) ──────────────────────────────────────────────────────────────
-- New functions and one widened CHECK (a new event kind), no column: old code never calls the functions and never
-- writes the kind. Their callers (the repairs runtime's `shop_now` executors; lane W's approve route through
-- `linkRepairWorkOrder`) merge after this is on staging.
--
-- Rollback: delete any `linked_repair_work_order` events, re-run 0753's `breakdown_events_kind_check`, and
--   drop function public.link_breakdown_repair_work_order(uuid, uuid, uuid, uuid);
--   drop function public.breakdown_policy_assert_no_newer_signal(uuid, uuid, uuid);
--   drop function public.choose_breakdown_shop_as_policy(uuid, text, uuid, uuid, integer, uuid, text);
--   drop function public.send_breakdown_driver_as_policy(uuid, text, uuid, uuid, integer);
-- Rows they wrote are ordinary `chosen` / `sent_to_driver` events with a policy; a person's later act reads them as any.

alter table public.breakdown_events
  drop constraint if exists breakdown_events_kind_check,
  add constraint breakdown_events_kind_check check (kind in (
    'opened', 'located', 'described', 'searched', 'called', 'chosen', 'sent_to_driver',
    'linked_work_order', 'note', 'closed', 'signal',
    'issue_proposed', 'issue_approved', 'issue_recorded',
    'linked_repair_work_order'));

-- 0762's check, shared by both doors: no detector signal reached the case after the run started.
create or replace function public.breakdown_policy_assert_no_newer_signal(p_org uuid, p_id uuid, p_run uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if exists (select 1 from public.breakdown_events e
              where e.org_id = p_org and e.breakdown_id = p_id and e.kind = 'signal'
                and e.created_at > (select created_at from public.ops_playbook_runs where id = p_run and org_id = p_org)) then
    raise exception 'conflict: breakdown % took a new signal after run % started', p_id, p_run using errcode = 'BD002';
  end if;
end;
$$;
revoke all on function public.breakdown_policy_assert_no_newer_signal(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public.choose_breakdown_shop_as_policy(
  p_org uuid, p_policy text, p_run uuid, p_id uuid, p_version integer, p_shop uuid, p_why text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
  s public.repair_shops%rowtype;
  v_why text := nullif(btrim(coalesce(p_why, '')), '');
begin
  perform public.breakdown_issue_check_run(p_org, p_policy, p_run);
  r := public.breakdown_issue_lock(p_org, p_id, p_version);
  perform public.breakdown_policy_assert_no_newer_signal(p_org, p_id, p_run);
  if r.status <> 'open' then
    raise exception 'invalid_action: a policy chooses a shop only on an open case (it is %)', r.status using errcode = 'BD003';
  end if;
  if exists (select 1 from public.breakdown_events
              where org_id = p_org and breakdown_id = p_id and actor_id is not null and kind in ('searched', 'called')) then
    raise exception 'invalid_action: a person is choosing a shop for breakdown %', p_id using errcode = 'BD003';
  end if;
  select * into s from public.repair_shops where id = p_shop and org_id = p_org;
  if not found then
    raise exception 'not_found: shop % is not in organization %', p_shop, p_org using errcode = 'BD001';
  end if;
  if s.blocked or s.fleetpal_archived_at is not null then
    raise exception 'invalid_action: shop % is blocked or archived in FleetPal', p_shop using errcode = 'BD003';
  end if;
  if s.fleetpal_location_id is null then
    raise exception 'missing_value: shop % has no FleetPal store; a person adopts it first', p_shop using errcode = 'BD004';
  end if;
  if v_why is not null and length(v_why) > 400 then
    raise exception 'missing_value: a policy''s reason for its choice is at most 400 characters' using errcode = 'BD004';
  end if;

  update public.breakdowns set status = 'shop_chosen', chosen_shop_id = p_shop, version = version + 1 where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, p_id, 'chosen', r.status, 'shop_chosen',
          jsonb_strip_nulls(jsonb_build_object('shop_id', p_shop, 'run_id', p_run, 'why', v_why)), p_policy);
  return jsonb_build_object('id', p_id, 'status', 'shop_chosen', 'version', r.version + 1);
end;
$$;

create or replace function public.send_breakdown_driver_as_policy(
  p_org uuid, p_policy text, p_run uuid, p_id uuid, p_version integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
  v_store text;
  v_order uuid;
begin
  perform public.breakdown_issue_check_run(p_org, p_policy, p_run);
  r := public.breakdown_issue_lock(p_org, p_id, p_version);
  if r.status <> 'shop_chosen' then
    raise exception 'invalid_action: a policy sends the driver only once a shop is chosen and before (it is %)', r.status using errcode = 'BD003';
  end if;
  select fleetpal_location_id into v_store from public.repair_shops where id = r.chosen_shop_id and org_id = p_org;
  select w.id into v_order
    from public.repair_work_orders w
   where w.org_id = p_org and w.breakdown_id = p_id and w.status in ('approved', 'in_fleetpal', 'completed')
     and v_store is not null and w.fleetpal_vendor_location_id = v_store
   order by w.approved_at desc
   limit 1;
  if v_order is null then
    raise exception 'invalid_action: no approved work order at the chosen shop for breakdown %; a person sends the driver', p_id using errcode = 'BD003';
  end if;

  update public.breakdowns set status = 'driver_sent', version = version + 1 where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, p_id, 'sent_to_driver', r.status, 'driver_sent',
          jsonb_build_object('run_id', p_run, 'repair_work_order_id', v_order), p_policy);
  return jsonb_build_object('id', p_id, 'status', 'driver_sent', 'version', r.version + 1, 'repairWorkOrderId', v_order);
end;
$$;

create or replace function public.link_breakdown_repair_work_order(
  p_org uuid, p_actor uuid, p_id uuid, p_repair_work_order uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
begin
  if p_actor is null then
    raise exception 'missing_value: linking an approved work order names its person' using errcode = 'BD004';
  end if;
  select * into r from public.breakdowns where id = p_id and org_id = p_org for update;
  if not found then
    raise exception 'not_found: breakdown % does not exist in org %', p_id, p_org using errcode = 'BD001';
  end if;
  if not exists (select 1 from public.repair_work_orders where id = p_repair_work_order and org_id = p_org and breakdown_id = p_id) then
    raise exception 'not_found: work order % is not this organization''s order for breakdown %', p_repair_work_order, p_id using errcode = 'BD001';
  end if;
  if r.status = 'closed' then
    raise exception 'invalid_action: breakdown % is closed', p_id using errcode = 'BD003';
  end if;
  if exists (select 1 from public.breakdown_events where org_id = p_org and breakdown_id = p_id and kind = 'linked_repair_work_order'
               and payload->>'repair_work_order_id' = p_repair_work_order::text) then
    return jsonb_build_object('id', p_id, 'status', r.status, 'version', r.version, 'linked', false);
  end if;

  update public.breakdowns set version = version + 1 where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, actor_id)
  values (p_org, p_id, 'linked_repair_work_order', r.status, r.status,
          jsonb_build_object('repair_work_order_id', p_repair_work_order), p_actor);
  return jsonb_build_object('id', p_id, 'status', r.status, 'version', r.version + 1, 'linked', true);
end;
$$;

revoke all on function public.link_breakdown_repair_work_order(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.link_breakdown_repair_work_order(uuid, uuid, uuid, uuid) to service_role;
comment on function public.link_breakdown_repair_work_order(uuid, uuid, uuid, uuid) is
  '0772 (RW-R4, D-RW78, BLACK Q8 a): a person''s approval of a 360 work order drafted for this case, recorded on the case — no status change, no FleetPal id; the version moves so the road worker''s next run may send the driver. Idempotent per order.';

revoke all on function public.choose_breakdown_shop_as_policy(uuid, text, uuid, uuid, integer, uuid, text) from public, anon, authenticated;
grant execute on function public.choose_breakdown_shop_as_policy(uuid, text, uuid, uuid, integer, uuid, text) to service_role;
revoke all on function public.send_breakdown_driver_as_policy(uuid, text, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.send_breakdown_driver_as_policy(uuid, text, uuid, uuid, integer) to service_role;

comment on function public.choose_breakdown_shop_as_policy(uuid, text, uuid, uuid, integer, uuid, text) is
  '0772 (RW-R4, D-RW77): the road worker chooses a shop on an open case at the version it decided on — only one of the org''s own unblocked shops with a FleetPal store, and never while a person is searching or calling.';
comment on function public.send_breakdown_driver_as_policy(uuid, text, uuid, uuid, integer) is
  '0772 (RW-R4, D-RW78): the road worker records the driver sent — only from shop_chosen, and only once a person approved a 360 work order for this case at the chosen shop''s FleetPal store.';
