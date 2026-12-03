-- 0701 — ORC-K4b: the owner's settings writes and a person's confirmation of a prepared action, each one
-- atomic (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC11, D-ORC28, Q-ORC6/Q-ORC7;
-- orchestrator-log/2026-12-02-ORC-K3.md "For other lanes: K4 adds an ops_confirm_action RPC").
--
-- Three things, no new table and no new column:
--
-- 1. `ops_action_events.event` gains `approved` and `rejected` — a PERSON's decision on a prepared action.
--    They are not status moves the runner makes (`ops_action_transition` never writes them): `approved`
--    leaves the action `pending` until the last approver it needs, `rejected` fails it. They are the
--    record D-ORC11's confirm → act evidence counts ("≥ 100 confirmed actions"), which is why they are
--    events in the append-only history and not a mutable column.
--
-- 2. `ops_save_settings` — the one writer of `ops_playbook_settings` (0691's comment: "changed only through
--    the audited admin route"). A MODE change and its `ops_promotions` row are written in one transaction,
--    and only from the mode the caller saw (`p_from_mode`), so two owners promoting at once cannot both
--    win, and no mode ever changes without its row. Whether a change is ALLOWED is not decided here: the
--    route asks the shared `promotionVerdict` (packages/shared/src/ops/modes.ts) — one rule, read by the
--    screen and the API alike. This function records what was decided, atomically.
--    Pilot and holdout vehicles must be the org's own: an id from another carrier would never match a
--    run's vehicle and would read on the settings page as a pilot nobody is in.
--
-- 3. `ops_confirm_action` — a person approves or rejects the action a run in `confirm` prepared. One
--    transaction: the action's decision event, `approved_by` on the last approval, and the run moved
--    `awaiting_confirm → scheduled` (or `→ cancelled` on a reject) through `ops_settle_run`, the same
--    state machine the runner uses. An action whose contract asks for a second approver (D-ORC13, EFS card
--    holds) needs two different people: the first approval is recorded and the run keeps waiting.
--
-- ⚠ DEPLOY WINDOW: two new functions and a wider CHECK. Old code writes neither event and calls neither
-- function; the new routes that call them answer 500 for the minutes before this applies, on a screen
-- nobody has yet (lane R builds it). Rollback: drop both functions; put the CHECK back once no row holds
-- `approved` or `rejected` (they are evidence, so in practice: leave it).

-- ─── 1. A person's decision is an action event ─────────────────────────────────────────────────────

alter table public.ops_action_events drop constraint if exists ops_action_events_event_check;
alter table public.ops_action_events add constraint ops_action_events_event_check
  check (event in ('opened', 'mark_sent', 'succeed', 'fail', 'mark_unverified', 'reconciled', 'approved', 'rejected'));

-- ─── 2. Settings ───────────────────────────────────────────────────────────────────────────────────

-- p_patch keys (camel-cased as the API carries them; a key ABSENT means unchanged, a JSON null clears):
--   mode, pilotVehicleIds, holdoutVehicleIds, limits, escalationMinutes.
-- The org cap row '*' takes `mode` only (0691's CHECK refuses the rest on it). With no cap row the org
-- has no cap, which is `act` (the cap only lowers), so a first cap is recorded as a change FROM `act`.
create or replace function public.ops_save_settings(
  p_org uuid, p_playbook text, p_user uuid, p_patch jsonb,
  p_from_mode text default null, p_evidence jsonb default null, p_note text default null
) returns table (mode text, promotion_id uuid, updated_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.ops_playbook_settings;
  v_from text;
  v_to text;
  v_promo uuid;
  v_pilot uuid[];
  v_holdout uuid[];
  v_minutes integer[];
  v_key text;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'nothing to change' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if v_key not in ('mode', 'pilotVehicleIds', 'holdoutVehicleIds', 'limits', 'escalationMinutes') then
      raise exception 'unknown setting %', v_key using errcode = '22023';
    end if;
    if p_playbook = '*' and v_key <> 'mode' then
      raise exception 'the org cap takes a mode only' using errcode = '22023';
    end if;
  end loop;

  select * into v_row from public.ops_playbook_settings s
   where s.org_id = p_org and s.playbook_key = p_playbook for update;
  if v_row.org_id is null then
    -- No row is `watch` for a playbook (D-ORC11) and "no cap" for the org, so the new row starts as exactly
    -- what the org already had, and only the patch below changes anything.
    insert into public.ops_playbook_settings (org_id, playbook_key, mode, updated_by)
    values (p_org, p_playbook, case when p_playbook = '*' then 'act' else 'watch' end, p_user)
    on conflict (org_id, playbook_key) do nothing;
    select * into v_row from public.ops_playbook_settings s
     where s.org_id = p_org and s.playbook_key = p_playbook for update;
  end if;
  v_from := v_row.mode;

  if p_patch ? 'mode' then
    v_to := p_patch ->> 'mode';
    if v_to is null or v_to not in ('off', 'watch', 'confirm', 'act') then
      raise exception 'mode must be off, watch, confirm or act' using errcode = '22023';
    end if;
    if p_from_mode is distinct from v_from then
      raise exception 'mode moved: it is % now, not %', v_from, coalesce(p_from_mode, 'null') using errcode = 'OP002';
    end if;
    if v_to = v_from then
      raise exception 'mode is already %', v_from using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'pilotVehicleIds' then
    v_pilot := array(select jsonb_array_elements_text(p_patch -> 'pilotVehicleIds')::uuid);
  end if;
  if p_patch ? 'holdoutVehicleIds' then
    v_holdout := array(select jsonb_array_elements_text(p_patch -> 'holdoutVehicleIds')::uuid);
  end if;
  if exists (
    select 1 from unnest(coalesce(v_pilot, '{}') || coalesce(v_holdout, '{}')) as v(id)
     where not exists (select 1 from public.vehicles x where x.id = v.id and x.org_id = p_org)
  ) then
    raise exception 'a pilot or holdout vehicle is not this organization''s' using errcode = '23503';
  end if;
  if p_patch ? 'escalationMinutes' and jsonb_typeof(p_patch -> 'escalationMinutes') = 'array' then
    v_minutes := array(select jsonb_array_elements_text(p_patch -> 'escalationMinutes')::integer);
  end if;
  if p_patch ? 'limits' and jsonb_typeof(p_patch -> 'limits') not in ('object', 'null') then
    raise exception 'limits must be an object or null' using errcode = '22023';
  end if;

  update public.ops_playbook_settings s
     set mode = coalesce(v_to, s.mode),
         pilot_vehicle_ids = case when p_patch ? 'pilotVehicleIds' then v_pilot else s.pilot_vehicle_ids end,
         holdout_vehicle_ids = case when p_patch ? 'holdoutVehicleIds' then v_holdout else s.holdout_vehicle_ids end,
         limits = case when p_patch ? 'limits' then nullif(p_patch -> 'limits', 'null'::jsonb) else s.limits end,
         escalation_minutes = case when p_patch ? 'escalationMinutes' then v_minutes else s.escalation_minutes end,
         updated_by = p_user,
         updated_at = now()
   where s.org_id = p_org and s.playbook_key = p_playbook
  returning * into v_row;

  if v_to is not null then
    insert into public.ops_promotions (org_id, playbook_key, from_mode, to_mode, evidence, decided_by, note)
    values (p_org, p_playbook, v_from, v_to, coalesce(p_evidence, '{}'::jsonb), p_user, p_note)
    returning id into v_promo;
  end if;

  return query select v_row.mode, v_promo, v_row.updated_at;
end;
$$;

-- ─── 3. A person confirms or rejects a prepared action ─────────────────────────────────────────────

create or replace function public.ops_confirm_action(
  p_org uuid, p_action uuid, p_user uuid, p_decision text, p_approvals_needed integer default 1, p_note text default null
) returns table (action_status text, run_state text, approvals integer)
language plpgsql security definer set search_path = '' as $$
declare
  v_act public.ops_actions;
  v_run public.ops_playbook_runs;
  v_n integer;
begin
  if p_decision not in ('confirm', 'reject') then
    raise exception 'decision must be confirm or reject' using errcode = '22023';
  end if;
  if p_approvals_needed not in (1, 2) then
    raise exception 'an action needs one or two approvers' using errcode = '22023';
  end if;
  select * into v_act from public.ops_actions a where a.id = p_action and a.org_id = p_org for update;
  if v_act.id is null then
    raise exception 'action % not found in this org', p_action using errcode = 'P0002';
  end if;
  if v_act.status <> 'pending' or v_act.approved_by is not null then
    raise exception 'action % was already decided', p_action using errcode = 'OP002';
  end if;
  select * into v_run from public.ops_playbook_runs r
   where r.id = v_act.run_id and r.created_at = v_act.run_created_at and r.org_id = p_org for update;
  if v_run.id is null or v_run.state <> 'awaiting_confirm' then
    raise exception 'run of action % is not waiting for a confirmation', p_action using errcode = 'OP002';
  end if;

  if p_decision = 'reject' then
    update public.ops_actions
       set status = 'failed', error = 'rejected by a person', settled_at = now(), updated_at = now()
     where id = p_action and org_id = p_org;
    insert into public.ops_action_events (org_id, action_id, event, status, detail)
    values (p_org, p_action, 'rejected', 'failed',
            jsonb_strip_nulls(jsonb_build_object('by', p_user, 'playbook', v_run.playbook_key, 'decided', true, 'note', p_note)));
    select * into v_run from public.ops_settle_run(v_run.id, v_run.created_at, null, v_run.version, 'rejected', null, null, 'rejected');
    return query select 'failed'::text, v_run.state, 0;
    return;
  end if;

  if exists (
    select 1 from public.ops_action_events e
     where e.org_id = p_org and e.action_id = p_action and e.event = 'approved' and e.detail ->> 'by' = p_user::text
  ) then
    raise exception 'you already approved action %; it needs another person', p_action using errcode = 'OP002';
  end if;
  select count(*) + 1 into v_n from public.ops_action_events e
   where e.org_id = p_org and e.action_id = p_action and e.event = 'approved';
  insert into public.ops_action_events (org_id, action_id, event, status, detail)
  values (p_org, p_action, 'approved', 'pending',
          jsonb_strip_nulls(jsonb_build_object('by', p_user, 'playbook', v_run.playbook_key, 'decided', v_n >= p_approvals_needed, 'note', p_note)));
  if v_n >= p_approvals_needed then
    update public.ops_actions set approved_by = p_user, updated_at = now() where id = p_action and org_id = p_org;
    select * into v_run from public.ops_settle_run(v_run.id, v_run.created_at, null, v_run.version, 'confirmed');
  end if;
  return query select 'pending'::text, v_run.state, v_n;
end;
$$;

revoke all on function public.ops_save_settings(uuid, text, uuid, jsonb, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.ops_confirm_action(uuid, uuid, uuid, text, integer, text) from public, anon, authenticated;
grant execute on function public.ops_save_settings(uuid, text, uuid, jsonb, text, jsonb, text) to service_role;
grant execute on function public.ops_confirm_action(uuid, uuid, uuid, text, integer, text) to service_role;
