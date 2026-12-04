-- 0716 — a stop's papers may be posted while the driver is still there (LOAD-WIZARD-PLAN Q-LW8, owner ruling
-- 2026-12-04: "post each page as it is photographed; no hard lock yet").
--
-- ── THE GAP ─────────────────────────────────────────────────────────────────────────────────────
-- The phone uploads a stop's photos, and the server reads them, only when the driver posts the stop — Complete, or a
-- late photo afterwards (`meLoads.ts` `readDocumentsAfter`). So "page 3 is missing" (W7c) can only be asked after the
-- driver has left. `driver_add_stop_photos` (0645, 0661) refused any stop that was not completed.
--
-- ── THE CHANGE ──────────────────────────────────────────────────────────────────────────────────
-- The same function, one gate wider: an `arrived` stop takes photos as well. Everything else is 0661's, verbatim —
-- access ('current' or 'late', flagged), the per-driver path prefix, `on conflict (id) do nothing`, the
-- `stop_photo_added` event. Complete is already safe with pages posted before it: it inserts with
-- `on conflict (id) do nothing` and its required-photo check counts the stop's photos, whoever posted them.
--
-- Rejected: a separate "pre-complete photos" function — two doors to one table, and the late path's rules would
-- have to be kept equal by hand.
--
-- ── DEPLOY WINDOW ───────────────────────────────────────────────────────────────────────────────
-- Same signature; old code never posts to an arrived stop, so it cannot tell the difference. The phone's first use
-- ships in a later merge (`lint:migration-ordering`).
--
-- Pinned by supabase/tests/driver-photos-before-complete.test.mjs.

create or replace function public.driver_add_stop_photos(
  p_org         uuid,
  p_driver      uuid,
  p_load        uuid,
  p_stop        uuid,
  p_photos      jsonb,                                   -- [{id, slot, storage_path, captured_at, sha256}, ...]
  p_actor_user  uuid        default null,
  p_occurred_at timestamptz default null
) returns integer                                        -- how many photos this call added
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_load_status  text;
  v_source       text;
  v_access       text;
  v_stop_status  text;
  v_stop_seq     integer;
  v_completed_at timestamptz;
  v_prefix       text := p_org::text || '/' || p_driver::text || '/';
  v_added        integer;
  v_slots        text[];
begin
  v_load_status := public.assert_driver_load(p_org, p_driver, p_load);
  v_access := public.driver_load_access(p_org, p_driver, p_load);
  select l.source into v_source from public.loads l where l.id = p_load and l.org_id = p_org;

  select s.status, s.seq, s.completed_at
    into v_stop_status, v_stop_seq, v_completed_at
    from public.load_stops s
   where s.id = p_stop and s.load_id = p_load;
  if v_stop_seq is null then
    raise exception 'stop not found on this load' using errcode = 'DL005';
  end if;
  -- Manual: 0645's gate. McLeod: assert_driver_load admitted 'current' (one of 0655's five statuses)
  -- or 'late' (stored and flagged below).
  if v_source <> 'tms' and v_load_status not in ('in_transit', 'delivered') then
    raise exception 'cannot add photos in load status %', v_load_status using errcode = 'DL003';
  end if;
  -- 0716 (Q-LW8): an ARRIVED stop takes its pages too, so the reader runs while the driver is still at the dock.
  -- A completed stop keeps 0645's 14-day window; a stop not yet arrived, or skipped, takes none.
  if v_stop_status = 'arrived' then
    null;
  elsif v_stop_status <> 'completed' then
    raise exception 'photos go on an arrived or completed stop (this one is %)', v_stop_status using errcode = 'DL003';
  elsif v_completed_at is null or v_completed_at < now() - interval '14 days' then
    raise exception 'this stop finished more than 14 days ago' using errcode = 'DL007';
  end if;

  if jsonb_typeof(p_photos) is distinct from 'array' or jsonb_array_length(p_photos) = 0 then
    raise exception 'no photos to add' using errcode = 'DL010';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_photos) elem
     where coalesce(btrim(elem->>'slot'), '') = ''
        or coalesce(elem->>'storage_path', '') not like v_prefix || '%'
        or coalesce(elem->>'id', '') = ''
  ) then
    raise exception 'each photo needs an id, a slot and a path under this driver' using errcode = 'DL010';
  end if;

  with added as (
    insert into public.load_stop_photos (id, org_id, load_id, stop_id, driver_id, slot, storage_path, captured_at, sha256)
    select
      (elem->>'id')::uuid,
      p_org,
      p_load,
      p_stop,
      p_driver,
      elem->>'slot',
      elem->>'storage_path',
      nullif(elem->>'captured_at', '')::timestamptz,
      nullif(elem->>'sha256', '')
    from jsonb_array_elements(p_photos) elem
    on conflict (id) do nothing
    returning slot
  )
  select count(*)::integer, array_agg(distinct slot order by slot) into v_added, v_slots from added;

  if v_added > 0 then
    insert into public.load_events (org_id, load_id, actor_user_id, actor_role, kind, payload, occurred_at)
    values (p_org, p_load, p_actor_user, 'driver', 'stop_photo_added',
            jsonb_build_object('stop_id', p_stop, 'seq', v_stop_seq, 'photos', v_added, 'slots', to_jsonb(v_slots),
                               'driver_id', p_driver)
              || case when v_access = 'late'
                      then jsonb_build_object('late_evidence', true, 'late_reason', 'not_current_driver')
                      else '{}'::jsonb end,
            coalesce(p_occurred_at, now()));
  end if;

  return v_added;
end;
$$;


comment on function public.driver_add_stop_photos(uuid, uuid, uuid, uuid, jsonb, uuid, timestamptz) is
  'Adds photos to an ARRIVED or COMPLETED stop without moving it; returns how many were new (0645, D-DV30; McLeod '
  'access and the sha256 since 0661; arrived since 0716, Q-LW8).';

revoke all on function public.driver_add_stop_photos(uuid, uuid, uuid, uuid, jsonb, uuid, timestamptz) from public, anon, authenticated;
