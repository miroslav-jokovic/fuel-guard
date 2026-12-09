-- RW-R1c (REPAIR-WORKER-PLAN D-RW38, D-RW45): the detectors' door v2 — a signal already on ANY of the unit's
-- cases, open or closed, returns that case and writes nothing, so a person's close stands.
--
-- ── WHY ──────────────────────────────────────────────────────────────────────────────────────────────
-- 0740's `open_breakdown_as_policy` recognised a replayed signal only on the unit's OPEN case
-- (`breakdown_record_signal` looks at that one case). A closed case was never consulted, so:
--   • a person closes a case "not needed" while the DVIR defect is still unresolved in Samsara;
--   • the next five-minute warning-desk pass (`warningDesk.ts`) sends the same defect again;
--   • 0740 finds no open case and opens a NEW one for the same defect — after every close, forever.
-- Measured on RW-R1b's detector code (orchestrator-log/2026-12-07-RW-R1b-breakdown-detectors.md,
-- BLOCKED-ON 1): a DVIR stays `dvir_open` while Samsara's `isResolved` is false, and a stop lamp stays
-- `still_active` while lit, so both sources re-send the same `source_id` for as long as the fault lasts.
-- This is the D-ORC8 rule `act_on_follow_up_as_policy` already follows: a policy never overrides a person's
-- decision. RW-R1b's detectors are not wired until this is on staging (D-RW38).
--
-- ── WHAT CHANGES ─────────────────────────────────────────────────────────────────────────────────────
-- Only `open_breakdown_as_policy`'s body. Before anything else it looks for an `opened` or `signal` event
-- with the same `source_kind` + `source_id` on any case of the same unit (same org, same truck or trailer).
--   • Found → return that case `{ id, created: false, recorded: false }`. Nothing is written: no event,
--     no `updated_at`, no reopening. If the source sits on more than one case (possible only for cases
--     0740 opened before this door existed), the open case wins, else the newest.
--   • Not found → exactly 0740: an event on the unit's open case, or a new case.
-- A NEW signal (a different `source_id`) after a close still opens a new case — 0740's "a closed case is
-- never touched" stands. How a source re-signals after it truly cleared is the source key's job, not this
-- door's: the tire detector's trailer key is `<trailerId>:<kind>:<first day true>` (D-RW42), so a streak
-- that went false and came back is a new source id.
-- Unchanged: the signature, the return shape, the SQLSTATEs (BD001 unit not in organization · BD004 bad or
-- missing value), the grants, and `breakdown_record_signal` (the race path still dedups on the open case).
--
-- ── COST ─────────────────────────────────────────────────────────────────────────────────────────────
-- No new index. The lookup walks the unit's cases (`breakdowns` filtered by org + vehicle_id/trailer_id) and
-- each case's events through 0681's `idx_breakdown_events_case (org_id, breakdown_id, created_at)`. A unit
-- has a handful of cases in its life and each case tens of events; an expression index over
-- `payload->'signal'` would cost every event insert to save microseconds on a five-minute pass.
--
-- ── THE DEPLOY WINDOW (MIGRATION-DISCIPLINE.md) ──────────────────────────────────────────────────────
-- A function body replaced in place, same signature and return shape. Nothing calls the door yet
-- (RW-R1b's detectors are merged unwired, PR 3142); old code and new code read the same answer shape.
-- No column, no CHECK, so `lint:migration-ordering` has nothing to hold back.
--
-- Rollback: re-run 0740's `create or replace function public.open_breakdown_as_policy` (section 3 of
-- 0740_breakdown_signal_sources.sql). No rows to undo: v2 writes less than v1, never more.

create or replace function public.open_breakdown_as_policy(p_org uuid, p_policy text, p_input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_kind text := p_input->>'unit_kind';
  v_vehicle uuid := nullif(p_input->>'vehicle_id', '')::uuid;
  v_trailer uuid := nullif(p_input->>'trailer_id', '')::uuid;
  v_from text := p_input->>'opened_from';
  v_signal jsonb := p_input->'signal';
  v_source_kind text := nullif(btrim(coalesce(p_input->'signal'->>'source_kind', '')), '');
  v_source_id text := nullif(btrim(coalesce(p_input->'signal'->>'source_id', '')), '');
  v_payload jsonb;
  v_id uuid;
  v_status text;
begin
  if p_policy is null or p_policy !~ '^policy:[a-z][a-z0-9_]*$' then
    raise exception 'missing_value: a detector names its policy as policy:<playbook>' using errcode = 'BD004';
  end if;
  -- `v_from is null` spelled out: `null not in (...)` is NULL, and IF on NULL does not raise (0681's trap).
  if v_from is null or v_from not in ('stop_lamp', 'dvir', 'tire_worker', 'driver_reply', 'chat') then
    raise exception 'missing_value: a detector opens from stop_lamp, dvir, tire_worker, driver_reply or chat, not %', v_from
      using errcode = 'BD004';
  end if;
  if v_source_kind is null or v_source_id is null or v_source_kind !~ '^[a-z][a-z0-9_]*$' then
    raise exception 'missing_value: a signal names its source_kind and source_id' using errcode = 'BD004';
  end if;
  if v_kind = 'truck' then
    if v_vehicle is null or not exists (select 1 from public.vehicles where id = v_vehicle and org_id = p_org) then
      raise exception 'not_found: truck % is not in organization %', v_vehicle, p_org using errcode = 'BD001';
    end if;
    v_trailer := null;
  elsif v_kind = 'trailer' then
    if v_trailer is null or not exists (select 1 from public.trailers where id = v_trailer and org_id = p_org) then
      raise exception 'not_found: trailer % is not in organization %', v_trailer, p_org using errcode = 'BD001';
    end if;
    v_vehicle := null;
  else
    raise exception 'missing_value: unit_kind must be truck or trailer' using errcode = 'BD004';
  end if;

  -- v2 (D-RW38): this source on ANY of the unit's cases, open or closed → that case, nothing written.
  -- A person's close stands; a replay on the open case is answered here too, before any lock is taken.
  select b.id into v_id
    from public.breakdowns b
   where b.org_id = p_org
     and ((v_vehicle is not null and b.vehicle_id = v_vehicle) or (v_trailer is not null and b.trailer_id = v_trailer))
     and exists (select 1 from public.breakdown_events e
                  where e.org_id = p_org and e.breakdown_id = b.id and e.kind in ('opened', 'signal')
                    and e.payload->'signal'->>'source_kind' = v_source_kind
                    and e.payload->'signal'->>'source_id' = v_source_id)
   order by (b.status <> 'closed') desc, b.created_at desc
   limit 1;
  if found then
    return jsonb_build_object('id', v_id, 'created', false, 'recorded', false);
  end if;

  v_payload := jsonb_build_object('opened_from', v_from, 'signal', jsonb_strip_nulls(jsonb_build_object(
    'source_kind', v_source_kind, 'source_id', v_source_id,
    'at', nullif(v_signal->>'at', ''), 'facts', v_signal->'facts')));

  -- The unit's open case, if any: a second signal is an event on it (D-RW15).
  select id, status into v_id, v_status from public.breakdowns
   where org_id = p_org and status <> 'closed'
     and ((v_vehicle is not null and vehicle_id = v_vehicle) or (v_trailer is not null and trailer_id = v_trailer))
   for update;
  if found then
    return public.breakdown_record_signal(p_org, v_id, v_status, p_policy, v_from, v_source_kind, v_source_id, v_payload);
  end if;

  begin
    insert into public.breakdowns (org_id, unit_kind, vehicle_id, trailer_id, opened_from, opened_by_policy)
    values (p_org, v_kind, v_vehicle, v_trailer, v_from, p_policy)
    returning id into v_id;
  exception
    -- Two signals at the same moment: the unique index lets one in; the other is an event on it.
    when unique_violation then
      select id, status into v_id, v_status from public.breakdowns
       where org_id = p_org and status <> 'closed'
         and ((v_vehicle is not null and vehicle_id = v_vehicle) or (v_trailer is not null and trailer_id = v_trailer))
       for update;
      return public.breakdown_record_signal(p_org, v_id, v_status, p_policy, v_from, v_source_kind, v_source_id, v_payload);
  end;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, v_id, 'opened', null, 'open', v_payload, p_policy);
  return jsonb_build_object('id', v_id, 'created', true, 'recorded', true);
end;
$$;

-- `create or replace` keeps 0740's grants; restated so this file alone says who may call the door.
revoke all on function public.open_breakdown_as_policy(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.open_breakdown_as_policy(uuid, text, jsonb) to service_role;

comment on function public.open_breakdown_as_policy(uuid, text, jsonb) is
  '0740 + 0746 (RW-R1/RW-R1c, D-RW15, D-RW38): the detectors'' door. A source already on any of the unit''s cases, open or closed, returns that case and writes nothing (a person''s close stands); otherwise it opens the unit''s case as policy:<playbook>, or records the signal as one event on the unit''s open case.';
