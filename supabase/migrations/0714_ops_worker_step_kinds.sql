-- 0714 — the worker's step kinds, and the settings writer without the promotion ladder (ORC-W1a)
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC50, D-ORC63, D-ORC64, D-ORC86;
-- orchestrator-log/2026-12-04-orc-w1a.md).
--
-- 1. `ops_playbook_steps.kind` gains `turn · tool · decide · fallback` (D-ORC63). The AI worker's turn (D-ORC47)
--    records one `turn` step per model call, one `tool` step per tool the model asked for, the `decide` that ends the
--    turn, and a `fallback` step when the code rule runs instead (D-ORC54). The eight existing kinds stay.
--    The OUTCOME CHECK does not change: a harness refusal of a tool call (D-ORC51) is `held` with the check's name in
--    `hold_reason` — 0691's own meaning ("the gate or a limit said no, with the reason on the row") — and a turn that
--    fails (refusal, max_tokens, no `decide`) is `error`. Widening a CHECK costs a migration; nothing needs one yet.
--
-- 2. `ops_save_settings` (replaced, same signature) drops the promotion ladder's refusals (D-ORC50, D-ORC63):
--      · D-ORC34's lists above Watch (a pilot AND a holdout, neither empty, every vehicle active) — 0707:285-298;
--      · counsel's attestation for `act` of a driver-facing playbook — 0707:300-309;
--      · "fleet-wide is taken after the pilot": `pilotAll` refused below confirm, and SILENTLY CLEARED by any change
--        that leaves the playbook below confirm — 0707:268-279. Both halves go together: dropping the refusal but
--        keeping the clear would turn "cover every truck" set during Shadow into a save that writes `false` and says
--        nothing. Which trucks a worker covers (D-ORC64: `pilotAll`, else the pilot list, an empty list = none) is
--        now independent of the switch, so flipping off and back on resumes the same coverage. `off` still stops
--        everything whatever the coverage says, so the kill switch is no weaker.
--    Kept, unchanged: the allowed keys; the cap row takes a mode only; a mode change names the mode the caller saw
--    (OP002, stale `from`); no change to the mode it already has; a listed vehicle must be the org's own (23503); a
--    vehicle cannot be on both lists (23514); every mode change writes its `ops_promotions` row, which is now simply
--    the audit of who flipped the switch (the fresh sign-in stays in the route, `modules/ops/routes.ts`).
--    `confirm` stays in the mode CHECK and this function still accepts it, unused by workers; dropping it is a later
--    release, after its last reader is gone (D-ORC63).
--    The harm breaker (`ops_trip_breaker`, 0703) is not touched: it still demotes to Watch and clears `pilotAll`.
--
-- ⚠ DEPLOY WINDOW (MIGRATION-DISCIPLINE §the-deploy-window). A widened CHECK and a function that refuses LESS:
--   · old code meeting this schema writes only the eight old kinds, which still pass; its settings saves pass a
--     superset of what 0707 let through — the K5 route checks its own evidence before calling, so nothing it sends
--     is newly refused;
--   · code writing the new kinds ships only after this is on production (D-ORC63/D-ORC78 order, kept by D-ORC86).
--     `lint:migration-ordering` cannot see a changed CHECK, so that order is held by the release, not by a gate.
-- Production when written (read-only, 2026-12-04): 11,863 step rows (the validating re-add scans them once, under
-- its lock, in milliseconds), 0 `ops_playbook_settings` rows and 0 `ops_promotions` rows — no stored setting is
-- affected by the dropped rules.
-- Rollback: restore 0707's `ops_save_settings`; re-adding the eight-kind CHECK fails once any new-kind row exists,
-- so roll the CHECK back only before W1 writes one.

-- ─── 1. Step kinds ──────────────────────────────────────────────────────────────────────────────────

-- The partitioned parent's constraint recurses to every month's child (and the default) under the same name.
alter table public.ops_playbook_steps drop constraint if exists ops_playbook_steps_kind_check;
alter table public.ops_playbook_steps add constraint ops_playbook_steps_kind_check
  check (kind in ('detect', 'verify', 'act', 'wait', 'recheck', 'escalate', 'resolve', 'case',
                  'turn', 'tool', 'decide', 'fallback'));

-- ─── 2. Settings without the ladder ──────────────────────────────────────────────────────────────────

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
    if v_key not in ('mode', 'pilotVehicleIds', 'holdoutVehicleIds', 'limits', 'escalationMinutes', 'pilotAll') then
      raise exception 'unknown setting %', v_key using errcode = '22023';
    end if;
    if p_playbook = '*' and v_key <> 'mode' then
      raise exception 'the org cap takes a mode only' using errcode = '22023';
    end if;
  end loop;
  if p_patch ? 'pilotAll' and jsonb_typeof(p_patch -> 'pilotAll') <> 'boolean' then
    raise exception 'pilotAll must be true or false' using errcode = '22023';
  end if;

  select * into v_row from public.ops_playbook_settings s
   where s.org_id = p_org and s.playbook_key = p_playbook for update;
  if v_row.org_id is null then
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
  if coalesce(v_pilot, v_row.pilot_vehicle_ids) && coalesce(v_holdout, v_row.holdout_vehicle_ids) then
    raise exception 'a vehicle cannot be in both the pilot and the holdout' using errcode = '23514';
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
         -- D-ORC64: coverage is its own setting, written as given in any mode and kept across mode changes.
         pilot_all = case when p_patch ? 'pilotAll' then (p_patch ->> 'pilotAll')::boolean else s.pilot_all end,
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

revoke all on function public.ops_save_settings(uuid, text, uuid, jsonb, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.ops_save_settings(uuid, text, uuid, jsonb, text, jsonb, text) to service_role;
