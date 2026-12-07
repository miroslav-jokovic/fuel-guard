-- RW-R1 (REPAIR-WORKER-PLAN D-RW15): a breakdown case can be opened by a signal, not only by a person
--
-- ── WHAT CHANGES ─────────────────────────────────────────────────────────────────────────────────────
-- 0681's case was opened only by a person: `open_breakdown` refuses a null actor (BD004), and
-- `opened_from` knew four places a person presses "Report breakdown" (follow_up, unit_page, list,
-- driver_app). The road worker's detectors (RW-R1b) open or update the unit's ONE case from five signals
-- nobody pressed a button for. `opened_from` gains exactly those five values:
--
--   stop_lamp     the red STOP lamp with its fault codes — follow-up rule `lamp_stop`
--                 (packages/shared/src/followUpRules.ts:137, source `lamp`)
--   dvir          an open DVIR defect — follow-up rule `dvir_open` (followUpRules.ts:133, source `dvir`)
--   tire_worker   a hand-off from the tire workers — playbooks `tires` and `trailer_tires`
--                 (packages/shared/src/ops/playbooks/tires.ts:159, trailerTires.ts:87)
--   driver_reply  a driver's inbound message — the communications ledger's `direction = 'inbound'` (0694)
--   chat          a 360 Chat message read into the case's facts — the office chat ledger (0511)
--
-- Which row of those sources a signal is, and how it is read, is RW-R1b's code; this migration names the
-- origins and gives them a door. It stores no source text: an event's signal carries our own keys and the
-- facts read from them, under 0681's 4 KB payload cap.
--
-- ── WHO OPENS IT: A POLICY, NAMED AS PLAINLY AS A PERSON (0695's pattern) ──────────────────────────
-- A detector runs inside a playbook (`repairs`), which acts as its policy principal `policy:<playbook>`
-- (AI-NATIVE §10) — no login, so no `auth.users` id. As 0695 did for `follow_up_actions`:
--   breakdowns.opened_by_policy   the policy that opened the case; null when a person did.
--   breakdown_events.policy       the policy that recorded the event; null when a person did.
-- A detector origin and a policy opener go together (CHECK `breakdowns_detector_origin_is_policy`): a
-- person never opens a case "from the stop lamp" (from a lamp FOLLOW-UP is `follow_up`, as today), and a
-- policy never opens one "from the unit page". An event names a person or a policy, never both. The CHECK
-- does not demand one of the two on old rows: `act_on_breakdown` and `open_breakdown` have always set
-- `actor_id`, and the RLS seeder (tests/lib/tenantIsolation.mjs) writes events without one.
--
-- ── ONE CASE PER UNIT; A SECOND SIGNAL IS AN EVENT (D-RW15) ──────────────────────────────────────────
-- The detectors' door is its own function, `open_breakdown_as_policy`, not a flag on the person's door —
-- 0695's reasoning: what a policy may do is narrower, and each limit is a ruling.
--   • No open case for the unit → open one (`opened_from` = the detector origin), its `opened` event
--     carrying the signal.
--   • An open case → append ONE `signal` event to it (new event kind). Never a second case: the existing
--     partial unique indexes still say so, and the race lands on the first case as in 0681.
--   • The same signal again (same `source_kind` + `source_id` already on this open case) → nothing is
--     written (`recorded: false`). A replayed detector step cannot make one lamp "two signals".
--   • A `signal` event moves neither the status nor the `version`: a dispatcher's screen open on the case
--     must not be refused (BD002) because a lamp blinked. It moves `updated_at` (0681's trigger), so the
--     case rises in the list.
-- A closed case is never touched by a signal: the unit's next signal opens a new case. Linking a 30-day
-- comeback to the old case is RW-R5's, not this migration's.
-- SQLSTATEs are 0681's: BD001 unit not in the organization · BD004 bad or missing value.
--
-- ── THE DEPLOY WINDOW (MIGRATION-DISCIPLINE.md) ──────────────────────────────────────────────────────
-- A changed CHECK, two new nullable columns and a new function. Old code survives the new schema: it never
-- writes a new origin, never sets a policy column, and never reads `signal` events (the API's breakdown
-- reader lists the case, not its events). The first writer — the detectors, RW-R1b — ships in a later
-- merge, after this is on staging (`lint:migration-ordering`). Every new CHECK validates on any row that
-- exists, whatever the count: the two widened lists are supersets of 0681's, and a row written before
-- this migration has a person's origin and no policy, which is exactly what the two new constraints ask of
-- it. Nothing here depends on how many breakdowns production holds.
--
-- Rollback: drop function open_breakdown_as_policy; delete no rows (none carry a new value before RW-R1b);
-- restore 0681's opened_from and kind CHECKs; drop the two constraints and two columns added here.

-- ── 1. the case ─────────────────────────────────────────────────────────────────────────────────────
alter table public.breakdowns
  add column if not exists opened_by_policy text;

alter table public.breakdowns
  drop constraint if exists breakdowns_opened_from_check,
  add constraint breakdowns_opened_from_check
    check (opened_from in ('follow_up', 'unit_page', 'list', 'driver_app',
                           'stop_lamp', 'dvir', 'tire_worker', 'driver_reply', 'chat')),
  drop constraint if exists breakdowns_detector_origin_is_policy,
  add constraint breakdowns_detector_origin_is_policy
    check ((opened_from in ('stop_lamp', 'dvir', 'tire_worker', 'driver_reply', 'chat')) = (opened_by_policy is not null)
           and (opened_by_policy is null or (opened_by is null and opened_by_policy ~ '^policy:[a-z][a-z0-9_]*$')));

comment on column public.breakdowns.opened_from is
  '0681 + 0740 (RW-R1, D-RW15): where the case was opened. A person: follow_up, unit_page, list, driver_app. A detector (opened_by_policy set): stop_lamp, dvir, tire_worker, driver_reply, chat.';
comment on column public.breakdowns.opened_by_policy is
  '0740 (RW-R1, AI-NATIVE §10): policy:<playbook> when a detector opened the case; null when a person did (opened_by).';

-- ── 2. the record ───────────────────────────────────────────────────────────────────────────────────
alter table public.breakdown_events
  add column if not exists policy text;

alter table public.breakdown_events
  drop constraint if exists breakdown_events_kind_check,
  add constraint breakdown_events_kind_check check (kind in (
    'opened', 'located', 'described', 'searched', 'called', 'chosen', 'sent_to_driver',
    'linked_work_order', 'note', 'closed', 'signal')),
  drop constraint if exists breakdown_events_policy_shape,
  add constraint breakdown_events_policy_shape
    check (policy is null or (actor_id is null and policy ~ '^policy:[a-z][a-z0-9_]*$'));

comment on column public.breakdown_events.policy is
  '0740 (RW-R1, AI-NATIVE §10): policy:<playbook> when a detector recorded the event; null when a person did (actor_id). Never both.';

-- ── 3. the detectors' door ──────────────────────────────────────────────────────────────────────────
-- p_input: { unit_kind, vehicle_id | trailer_id, opened_from (a detector origin),
--            signal: { source_kind, source_id, at?, facts? } }
-- Returns { id, created, recorded }: created = a new case; recorded = an event was written.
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

-- The second-signal half, shared by the found path and the race path above. Not a door: no grant.
create or replace function public.breakdown_record_signal(
  p_org uuid, p_id uuid, p_status text, p_policy text, p_from text, p_source_kind text, p_source_id text, p_payload jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  -- The same signal again (a replayed detector step): already on this case, nothing to write.
  if exists (select 1 from public.breakdown_events
              where org_id = p_org and breakdown_id = p_id and kind in ('opened', 'signal')
                and payload->'signal'->>'source_kind' = p_source_kind
                and payload->'signal'->>'source_id' = p_source_id) then
    return jsonb_build_object('id', p_id, 'created', false, 'recorded', false);
  end if;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, p_id, 'signal', p_status, p_status, p_payload, p_policy);
  -- updated_at only (0681's trigger): the case rises in the list; status and version stay.
  update public.breakdowns set updated_at = now() where id = p_id and org_id = p_org;
  return jsonb_build_object('id', p_id, 'created', false, 'recorded', true);
end;
$$;

revoke all on function public.open_breakdown_as_policy(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.breakdown_record_signal(uuid, uuid, text, text, text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.open_breakdown_as_policy(uuid, text, jsonb) to service_role;

comment on function public.open_breakdown_as_policy(uuid, text, jsonb) is
  '0740 (RW-R1, D-RW15): the detectors'' door. Opens the unit''s case from a signal as policy:<playbook>, or records the signal as one event on the unit''s open case; the same signal twice writes nothing.';
