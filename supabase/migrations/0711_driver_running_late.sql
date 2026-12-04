-- 0711 — "Running late" (DRIVER-APP-ENTERPRISE-PLAN DF-10, S8d; D-DA10, owner default yes 2026-11-23).
--
-- The driver states a new arrival time at the next stop and picks why. It is the driver's statement, never an ETA
-- the app or the server computes (D-DV13), and it is saved as one `running_late` load event the dispatch board reads.
-- It reaches McLeod as a call-in at MK6 (S9), not before.
--
-- 1. `load_events.kind` learns `running_late`. The shared contract (LOAD_EVENT_KINDS) learns it in THIS merge
--    (0645's rule); its first writer is the function below, its first caller the API in the next merge.
-- 2. `driver_report_late`: 0661's door and replay rules, as every driver action:
--      - the outbox record id is the event's id (D-MK23); a replay returns `replayed`;
--      - `driver_load_access` decides: `none` refuses (DL002), `late` (late evidence) writes nothing — a load the
--        driver no longer hauls has no next arrival to announce;
--      - the stop must be on the load and not finished; the time must be after the moment it was said and within a
--        week; the reason must be one of the list in `@silvicom/shared` RUNNING_LATE_REASONS (pinned by a test there).
--    Errors use new SQLSTATEs DL016 (stop not open) and DL017 (time or reason refused) so the API maps them to 422.
--
-- Rollback: drop function public.driver_report_late(uuid, uuid, uuid, uuid, timestamptz, text, uuid, uuid, timestamptz);
-- delete from load_events where kind = 'running_late'; re-add 0661's CHECK without 'running_late'.

alter table public.load_events drop constraint load_events_kind_check;
alter table public.load_events add constraint load_events_kind_check check (kind in (
  'created','submitted','approved','rejected','assigned','reassigned','released','accepted','declined','started',
  'stop_arrived','stop_completed','stop_skipped','equipment_mismatch','amended','canceled','completed',
  'load_changed','exception_resolved','stop_photo_added','stop_removed_in_mcleod','stop_mirror_refused',
  'acknowledged','running_late'));

create function public.driver_report_late(
  p_org         uuid,
  p_driver      uuid,
  p_load        uuid,
  p_stop        uuid,
  p_eta         timestamptz,
  p_reason      text,
  p_action_id   uuid,
  p_actor_user  uuid        default null,
  p_occurred_at timestamptz default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_access text;
  v_status text;
  v_now    timestamptz := coalesce(p_occurred_at, now());
begin
  if p_action_id is null then
    raise exception 'action id required' using errcode = 'DL015';
  end if;
  if not exists (select 1 from public.drivers d where d.id = p_driver and d.org_id = p_org) then
    raise exception 'driver not in this organization' using errcode = 'DL002';
  end if;
  if public.load_action_seen(p_action_id, p_org, p_load, array['running_late'], p_stop) then
    return jsonb_build_object('status', 'replayed');
  end if;

  v_access := public.driver_load_access(p_org, p_driver, p_load);
  if v_access = 'none' then
    raise exception 'load not found for this driver' using errcode = 'DL002';
  end if;
  if v_access = 'late' then
    return jsonb_build_object('status', 'late_evidence');
  end if;

  select s.status into v_status from public.load_stops s
   where s.org_id = p_org and s.load_id = p_load and s.id = p_stop;
  if v_status is null then
    raise exception 'stop not on this load' using errcode = 'DL002';
  end if;
  if v_status in ('completed', 'skipped') then
    raise exception 'this stop is already finished' using errcode = 'DL016';
  end if;
  if p_reason is null or p_reason not in ('traffic','weather','previous_stop_delay','hours_of_service','road_closure','other') then
    raise exception 'reason % is not one of the list', p_reason using errcode = 'DL017';
  end if;
  if p_eta is null or p_eta <= v_now or p_eta > v_now + interval '168 hours' then
    raise exception 'the new time must be later than now and within a week' using errcode = 'DL017';
  end if;

  insert into public.load_events (id, org_id, load_id, actor_user_id, actor_role, kind, payload, occurred_at)
  values (p_action_id, p_org, p_load, p_actor_user, 'driver', 'running_late',
          jsonb_build_object('driver_id', p_driver, 'stop_id', p_stop, 'eta', p_eta, 'reason', p_reason), v_now);
  return jsonb_build_object('status', 'recorded');
end;
$$;

comment on function public.driver_report_late(uuid, uuid, uuid, uuid, timestamptz, text, uuid, uuid, timestamptz) is
  'DF-10 (S8d): the driver''s "Running late" — a new time at an open stop and a reason from the list, one '
  'running_late event per outbox record. Returns {status: recorded | replayed | late_evidence}.';

revoke all on function public.driver_report_late(uuid, uuid, uuid, uuid, timestamptz, text, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.driver_report_late(uuid, uuid, uuid, uuid, timestamptz, text, uuid, uuid, timestamptz) to service_role;
