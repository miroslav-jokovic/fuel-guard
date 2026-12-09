-- 0750 — A breakdown case's "can wait" FleetPal issue: proposed by the road worker, approved by a person, recorded
-- once FleetPal has it (REPAIR-WORKER-PLAN RW-R3, D-RW36, D-RW41; MAIN rulings D-RW55, D-RW56 of 2026-12-09).
--
-- Nothing reaches FleetPal without a person's approval in 360 (D-RW24). For a "can wait" case that approval is on the
-- case itself — the breakdown is the record `fleetpal.create_issue`'s `record_approval` proves (D-RW41) — so the case
-- carries it, as 0737 carries a work order's. Three events, three doors, all service-role only:
--
--   issue_proposed   propose_breakdown_issue(org, policy, run, id, version, issue)   the `repairs` worker, on can_wait
--   issue_approved   approve_breakdown_issue(org, actor, id, version)               a person, on Shop › Open work
--                                                                                  orders (D-RW56)
--   issue_recorded   record_breakdown_issue(org, policy, run, id, fleetpal_issue)   lane F's executor, once FleetPal
--                                                                                  answers (lookup-first, D-RW8)
--
-- ── WHAT IS APPROVED IS WHAT WAS PROPOSED, AT ONE VERSION ───────────────────────────────────────────────────────
-- The proposal carries the issue's words, priority and VMRS component (FleetPal's `IssueRequest`: name ≤ 150,
-- description, priority CRITICAL|HIGH|MEDIUM|LOW, component). It is stored once, on its event, and never edited: a
-- different issue is a different case. Every door is versioned like 0681's acts and raises `version` by one, so an
-- approval names the version it saw, and lane F proves "approved, and nothing but this run's own record since" the way
-- it proves a work order (`fleetpal/write/approval.ts`: version now − approved = this run's recorded acts).
-- One proposal per case, ever (BD003 on a second): a case's question is answered once; a new fault after the close
-- opens a new case (0740, 0746).
--
-- ── THE PERMISSION CHECK IS THE API's (as 0737's) ───────────────────────────────────────────────────────────────
-- D-RW55 asks that a person without `maintenance.approve_work_orders` is refused. The database cannot answer that
-- alone: the shipped role defaults live in `packages/shared/src/rolePermissions.ts` beside the org's switches in
-- `org_role_permissions` (0564), and per-person grants arrive with RW-W3. So, exactly as 0737 (its header, "THE
-- APPROVER CHECK IS THE API's"): the API's `requireNamedPermission` answers it before calling this door, the door is
-- service-role only so no browser reaches it around that check, and lane F's executor asks AGAIN at run time
-- (`effectivePermission` over `loadPermissionGrants`, read then) — an approver who lost the permission stops the write.
-- What the database does enforce: a person (never a policy) approves, that person is a member of THIS organization,
-- and the case is open, at the version they saw, with a proposal not yet approved.
--
-- ── WHAT A DOOR REFUSES (0681's codes; BD006 is new) ───────────────────────────────────────────────────────────
-- BD001 the case or the run is not this org's · BD002 the case moved since that version · BD003 not possible now
-- (closed, someone moved it on, already proposed, nothing to approve, already approved, not approved) · BD004 a
-- missing or bad value · BD006 the case already records a DIFFERENT FleetPal issue (two FleetPal records for one
-- case is the duplicate lookup-first exists to prevent).
--
-- Nothing calls these doors yet: the worker's proposal (RW-R3b), the Shop page's approve (lane W) and the executor's
-- record (lane F) each merge after this is on staging (`lint:migration-ordering`).
--
-- Rollback: re-run 0740's `breakdown_events_kind_check` (section 2 of 0740) and
--   drop function public.propose_breakdown_issue(uuid, text, uuid, uuid, integer, jsonb);
--   drop function public.approve_breakdown_issue(uuid, uuid, uuid, integer);
--   drop function public.record_breakdown_issue(uuid, text, uuid, uuid, text);
-- after deleting any issue_* events (none exist until a caller merges).

-- ── 1. the three event kinds ────────────────────────────────────────────────────────────────────────────────
alter table public.breakdown_events
  drop constraint if exists breakdown_events_kind_check,
  add constraint breakdown_events_kind_check check (kind in (
    'opened', 'located', 'described', 'searched', 'called', 'chosen', 'sent_to_driver',
    'linked_work_order', 'note', 'closed', 'signal',
    'issue_proposed', 'issue_approved', 'issue_recorded'));

-- A run's act names its policy; a person's names its actor (0740's breakdown_events_policy_shape holds the shape).
alter table public.breakdown_events
  drop constraint if exists breakdown_events_issue_principal,
  add constraint breakdown_events_issue_principal check (
    (kind not in ('issue_proposed', 'issue_recorded') or (policy is not null and actor_id is null))
    and (kind <> 'issue_approved' or (actor_id is not null and policy is null)));

-- ── 2. shared checks ────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.breakdown_issue_check_run(p_org uuid, p_policy text, p_run uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_policy is null or p_policy !~ '^policy:[a-z][a-z0-9_]*$' then
    raise exception 'missing_value: a run''s act names its policy as policy:<playbook>' using errcode = 'BD004';
  end if;
  if p_run is null then
    raise exception 'missing_value: a run''s act names its run' using errcode = 'BD004';
  end if;
  if not exists (select 1 from public.ops_playbook_runs where id = p_run and org_id = p_org) then
    raise exception 'not_found: run % is not in organization %', p_run, p_org using errcode = 'BD001';
  end if;
end;
$$;

-- The case, locked, at the version the caller saw.
create or replace function public.breakdown_issue_lock(p_org uuid, p_id uuid, p_version integer)
returns public.breakdowns language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
begin
  select * into r from public.breakdowns where id = p_id and org_id = p_org for update;
  if not found then
    raise exception 'not_found: breakdown % does not exist in org %', p_id, p_org using errcode = 'BD001';
  end if;
  if r.version <> coalesce(p_version, -1) then
    raise exception 'conflict: breakdown % is at version %, expected %', p_id, r.version, p_version using errcode = 'BD002';
  end if;
  return r;
end;
$$;

create or replace function public.breakdown_issue_has(p_org uuid, p_id uuid, p_kind text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.breakdown_events where org_id = p_org and breakdown_id = p_id and kind = p_kind);
$$;

-- ── 3. propose: the road worker, on can_wait ────────────────────────────────────────────────────────────────
-- p_issue: { name (1–150), description (≤ 1000, may be empty), priority (CRITICAL|HIGH|MEDIUM|LOW),
--            component (FleetPal's VMRS component id, 1–64) }
create or replace function public.propose_breakdown_issue(
  p_org uuid, p_policy text, p_run uuid, p_id uuid, p_version integer, p_issue jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
  v_in jsonb := coalesce(p_issue, '{}'::jsonb);
  v_name text := nullif(btrim(coalesce(v_in->>'name', '')), '');
  v_desc text := btrim(coalesce(v_in->>'description', ''));
  v_priority text := v_in->>'priority';
  v_component text := nullif(btrim(coalesce(v_in->>'component', '')), '');
begin
  perform public.breakdown_issue_check_run(p_org, p_policy, p_run);
  r := public.breakdown_issue_lock(p_org, p_id, p_version);
  if r.status <> 'open' then
    raise exception 'invalid_action: an issue is proposed only on an open case nobody has moved on (it is %)', r.status using errcode = 'BD003';
  end if;
  if public.breakdown_issue_has(p_org, p_id, 'issue_proposed') then
    raise exception 'invalid_action: breakdown % already has a proposed issue', p_id using errcode = 'BD003';
  end if;
  if v_name is null or length(v_name) > 150 then
    raise exception 'missing_value: an issue needs a name of 1 to 150 characters' using errcode = 'BD004';
  end if;
  if length(v_desc) > 1000 then
    raise exception 'missing_value: an issue''s description is at most 1000 characters' using errcode = 'BD004';
  end if;
  -- `v_priority is null` spelled out: `null not in (...)` is NULL, and IF on NULL does not raise (0681's lesson).
  if v_priority is null or v_priority not in ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW') then
    raise exception 'missing_value: an issue''s priority is CRITICAL, HIGH, MEDIUM or LOW' using errcode = 'BD004';
  end if;
  if v_component is null or length(v_component) > 64 then
    raise exception 'missing_value: an issue names its FleetPal VMRS component' using errcode = 'BD004';
  end if;
  update public.breakdowns set version = version + 1 where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, p_id, 'issue_proposed', r.status, r.status,
          jsonb_build_object('name', v_name, 'description', v_desc, 'priority', v_priority, 'component', v_component, 'run_id', p_run),
          p_policy);
  return jsonb_build_object('id', p_id, 'status', r.status, 'version', r.version + 1);
end;
$$;

-- ── 4. approve: a person, at the version they saw ───────────────────────────────────────────────────────────
create or replace function public.approve_breakdown_issue(p_org uuid, p_actor uuid, p_id uuid, p_version integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
begin
  if p_actor is null then
    raise exception 'missing_value: an approval names its person' using errcode = 'BD004';
  end if;
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_actor) then
    raise exception 'not_found: % is not a member of organization %', p_actor, p_org using errcode = 'BD001';
  end if;
  r := public.breakdown_issue_lock(p_org, p_id, p_version);
  if r.status <> 'open' then
    raise exception 'invalid_action: "can wait" is approved only on an open case nobody has moved on (it is %)', r.status using errcode = 'BD003';
  end if;
  if not public.breakdown_issue_has(p_org, p_id, 'issue_proposed') then
    raise exception 'invalid_action: breakdown % has no proposed issue to approve', p_id using errcode = 'BD003';
  end if;
  if public.breakdown_issue_has(p_org, p_id, 'issue_approved') then
    raise exception 'invalid_action: breakdown %''s issue is already approved', p_id using errcode = 'BD003';
  end if;
  update public.breakdowns set version = version + 1 where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, actor_id)
  values (p_org, p_id, 'issue_approved', r.status, r.status, jsonb_build_object('approved_version', r.version), p_actor);
  return jsonb_build_object('id', p_id, 'status', r.status, 'version', r.version + 1);
end;
$$;

-- ── 5. record: lane F's executor, once FleetPal answers ─────────────────────────────────────────────────────
-- Not versioned by the caller: it records what FleetPal holds, whatever the case did since. The same id again is a
-- no-op ({recorded:false}); a different one is BD006. A closed case still takes it — the issue exists in FleetPal.
create or replace function public.record_breakdown_issue(
  p_org uuid, p_policy text, p_run uuid, p_id uuid, p_fleetpal_issue text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
  v_issue text := nullif(btrim(coalesce(p_fleetpal_issue, '')), '');
  v_have text;
begin
  perform public.breakdown_issue_check_run(p_org, p_policy, p_run);
  if v_issue is null or length(v_issue) > 64 then
    raise exception 'missing_value: which FleetPal issue' using errcode = 'BD004';
  end if;
  select * into r from public.breakdowns where id = p_id and org_id = p_org for update;
  if not found then
    raise exception 'not_found: breakdown % does not exist in org %', p_id, p_org using errcode = 'BD001';
  end if;
  if not public.breakdown_issue_has(p_org, p_id, 'issue_approved') then
    raise exception 'invalid_action: breakdown %''s issue is not approved', p_id using errcode = 'BD003';
  end if;
  select payload->>'fleetpal_issue_id' into v_have from public.breakdown_events
   where org_id = p_org and breakdown_id = p_id and kind = 'issue_recorded' order by created_at limit 1;
  if v_have is not null and v_have <> v_issue then
    raise exception 'fleetpal_conflict: breakdown % already records FleetPal issue %', p_id, v_have using errcode = 'BD006';
  end if;
  if v_have is not null then
    return jsonb_build_object('id', p_id, 'version', r.version, 'recorded', false);
  end if;
  update public.breakdowns set version = version + 1 where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, p_id, 'issue_recorded', r.status, r.status, jsonb_build_object('fleetpal_issue_id', v_issue, 'run_id', p_run), p_policy);
  return jsonb_build_object('id', p_id, 'version', r.version + 1, 'recorded', true);
end;
$$;

-- ── 6. service role only ────────────────────────────────────────────────────────────────────────────────────
revoke all on function public.breakdown_issue_check_run(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.breakdown_issue_lock(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.breakdown_issue_has(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.propose_breakdown_issue(uuid, text, uuid, uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.approve_breakdown_issue(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.record_breakdown_issue(uuid, text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.propose_breakdown_issue(uuid, text, uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.approve_breakdown_issue(uuid, uuid, uuid, integer) to service_role;
grant execute on function public.record_breakdown_issue(uuid, text, uuid, uuid, text) to service_role;

comment on function public.approve_breakdown_issue(uuid, uuid, uuid, integer) is
  '0750 (RW-R3, D-RW36, D-RW55, D-RW56): a person approves the road worker''s "can wait" FleetPal issue on Shop › Open work orders. WHETHER they hold maintenance.approve_work_orders is the API''s check (requireNamedPermission), re-asked by fleetpal.create_issue''s executor at run time — 0737''s split.';
