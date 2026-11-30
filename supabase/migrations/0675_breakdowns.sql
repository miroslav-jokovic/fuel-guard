-- 0675 — Breakdowns: the case a broken-down truck or trailer opens (REPAIR-SEARCH-PLAN.md RS5a, D-IRS2, D-S360-9)
--
-- ── WHY ITS OWN CASE (owner ruling Q-IRS10, 2026-11-30) ─────────────────────────────────────────────
-- A breakdown is not a follow-up line: a follow-up is born from repeating Samsara warnings and its rule
-- model, keys and "looks fixed after 24 h" logic are all warning-shaped (plan §2.2 B1). So the follow-up
-- keeps its job, its drawer gets "Find repair", and that opens THIS case — which the truck page, the
-- Breakdowns list and (later) the driver app open too. One system; D-DA6 was amended to say so.
--
-- ── ONE DOOR EACH WAY, LIKE THE FOLLOW-UP DESK (0665) ───────────────────────────────────────────────
-- `open_breakdown` opens a case or returns the unit's open one — a dispatcher who presses "Report
-- breakdown" on a truck that already has one lands on it instead of a duplicate (the partial unique
-- index makes a second impossible anyway). `act_on_breakdown` is the only way a case moves: validated,
-- versioned (a stale screen gets `conflict`, never a silent overwrite), and every act is an append-only
-- `breakdown_events` row with its person. SQLSTATEs: BD001 not found · BD002 version conflict ·
-- BD003 invalid action for the status · BD004 bad or missing value.
--
-- ── WHAT AN EVENT MAY HOLD ───────────────────────────────────────────────────────────────────────────
-- Our own facts: shop ids, the order they were shown in and why ("used_before", "chain"), the call result,
-- the channel a message went on. Never a third party's text — HERE, Google, TruckDown and Brave content is
-- not ours to keep (D-IRS4, plan §8.6), which is also why the payload is capped at 4 KB: a search result
-- page pasted in whole would not fit.
--
-- RLS on both with no client policy: the web reads through the API (`roadrepair`), which checks the
-- Dispatch OR Maintenance section (D-IRS6).

-- ── THE SWITCH (plan §9.4) ───────────────────────────────────────────────────────────────────────────
-- A module of its own, `roadrepair`, off until the platform console turns it on for a carrier: the shadow
-- and pilot run on one carrier first, and switching it off hides every Breakdowns screen again. The CHECK is
-- widened here, in the same merge as `MODULE_KEYS` (`moduleKeysCheck.test.ts` holds the two equal); widening
-- it cannot refuse anything old code writes.
alter table public.org_modules drop constraint if exists org_modules_key_check;
alter table public.org_modules add constraint org_modules_key_check check (module_key = any (array[
  'hazmatguard', 'training', 'messages', 'notifications', 'dispatch', 'navigation', 'chat_ai', 'roadrepair'
]));

create table if not exists public.breakdowns (
  id                      uuid primary key default gen_random_uuid(),
  org_id                  uuid not null references public.organizations(id) on delete cascade,
  unit_kind               text not null check (unit_kind in ('truck', 'trailer')),
  vehicle_id              uuid references public.vehicles(id),
  trailer_id              uuid references public.trailers(id),
  -- Where the case was opened from. `follow_up` carries the follow-up it came from.
  opened_from             text not null check (opened_from in ('follow_up', 'unit_page', 'list', 'driver_app')),
  follow_up_id            uuid references public.follow_ups(id),
  -- The problem chips (`packages/shared/src/roadRepair/chips.ts`, RS6). Empty until somebody says.
  problem_chips           text[] not null default '{}',
  problem_note            text check (problem_note is null or length(problem_note) <= 500),
  -- Null until somebody answers: "I don't know yet" is not "no".
  can_move                boolean,
  loaded                  boolean,
  hazmat                  boolean,
  reefer_running          boolean,
  -- Where the search starts from, and how we know. Kept with the case because the truck moves on (or is
  -- towed) and the case must still say where it was when the shop was chosen.
  origin_lat              double precision,
  origin_lng              double precision,
  origin_source           text check (origin_source in ('samsara_stored', 'samsara_live', 'manual')),
  origin_at               timestamptz,
  status                  text not null default 'open'
                            check (status in ('open', 'shop_chosen', 'driver_sent', 'in_repair', 'closed')),
  chosen_shop_id          uuid references public.repair_shops(id),
  fleetpal_work_order_id  text,
  close_reason            text check (close_reason in ('repaired_on_road', 'repaired_in_shop', 'towed_in', 'not_needed', 'duplicate')),
  opened_by               uuid references auth.users(id),
  closed_at               timestamptz,
  closed_by               uuid references auth.users(id),
  version                 integer not null default 1,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint breakdowns_one_unit check (
    (unit_kind = 'truck' and vehicle_id is not null and trailer_id is null)
    or (unit_kind = 'trailer' and trailer_id is not null and vehicle_id is null)
  ),
  constraint breakdowns_follow_up_when_from_one check ((opened_from = 'follow_up') = (follow_up_id is not null)),
  constraint breakdowns_origin_whole check (
    (origin_lat is null and origin_lng is null and origin_source is null and origin_at is null)
    or (origin_lat is not null and origin_lng is not null and origin_source is not null and origin_at is not null
        and origin_lat between -90 and 90 and origin_lng between -180 and 180)
  ),
  constraint breakdowns_closed_whole check ((status = 'closed') = (closed_at is not null and close_reason is not null)),
  constraint breakdowns_shop_when_chosen check (status not in ('shop_chosen', 'driver_sent') or chosen_shop_id is not null)
);

comment on table public.breakdowns is
  'RS5a (REPAIR-SEARCH-PLAN, D-IRS2): one case per broken-down truck or trailer — where it was, what is wrong, the shop chosen, the FleetPal work order, how it ended. Moves only through act_on_breakdown; every act is a breakdown_events row.';

-- One open case per unit — a second "Report breakdown" lands on the first.
create unique index if not exists uq_breakdowns_open_vehicle on public.breakdowns (org_id, vehicle_id) where status <> 'closed' and vehicle_id is not null;
create unique index if not exists uq_breakdowns_open_trailer on public.breakdowns (org_id, trailer_id) where status <> 'closed' and trailer_id is not null;
create index if not exists idx_breakdowns_org_status on public.breakdowns (org_id, status, updated_at desc);

alter table public.breakdowns enable row level security;

create trigger trg_breakdowns_updated before update on public.breakdowns
  for each row execute function set_updated_at();
create trigger trg_breakdowns_org_immutable before update on public.breakdowns
  for each row execute function forbid_org_change();

create table if not exists public.breakdown_events (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations(id) on delete cascade,
  breakdown_id  uuid not null references public.breakdowns(id),
  kind          text not null check (kind in (
                  'opened', 'located', 'described', 'searched', 'called', 'chosen', 'sent_to_driver',
                  'linked_work_order', 'note', 'closed')),
  from_status   text,
  to_status     text not null,
  payload       jsonb not null default '{}'::jsonb check (octet_length(payload::text) <= 4096),
  actor_id      uuid references auth.users(id),
  created_at    timestamptz not null default now()
);

comment on table public.breakdown_events is
  'RS5a (REPAIR-SEARCH-PLAN, D-IRS2): append-only record of every act on a breakdown — who searched, called, chose, sent, linked and closed, and when. Our own facts only (D-IRS4); 4 KB per row.';

create index if not exists idx_breakdown_events_case on public.breakdown_events (org_id, breakdown_id, created_at);

alter table public.breakdown_events enable row level security;

create or replace function public.guard_breakdown_events_append_only()
returns trigger language plpgsql as $$
begin
  raise exception 'breakdown_events is append-only: a correction is a new event' using errcode = 'BD005';
end;
$$;

drop trigger if exists trg_breakdown_events_append_only on public.breakdown_events;
create trigger trg_breakdown_events_append_only before update or delete on public.breakdown_events
  for each row execute function public.guard_breakdown_events_append_only();

-- ── open: a case for a unit, or the one it already has ──────────────────────────────────────────────
create or replace function public.open_breakdown(p_org uuid, p_actor uuid, p_input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_kind text := p_input->>'unit_kind';
  v_vehicle uuid := nullif(p_input->>'vehicle_id', '')::uuid;
  v_trailer uuid := nullif(p_input->>'trailer_id', '')::uuid;
  v_from text := coalesce(p_input->>'opened_from', 'list');
  v_follow uuid := nullif(p_input->>'follow_up_id', '')::uuid;
  v_id uuid;
begin
  if p_actor is null then
    raise exception 'missing_value: a breakdown is opened by a person' using errcode = 'BD004';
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
  if v_follow is not null and not exists (select 1 from public.follow_ups where id = v_follow and org_id = p_org) then
    raise exception 'not_found: follow-up % is not in organization %', v_follow, p_org using errcode = 'BD001';
  end if;

  -- The unit's open case, if any — opening twice is landing on the first.
  select id into v_id from public.breakdowns
   where org_id = p_org and status <> 'closed'
     and ((v_vehicle is not null and vehicle_id = v_vehicle) or (v_trailer is not null and trailer_id = v_trailer))
   for update;
  if found then
    return jsonb_build_object('id', v_id, 'created', false);
  end if;

  insert into public.breakdowns (org_id, unit_kind, vehicle_id, trailer_id, opened_from, follow_up_id, opened_by)
  values (p_org, v_kind, v_vehicle, v_trailer, case when v_follow is null and v_from = 'follow_up' then 'list' else v_from end,
          v_follow, p_actor)
  returning id into v_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, actor_id)
  values (p_org, v_id, 'opened', null, 'open',
          jsonb_strip_nulls(jsonb_build_object('opened_from', v_from, 'follow_up_id', v_follow)), p_actor);
  return jsonb_build_object('id', v_id, 'created', true);
exception
  -- Two people pressing at the same moment: the unique index lets one in; the other lands on it.
  when unique_violation then
    select id into v_id from public.breakdowns
     where org_id = p_org and status <> 'closed'
       and ((v_vehicle is not null and vehicle_id = v_vehicle) or (v_trailer is not null and trailer_id = v_trailer));
    return jsonb_build_object('id', v_id, 'created', false);
end;
$$;

-- ── act: the only way a case moves ──────────────────────────────────────────────────────────────────
-- Which acts each status takes:
--   located, described, searched, called, note — any open status, no move
--   chosen             — open, shop_chosen, driver_sent → shop_chosen (re-choosing is allowed until closed)
--   sent_to_driver     — shop_chosen, driver_sent → driver_sent
--   linked_work_order  — shop_chosen, driver_sent, in_repair → in_repair
--   closed             — any open status → closed (a reason is required)
create or replace function public.act_on_breakdown(
  p_org uuid, p_actor uuid, p_id uuid, p_version integer, p_action text, p_payload jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_version int;
  v_to text;
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_shop uuid;
  v_lat double precision;
  v_lng double precision;
  v_src text;
  v_reason text;
  v_chips text[];
begin
  if p_actor is null then
    raise exception 'missing_value: an act on a breakdown names its person' using errcode = 'BD004';
  end if;
  select status, version into v_status, v_version from public.breakdowns where id = p_id and org_id = p_org for update;
  if not found then
    raise exception 'not_found: breakdown % does not exist in org %', p_id, p_org using errcode = 'BD001';
  end if;
  if v_version <> coalesce(p_version, -1) then
    raise exception 'conflict: breakdown % is at version %, expected %', p_id, v_version, p_version using errcode = 'BD002';
  end if;
  if v_status = 'closed' then
    raise exception 'invalid_action: breakdown % is closed', p_id using errcode = 'BD003';
  end if;

  v_to := case p_action
    when 'located' then v_status
    when 'described' then v_status
    when 'searched' then v_status
    when 'called' then v_status
    when 'note' then v_status
    when 'chosen' then 'shop_chosen'
    when 'sent_to_driver' then case when v_status in ('shop_chosen', 'driver_sent') then 'driver_sent' end
    when 'linked_work_order' then case when v_status in ('shop_chosen', 'driver_sent', 'in_repair') then 'in_repair' end
    when 'closed' then 'closed'
  end;
  if v_to is null then
    raise exception 'invalid_action: % is not possible on a breakdown that is %', p_action, v_status using errcode = 'BD003';
  end if;

  if p_action = 'located' then
    v_lat := (v_payload->>'lat')::double precision;
    v_lng := (v_payload->>'lng')::double precision;
    v_src := v_payload->>'source';
    -- `v_src is null` spelled out: `null not in (...)` is NULL, and IF on NULL does not raise (caught by the matrix).
    if v_lat is null or v_lng is null or v_src is null or v_src not in ('samsara_stored', 'samsara_live', 'manual') then
      raise exception 'missing_value: a location needs lat, lng and its source' using errcode = 'BD004';
    end if;
    update public.breakdowns
       set origin_lat = v_lat, origin_lng = v_lng, origin_source = v_src,
           origin_at = coalesce(nullif(v_payload->>'at', '')::timestamptz, now())
     where id = p_id;
  elsif p_action = 'described' then
    select coalesce(array_agg(value), '{}') into v_chips from jsonb_array_elements_text(coalesce(v_payload->'chips', '[]'::jsonb));
    update public.breakdowns
       set problem_chips = v_chips,
           problem_note = nullif(btrim(coalesce(v_payload->>'note', '')), ''),
           can_move = (v_payload->>'can_move')::boolean,
           loaded = (v_payload->>'loaded')::boolean,
           hazmat = (v_payload->>'hazmat')::boolean,
           reefer_running = (v_payload->>'reefer_running')::boolean
     where id = p_id;
  elsif p_action in ('chosen', 'called') then
    v_shop := nullif(v_payload->>'shop_id', '')::uuid;
    if v_shop is null or not exists (select 1 from public.repair_shops where id = v_shop and org_id = p_org) then
      raise exception 'not_found: shop % is not in organization %', v_shop, p_org using errcode = 'BD001';
    end if;
    if p_action = 'chosen' then
      update public.breakdowns set chosen_shop_id = v_shop where id = p_id;
    end if;
  elsif p_action = 'linked_work_order' then
    if nullif(btrim(coalesce(v_payload->>'work_order_id', '')), '') is null then
      raise exception 'missing_value: which FleetPal work order' using errcode = 'BD004';
    end if;
    update public.breakdowns set fleetpal_work_order_id = btrim(v_payload->>'work_order_id') where id = p_id;
  elsif p_action = 'closed' then
    v_reason := v_payload->>'reason';
    if v_reason is null or v_reason not in ('repaired_on_road', 'repaired_in_shop', 'towed_in', 'not_needed', 'duplicate') then
      raise exception 'missing_value: closing needs a reason' using errcode = 'BD004';
    end if;
  elsif p_action = 'note' then
    if nullif(btrim(coalesce(v_payload->>'note', '')), '') is null then
      raise exception 'missing_value: a note needs words' using errcode = 'BD004';
    end if;
  end if;

  -- Status and the close fields move in ONE statement: `breakdowns_closed_whole` holds between every two.
  update public.breakdowns
     set status = v_to,
         version = version + 1,
         close_reason = case when p_action = 'closed' then v_reason else close_reason end,
         closed_at = case when p_action = 'closed' then now() else closed_at end,
         closed_by = case when p_action = 'closed' then p_actor else closed_by end
   where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, actor_id)
  values (p_org, p_id, p_action, v_status, v_to, v_payload, p_actor);
  return jsonb_build_object('id', p_id, 'status', v_to, 'version', v_version + 1);
end;
$$;

revoke all on function public.open_breakdown(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.act_on_breakdown(uuid, uuid, uuid, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.open_breakdown(uuid, uuid, jsonb) to service_role;
grant execute on function public.act_on_breakdown(uuid, uuid, uuid, integer, text, jsonb) to service_role;
