-- RW-W1b (REPAIR-WORKER-PLAN D-RW33): the three fields FleetPal needs on a work order live on the 360 order
--
-- ── WHY ─────────────────────────────────────────────────────────────────────────────────────────────
-- FleetPal will not hold a work order without a priority and a VMRS repair class, and it needs the time the
-- work began before the order leaves PENDING. Its live spec, read 2026-12-08 from
-- https://openapi.fleetpal.io/v1/openapi.json (info.version "v1"):
--   `WorkOrderRequest.required`  = ["priority", "repair_priority_class", "status", "unit"]
--   `WorkOrderPriorityEnum`      = HIGH | MEDIUM | LOW
--   `RepairPriorityClassEnum`    = SCHEDULED | NON_SCHEDULED | EMERGENCY
--                                  ("`SCHEDULED` planned work, `NON_SCHEDULED` unplanned, `EMERGENCY` roadside
--                                  or breakdown")
--   `WorkOrderOpenRequest.started` = date-time, "When work began. Required from PENDING."
--                                  (`POST /v1/work-orders/{id}/open`)
-- The value sets below are those enums word for word, never a list of our own (D-RW33). If FleetPal widens
-- an enum, the CHECKs here and the contract's lists move together in a new migration.
--
-- ── WHO SETS THEM, AND WHEN THEY MUST BE THERE ──────────────────────────────────────────────────────
-- All three may be empty on a draft and on an order awaiting approval. A drafter may PROPOSE values, but
-- never a default: lane R's breakdown proposes `EMERGENCY`; a bill proposes `NON_SCHEDULED` only if the
-- bill says so, and its printed work date as `started`. The approver confirms or changes them through
-- `edited`, and **`approved` is refused (RW004) while any of the three is empty** — so no approved order
-- reaches `fleetpal.open_work_order` (lane F) missing what FleetPal would refuse. Refusing at approval,
-- not at submit, is the ruling: the approver is the person who answers them.
--
-- ── HOW THE TWO WRITERS CHANGE ──────────────────────────────────────────────────────────────────────
-- `draft_repair_work_order` and `act_on_repair_work_order` are 0737's, replaced whole (same signatures, so
-- 0737's grants stand). The only changes: draft takes the three proposed values; `edited` changes the ones
-- present in its payload; `approved` asserts all three. Every other line is 0737's.
--
-- `started` must be an instant with its offset (OpenAPI `format: date-time` is RFC 3339 §5.6, where the
-- offset is mandatory). A bare date or a local time is refused (RW004) rather than read in the database's
-- time zone: our shops are in Central time and the server's zone is UTC, so a silent guess would be off by
-- five or six hours.
--
-- ── DEPLOY WINDOW ───────────────────────────────────────────────────────────────────────────────────
-- Nothing reads the new columns yet; their first reader (the drawer's pickers, the DTO, lane F's executor)
-- merges after this is on staging (`lint:migration-ordering`). Until then, code that approves (RW-W2's
-- route) is refused for an order without the three — that is the rule, and it ships switched off:
-- production held 0 `repair_work_orders` rows on 2026-12-08 (read-only count) and no worker drafts yet.

alter table public.repair_work_orders
  add column if not exists priority text
    check (priority is null or priority in ('HIGH', 'MEDIUM', 'LOW')),
  add column if not exists repair_priority_class text
    check (repair_priority_class is null or repair_priority_class in ('SCHEDULED', 'NON_SCHEDULED', 'EMERGENCY')),
  add column if not exists started timestamptz;

comment on column public.repair_work_orders.priority is
  'RW-W1b (D-RW33): FleetPal WorkOrderPriorityEnum (HIGH | MEDIUM | LOW). Empty on a draft; approval needs it.';
comment on column public.repair_work_orders.repair_priority_class is
  'RW-W1b (D-RW33): FleetPal RepairPriorityClassEnum (SCHEDULED | NON_SCHEDULED | EMERGENCY). Empty on a draft; approval needs it.';
comment on column public.repair_work_orders.started is
  'RW-W1b (D-RW33): when the work began (FleetPal work order `started`). Empty on a draft; approval needs it.';

-- Values outside FleetPal's enums are refused with RW004 (a 422 at the API) before the CHECK would answer 23514.
create or replace function public.repair_wo_check_fleetpal_fields(p_priority text, p_class text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_priority is not null and p_priority not in ('HIGH', 'MEDIUM', 'LOW') then
    raise exception 'missing_value: priority is HIGH, MEDIUM or LOW (FleetPal WorkOrderPriorityEnum)' using errcode = 'RW004';
  end if;
  if p_class is not null and p_class not in ('SCHEDULED', 'NON_SCHEDULED', 'EMERGENCY') then
    raise exception 'missing_value: repair_priority_class is SCHEDULED, NON_SCHEDULED or EMERGENCY (FleetPal RepairPriorityClassEnum)'
      using errcode = 'RW004';
  end if;
end;
$$;

-- Empty → null; an RFC 3339 instant with its offset → that instant; anything else → RW004.
create or replace function public.repair_wo_started(p_text text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v text := nullif(btrim(coalesce(p_text, '')), '');
begin
  if v is null then
    return null;
  end if;
  if v !~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|z|[+-]\d{2}(:?\d{2})?)$' then
    raise exception 'missing_value: started is a date and time with its offset, e.g. 2026-12-08T14:30:00-06:00' using errcode = 'RW004';
  end if;
  return v::timestamptz;
exception
  when datetime_field_overflow or invalid_datetime_format then
    raise exception 'missing_value: started is not a real date and time' using errcode = 'RW004';
end;
$$;

-- What `approved` asserts: all three, naming the ones missing so the drawer can say which.
create or replace function public.repair_wo_assert_fleetpal_fields(p_priority text, p_class text, p_started timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_missing text[] := array_remove(array[
    case when p_priority is null then 'priority' end,
    case when p_class is null then 'repair_priority_class' end,
    case when p_started is null then 'started' end], null);
begin
  if cardinality(v_missing) > 0 then
    raise exception 'missing_value: approving needs FleetPal''s % (D-RW33)', array_to_string(v_missing, ', ') using errcode = 'RW004';
  end if;
end;
$$;

-- ── the two writers: 0737 whole, plus the three fields ──────────────────────────────────────────────
create or replace function public.draft_repair_work_order(p_org uuid, p_actor uuid, p_run uuid, p_input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_in jsonb := coalesce(p_input, '{}'::jsonb);
  v_kind text := v_in->>'unit_kind';
  v_vehicle uuid := nullif(v_in->>'vehicle_id', '')::uuid;
  v_trailer uuid := nullif(v_in->>'trailer_id', '')::uuid;
  v_place text := nullif(v_in->>'work_place', '');
  v_location text := nullif(btrim(coalesce(v_in->>'fleetpal_vendor_location_id', '')), '');
  v_lines jsonb;
  v_estimate numeric := nullif(v_in->>'estimate', '')::numeric;
  v_source text := v_in->>'source';
  v_breakdown uuid := nullif(v_in->>'breakdown_id', '')::uuid;
  v_bill jsonb := case when jsonb_typeof(v_in->'bill') = 'object' then v_in->'bill' end;
  v_submit boolean := coalesce((v_in->>'submit')::boolean, false);
  v_priority text := nullif(btrim(coalesce(v_in->>'priority', '')), '');
  v_class text := nullif(btrim(coalesce(v_in->>'repair_priority_class', '')), '');
  v_started timestamptz;
  v_status text;
  v_id uuid;
begin
  perform public.repair_wo_check_actor(p_org, p_actor, p_run);
  if v_source is null or v_source not in ('bill', 'case', 'person') then
    raise exception 'missing_value: source must be bill, case or person' using errcode = 'RW004';
  end if;
  if v_source = 'person' and p_actor is null then
    raise exception 'invalid_action: a person''s draft is drafted by a person' using errcode = 'RW003';
  end if;
  perform public.repair_wo_check_unit(p_org, v_kind, v_vehicle, v_trailer);
  perform public.repair_wo_check_place(p_org, v_place, v_location);
  v_lines := public.repair_wo_clean_lines(v_in->'job_lines');
  -- A drafter may PROPOSE the three FleetPal fields, never default them (D-RW33): the approver confirms.
  perform public.repair_wo_check_fleetpal_fields(v_priority, v_class);
  v_started := public.repair_wo_started(v_in->>'started');
  if v_estimate is not null and (v_estimate < 0 or v_estimate <> round(v_estimate, 2)) then
    raise exception 'missing_value: an estimate is dollars and cents, not negative' using errcode = 'RW004';
  end if;
  if v_breakdown is not null and not exists (select 1 from public.breakdowns where id = v_breakdown and org_id = p_org) then
    raise exception 'not_found: breakdown % is not in organization %', v_breakdown, p_org using errcode = 'RW001';
  end if;
  if v_source = 'case' and v_breakdown is null then
    raise exception 'missing_value: a case''s draft names its breakdown' using errcode = 'RW004';
  end if;
  if v_bill is not null then
    perform public.repair_wo_check_bill(p_org, v_bill);
  elsif v_source = 'bill' then
    raise exception 'missing_value: a bill''s draft carries the bill' using errcode = 'RW004';
  end if;

  -- The same bill twice is one order: land on the live one.
  if v_bill is not null then
    select id into v_id from public.repair_work_orders
     where org_id = p_org and bill_sha256 = v_bill->>'sha256' and status not in ('rejected', 'cancelled');
    if found then
      return jsonb_build_object('id', v_id, 'created', false);
    end if;
  end if;

  v_status := case when v_submit then 'awaiting_approval' else 'draft' end;
  if v_submit then
    perform public.repair_wo_assert_whole(v_place, v_lines, v_estimate, (v_bill->>'amount')::numeric);
  end if;

  insert into public.repair_work_orders (
    org_id, unit_kind, vehicle_id, trailer_id, work_place, fleetpal_vendor_location_id, job_lines, estimate,
    bill_invoice_number, bill_invoice_date, bill_amount, bill_sha256, document_source_id,
    source, breakdown_id, drafted_by_kind, drafted_by_user, drafted_by_run, status,
    priority, repair_priority_class, started)
  values (
    p_org, v_kind, v_vehicle, v_trailer, v_place, v_location, v_lines, v_estimate,
    btrim(v_bill->>'invoice_number'), (v_bill->>'invoice_date')::date, (v_bill->>'amount')::numeric,
    v_bill->>'sha256', (v_bill->>'document_source_id')::uuid,
    v_source, v_breakdown, case when p_actor is not null then 'user' else 'run' end, p_actor, p_run, v_status,
    v_priority, v_class, v_started)
  returning id into v_id;
  insert into public.repair_work_order_events (org_id, work_order_id, kind, from_status, to_status, payload, actor_id, run_id)
  values (p_org, v_id, 'drafted', null, v_status,
          jsonb_strip_nulls(jsonb_build_object('source', v_source, 'breakdown_id', v_breakdown,
            'bill_sha256', v_bill->>'sha256', 'submitted', v_submit,
            'priority', v_priority, 'repair_priority_class', v_class, 'started', v_started)),
          p_actor, p_run);
  return jsonb_build_object('id', v_id, 'created', true, 'status', v_status, 'version', 1);
exception
  -- Two drafts of one bill at the same moment: the unique index lets one in; the other lands on it.
  when unique_violation then
    select id into v_id from public.repair_work_orders
     where org_id = p_org and bill_sha256 = v_bill->>'sha256' and status not in ('rejected', 'cancelled');
    return jsonb_build_object('id', v_id, 'created', false);
end;
$$;

create or replace function public.act_on_repair_work_order(
  p_org uuid, p_actor uuid, p_run uuid, p_id uuid, p_version integer, p_action text, p_payload jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  r public.repair_work_orders%rowtype;
  v_to text;
  v_text text;
  v_kind text;
  v_vehicle uuid;
  v_trailer uuid;
  v_place text;
  v_location text;
  v_lines jsonb;
  v_estimate numeric;
  v_bill jsonb;
  v_key text;
  v_val text;
  v_jobs jsonb;
  v_priority text;
  v_class text;
  v_started timestamptz;
begin
  perform public.repair_wo_check_actor(p_org, p_actor, p_run);
  select * into r from public.repair_work_orders where id = p_id and org_id = p_org for update;
  if not found then
    raise exception 'not_found: work order % does not exist in org %', p_id, p_org using errcode = 'RW001';
  end if;
  if r.version <> coalesce(p_version, -1) then
    raise exception 'conflict: work order % is at version %, expected %', p_id, r.version, p_version using errcode = 'RW002';
  end if;
  if r.status in ('completed', 'rejected', 'cancelled') then
    raise exception 'invalid_action: work order % is %', p_id, r.status using errcode = 'RW003';
  end if;
  if p_action in ('approved', 'rejected', 'cancelled', 'note') and p_actor is null then
    raise exception 'invalid_action: % is a person''s act', p_action using errcode = 'RW003';
  end if;

  v_to := case p_action
    when 'edited' then case when r.status in ('draft', 'awaiting_approval') then r.status end
    when 'submitted' then case when r.status = 'draft' then 'awaiting_approval' end
    when 'bill_attached' then case when r.status in ('draft', 'awaiting_approval', 'approved', 'in_fleetpal') then r.status end
    when 'approved' then case when r.status = 'awaiting_approval' then 'approved' end
    when 'rejected' then case when r.status = 'awaiting_approval' then 'rejected' end
    when 'cancelled' then case when r.status in ('draft', 'awaiting_approval')
                               or (r.status = 'approved' and r.fleetpal_work_order_id is null) then 'cancelled' end
    when 'fleetpal_recorded' then case when r.status in ('approved', 'in_fleetpal', 'completed') then r.status end
    when 'completed' then case when r.status = 'in_fleetpal' then 'completed' end
    when 'note' then r.status
  end;
  if v_to is null then
    raise exception 'invalid_action: % is not possible on a work order that is %', p_action, r.status using errcode = 'RW003';
  end if;

  if p_action = 'edited' then
    -- Only the keys present change; a unit is changed whole (kind + its id).
    v_kind := coalesce(v_payload->>'unit_kind', r.unit_kind);
    v_vehicle := case when v_payload ? 'unit_kind' then nullif(v_payload->>'vehicle_id', '')::uuid else r.vehicle_id end;
    v_trailer := case when v_payload ? 'unit_kind' then nullif(v_payload->>'trailer_id', '')::uuid else r.trailer_id end;
    v_place := case when v_payload ? 'work_place' then nullif(v_payload->>'work_place', '') else r.work_place end;
    v_location := case when v_payload ? 'work_place' or v_payload ? 'fleetpal_vendor_location_id'
                       then nullif(btrim(coalesce(v_payload->>'fleetpal_vendor_location_id', '')), '')
                       else r.fleetpal_vendor_location_id end;
    v_lines := case when v_payload ? 'job_lines' then public.repair_wo_clean_lines(v_payload->'job_lines') else r.job_lines end;
    v_estimate := case when v_payload ? 'estimate' then nullif(v_payload->>'estimate', '')::numeric else r.estimate end;
    v_priority := case when v_payload ? 'priority' then nullif(btrim(coalesce(v_payload->>'priority', '')), '') else r.priority end;
    v_class := case when v_payload ? 'repair_priority_class'
                    then nullif(btrim(coalesce(v_payload->>'repair_priority_class', '')), '') else r.repair_priority_class end;
    v_started := case when v_payload ? 'started' then public.repair_wo_started(v_payload->>'started') else r.started end;
    perform public.repair_wo_check_fleetpal_fields(v_priority, v_class);
    perform public.repair_wo_check_unit(p_org, v_kind, v_vehicle, v_trailer);
    perform public.repair_wo_check_place(p_org, v_place, v_location);
    if v_estimate is not null and (v_estimate < 0 or v_estimate <> round(v_estimate, 2)) then
      raise exception 'missing_value: an estimate is dollars and cents, not negative' using errcode = 'RW004';
    end if;
    if r.status = 'awaiting_approval' then
      perform public.repair_wo_assert_whole(v_place, v_lines, v_estimate, r.bill_amount);
    end if;
    update public.repair_work_orders
       set unit_kind = v_kind, vehicle_id = v_vehicle, trailer_id = v_trailer, work_place = v_place,
           fleetpal_vendor_location_id = v_location, job_lines = v_lines, estimate = v_estimate,
           priority = v_priority, repair_priority_class = v_class, started = v_started
     where id = p_id;
  elsif p_action = 'submitted' then
    perform public.repair_wo_assert_whole(r.work_place, r.job_lines, r.estimate, r.bill_amount);
  elsif p_action = 'bill_attached' then
    if r.bill_sha256 is not null then
      raise exception 'invalid_action: work order % already carries a bill', p_id using errcode = 'RW003';
    end if;
    v_bill := v_payload;
    perform public.repair_wo_check_bill(p_org, v_bill);
    if exists (select 1 from public.repair_work_orders
                where org_id = p_org and bill_sha256 = v_bill->>'sha256' and status not in ('rejected', 'cancelled')) then
      raise exception 'duplicate: this bill is already on another open work order' using errcode = 'RW007';
    end if;
    -- Q-RW13: above what was approved, it goes back to the approver with both figures.
    if r.status in ('approved', 'in_fleetpal') and (v_bill->>'amount')::numeric > r.approved_amount then
      v_to := 'awaiting_approval';
    end if;
    update public.repair_work_orders
       set bill_invoice_number = btrim(v_bill->>'invoice_number'), bill_invoice_date = (v_bill->>'invoice_date')::date,
           bill_amount = (v_bill->>'amount')::numeric, bill_sha256 = v_bill->>'sha256',
           document_source_id = (v_bill->>'document_source_id')::uuid
     where id = p_id;
  elsif p_action = 'approved' then
    perform public.repair_wo_assert_whole(r.work_place, r.job_lines, r.estimate, r.bill_amount);
    -- FleetPal refuses a work order without them, so nothing is approved that FleetPal would refuse (D-RW33).
    perform public.repair_wo_assert_fleetpal_fields(r.priority, r.repair_priority_class, r.started);
    -- greatest() ignores nulls: what was approved is the larger figure the approver saw.
    update public.repair_work_orders
       set approved_by = p_actor, approved_at = now(), approved_amount = greatest(r.estimate, r.bill_amount)
     where id = p_id;
  elsif p_action in ('rejected', 'cancelled') then
    v_text := nullif(btrim(coalesce(v_payload->>'reason', '')), '');
    if p_action = 'rejected' and v_text is null then
      raise exception 'missing_value: rejecting needs a reason' using errcode = 'RW004';
    end if;
    if v_text is not null and length(v_text) > 500 then
      raise exception 'missing_value: a reason is at most 500 characters' using errcode = 'RW004';
    end if;
    -- The reason is written with the status below: `repair_work_orders_rejected_has_reason` holds between every two.
  elsif p_action = 'fleetpal_recorded' then
    -- Ids are recorded once: the same id again is a no-op, a DIFFERENT one is refused (lookup-first, D-RW8 —
    -- two FleetPal records for one 360 order is exactly the duplicate the lookup exists to prevent).
    foreach v_key in array array['work_order_id', 'purchase_order_id', 'invoice_id'] loop
      v_val := nullif(btrim(coalesce(v_payload->>v_key, '')), '');
      if v_val is not null then
        if (v_key = 'work_order_id' and r.fleetpal_work_order_id is not null and r.fleetpal_work_order_id <> v_val)
           or (v_key = 'purchase_order_id' and r.fleetpal_purchase_order_id is not null and r.fleetpal_purchase_order_id <> v_val)
           or (v_key = 'invoice_id' and r.fleetpal_invoice_id is not null and r.fleetpal_invoice_id <> v_val) then
          raise exception 'fleetpal_conflict: work order % already records a different FleetPal %', p_id, v_key using errcode = 'RW006';
        end if;
      end if;
    end loop;
    v_jobs := coalesce(v_payload->'job_ids', '{}'::jsonb);
    if jsonb_typeof(v_jobs) <> 'object' then
      raise exception 'missing_value: job_ids is {"<line index>": "<id>"}' using errcode = 'RW004';
    end if;
    for v_key, v_val in select key, value #>> '{}' from jsonb_each(v_jobs) loop
      if v_key !~ '^[0-9]{1,2}$' or v_key::int >= jsonb_array_length(r.job_lines)
         or nullif(btrim(coalesce(v_val, '')), '') is null then
        raise exception 'missing_value: job_ids key % is not a job line, or its id is empty', v_key using errcode = 'RW004';
      end if;
      if r.fleetpal_job_ids ? v_key and r.fleetpal_job_ids->>v_key <> btrim(v_val) then
        raise exception 'fleetpal_conflict: job line % already records a different FleetPal job', v_key using errcode = 'RW006';
      end if;
    end loop;
    if not (v_payload ?| array['work_order_id', 'purchase_order_id', 'invoice_id', 'job_ids']) then
      raise exception 'missing_value: record at least one FleetPal id' using errcode = 'RW004';
    end if;
    update public.repair_work_orders
       set fleetpal_work_order_id = coalesce(fleetpal_work_order_id, nullif(btrim(coalesce(v_payload->>'work_order_id', '')), '')),
           fleetpal_purchase_order_id = coalesce(fleetpal_purchase_order_id, nullif(btrim(coalesce(v_payload->>'purchase_order_id', '')), '')),
           fleetpal_invoice_id = coalesce(fleetpal_invoice_id, nullif(btrim(coalesce(v_payload->>'invoice_id', '')), '')),
           fleetpal_job_ids = fleetpal_job_ids || (select coalesce(jsonb_object_agg(key, btrim(value #>> '{}')), '{}'::jsonb) from jsonb_each(v_jobs))
     where id = p_id
     returning * into r;
    if r.status = 'approved' and r.fleetpal_work_order_id is not null then
      v_to := 'in_fleetpal';
    end if;
  elsif p_action = 'note' then
    v_text := nullif(btrim(coalesce(v_payload->>'note', '')), '');
    if v_text is null or length(v_text) > 1000 then
      raise exception 'missing_value: a note needs words, at most 1000 characters' using errcode = 'RW004';
    end if;
  end if;

  -- Status and the close fields move in ONE statement: the `_whole` checks hold between every two.
  update public.repair_work_orders
     set status = v_to,
         version = version + 1,
         rejected_reason = case when p_action = 'rejected' then v_text else rejected_reason end,
         cancel_reason = case when p_action = 'cancelled' then v_text else cancel_reason end,
         closed_at = case when v_to in ('completed', 'rejected', 'cancelled') then now() else closed_at end,
         closed_by = case when v_to in ('completed', 'rejected', 'cancelled') then p_actor else closed_by end
   where id = p_id;
  insert into public.repair_work_order_events (org_id, work_order_id, kind, from_status, to_status, payload, actor_id, run_id)
  values (p_org, p_id, p_action, r.status, v_to, v_payload, p_actor, p_run);
  return jsonb_build_object('id', p_id, 'status', v_to, 'version', r.version + 1);
exception
  when unique_violation then
    raise exception 'duplicate: this bill is already on another open work order' using errcode = 'RW007';
end;
$$;

revoke all on function public.repair_wo_check_fleetpal_fields(text, text) from public, anon, authenticated;
revoke all on function public.repair_wo_started(text) from public, anon, authenticated;
revoke all on function public.repair_wo_assert_fleetpal_fields(text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.draft_repair_work_order(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.act_on_repair_work_order(uuid, uuid, uuid, uuid, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.draft_repair_work_order(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.act_on_repair_work_order(uuid, uuid, uuid, uuid, integer, text, jsonb) to service_role;
