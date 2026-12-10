-- RW-W9 (REPAIR-WORKER-PLAN, MAIN's audit rulings 2026-12-09 for lane W: W#3, W#8, W#10): an order FleetPal already
-- holds keeps 360 and FleetPal in step, and one breakdown case is one live 360 order.
--
-- ── WHY ─────────────────────────────────────────────────────────────────────────────────────────────
-- Lane W's audit (origin/main ac49693a2) found three holes in the doors 0737/0742/0752 built:
-- • W#3: a bill above the approved amount sends an `in_fleetpal` order back to `awaiting_approval` (0737, Q-RW13) with
--   its FleetPal work order id still on it. In that state `rejected`, `cancelled` and `edited` were allowed — so 360
--   could say "rejected" or "cancelled" (and free the FleetPal work order for a second live order, 0752's index) or
--   change the unit and lines while FleetPal still held the order as it was first approved. 0737 refused cancelling
--   only while the order was `approved` with a FleetPal work order. Now all three are refused once FleetPal holds it.
-- • W#10: lane F may write FleetPal and, before it records the ids, a bill sends the order back. `fleetpal_recorded`
--   was refused in `awaiting_approval` (RW003), so FleetPal held a work order 360 had not recorded. Now it is recorded
--   on an order that was approved before; the status stays `awaiting_approval` (only an approved order moves to
--   `in_fleetpal`, 0742).
-- • W#8: one live order per breakdown case (D-RW50) was a read-then-insert in the API
--   (`repairWorkOrders.ts` liveOrderForBreakdown). Now a partial unique index holds it, like 0737's per bill, and the
--   draft door lands a second draft of the same case on the first (`created: false`) — before and at the index.
--
-- ── WHAT "ALREADY OPEN IN FLEETPAL" MEANS HERE ──────────────────────────────────────────────────────
-- An order holding a FleetPal work order id AND approved before (`approved_at` set; a send-back keeps it, the next
-- approval overwrites it). Not the id alone: since 0752 a bill's draft may carry the work order a shop opened in
-- FleetPal itself (D-RW52), and that draft's approver must still edit it — 0742's three fields are set by the
-- approver through `edited` — and may reject it (0752's matrix: "a rejected order frees its FleetPal work order").
-- 360 rejecting such a draft leaves FleetPal as the shop left it, which is the point of rejecting it.
--
-- ── WHAT CHANGES ────────────────────────────────────────────────────────────────────────────────────
-- • `uq_repair_work_orders_live_breakdown` on (org_id, breakdown_id) while the order is not rejected or cancelled.
-- • `draft_repair_work_order`: 0752's, plus the breakdown landing (a pre-check, and the index's unique_violation).
-- • `act_on_repair_work_order`: 0752's, plus the edit/reject/cancel refusal and `fleetpal_recorded` after a send-back.
--   Every other line is 0752's.
--
-- ── DEPLOY WINDOW ───────────────────────────────────────────────────────────────────────────────────
-- No column added or dropped; same signatures, so 0752's grants stand and are restated below. Today's API already
-- lands a second draft of a case on the first (read-then-insert), so old code on new schema answers the same. The
-- index builds on production's 0 `repair_work_orders` rows (read-only count 2026-12-09).

create unique index if not exists uq_repair_work_orders_live_breakdown
  on public.repair_work_orders (org_id, breakdown_id)
  where breakdown_id is not null and status not in ('rejected', 'cancelled');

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
  v_fp_wo text;
  v_fp_po text;
  v_constraint text;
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
  -- A bill for work FleetPal already holds names that work order (D-RW52): stored at draft, never guessed.
  v_fp_wo := public.repair_wo_fleetpal_id(v_in, 'fleetpal_work_order_id');
  v_fp_po := public.repair_wo_fleetpal_id(v_in, 'fleetpal_purchase_order_id');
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
  -- One live order per breakdown case (D-RW50; 0760's index holds it): a second draft lands on the first, as a
  -- bill's does — also a bill's draft naming a case that already has an order, which the bills worker then attaches
  -- its bill to (`bill_attached`) instead of opening a second order.
  if v_breakdown is not null then
    select id into v_id from public.repair_work_orders
     where org_id = p_org and breakdown_id = v_breakdown and status not in ('rejected', 'cancelled');
    if found then
      return jsonb_build_object('id', v_id, 'created', false);
    end if;
  end if;
  -- One live 360 order per FleetPal work order (D-RW53). Refused, not landed on: a second bill for the same
  -- FleetPal work order is lane B's to attach to the first order (bill_attached), not a draft to merge into it.
  if v_fp_wo is not null and exists (
       select 1 from public.repair_work_orders
        where org_id = p_org and fleetpal_work_order_id = v_fp_wo and status not in ('rejected', 'cancelled')) then
    raise exception 'duplicate: FleetPal work order % is already on another open 360 work order', v_fp_wo using errcode = 'RW007';
  end if;

  v_status := case when v_submit then 'awaiting_approval' else 'draft' end;
  if v_submit then
    perform public.repair_wo_assert_whole(v_place, v_lines, v_estimate, (v_bill->>'amount')::numeric);
  end if;

  insert into public.repair_work_orders (
    org_id, unit_kind, vehicle_id, trailer_id, work_place, fleetpal_vendor_location_id, job_lines, estimate,
    bill_invoice_number, bill_invoice_date, bill_amount, bill_sha256, document_source_id,
    source, breakdown_id, drafted_by_kind, drafted_by_user, drafted_by_run, status,
    priority, repair_priority_class, started, fleetpal_work_order_id, fleetpal_purchase_order_id)
  values (
    p_org, v_kind, v_vehicle, v_trailer, v_place, v_location, v_lines, v_estimate,
    btrim(v_bill->>'invoice_number'), (v_bill->>'invoice_date')::date, (v_bill->>'amount')::numeric,
    v_bill->>'sha256', (v_bill->>'document_source_id')::uuid,
    v_source, v_breakdown, case when p_actor is not null then 'user' else 'run' end, p_actor, p_run, v_status,
    v_priority, v_class, v_started, v_fp_wo, v_fp_po)
  returning id into v_id;
  insert into public.repair_work_order_events (org_id, work_order_id, kind, from_status, to_status, payload, actor_id, run_id)
  values (p_org, v_id, 'drafted', null, v_status,
          jsonb_strip_nulls(jsonb_build_object('source', v_source, 'breakdown_id', v_breakdown,
            'bill_sha256', v_bill->>'sha256', 'submitted', v_submit,
            'priority', v_priority, 'repair_priority_class', v_class, 'started', v_started,
            'fleetpal_work_order_id', v_fp_wo, 'fleetpal_purchase_order_id', v_fp_po)),
          p_actor, p_run);
  return jsonb_build_object('id', v_id, 'created', true, 'status', v_status, 'version', 1);
exception
  -- Two drafts of one bill at the same moment: the unique index lets one in; the other lands on it. Two drafts
  -- naming one FleetPal work order at the same moment: the second is refused, as above.
  when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'uq_repair_work_orders_live_fleetpal_wo' then
      raise exception 'duplicate: FleetPal work order % is already on another open 360 work order', v_fp_wo using errcode = 'RW007';
    end if;
    -- 0760: two drafts of one breakdown case at the same moment — the second lands on the first, as above.
    if v_constraint = 'uq_repair_work_orders_live_breakdown' then
      select id into v_id from public.repair_work_orders
       where org_id = p_org and breakdown_id = v_breakdown and status not in ('rejected', 'cancelled');
      return jsonb_build_object('id', v_id, 'created', false);
    end if;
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
  v_constraint text;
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
  -- 0760 (audit W#3): an order approved before and holding its FleetPal work order is open in FleetPal. A bill above
  -- the approved amount sends it back to awaiting_approval (Q-RW13), but editing, rejecting or cancelling it here would
  -- leave FleetPal's copy as it was — so all three are refused; the approver approves the new figure, or settles it in
  -- FleetPal. (0737 already refused cancelling an APPROVED order with a FleetPal work order; this closes the same door
  -- for the order the bill sent back.)
  if p_action in ('edited', 'rejected', 'cancelled') and r.fleetpal_work_order_id is not null and r.approved_at is not null then
    raise exception 'invalid_action: work order % is already open in FleetPal, so it cannot be %; approve the new amount or settle it in FleetPal',
      p_id, p_action using errcode = 'RW003';
  end if;

  v_to := case p_action
    when 'edited' then case when r.status in ('draft', 'awaiting_approval') then r.status end
    when 'submitted' then case when r.status = 'draft' then 'awaiting_approval' end
    when 'bill_attached' then case when r.status in ('draft', 'awaiting_approval', 'approved', 'in_fleetpal') then r.status end
    when 'approved' then case when r.status = 'awaiting_approval' then 'approved' end
    when 'rejected' then case when r.status = 'awaiting_approval' then 'rejected' end
    when 'cancelled' then case when r.status in ('draft', 'awaiting_approval')
                               or (r.status = 'approved' and r.fleetpal_work_order_id is null) then 'cancelled' end
    -- 0760 (W#10): also on an order sent back for approval after it was approved — lane F may have written FleetPal
    -- just before the bill sent it back, and what FleetPal holds must still be recorded.
    when 'fleetpal_recorded' then case when r.status in ('approved', 'in_fleetpal', 'completed')
                                         or (r.status = 'awaiting_approval' and r.approved_at is not null) then r.status end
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
  -- 0752: two unique indexes can refuse an act now, so the refusal names the one that did.
  when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'uq_repair_work_orders_live_fleetpal_wo' then
      raise exception 'duplicate: that FleetPal work order is already on another open 360 work order' using errcode = 'RW007';
    end if;
    raise exception 'duplicate: this bill is already on another open work order' using errcode = 'RW007';
end;
$$;
revoke all on function public.draft_repair_work_order(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.act_on_repair_work_order(uuid, uuid, uuid, uuid, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.draft_repair_work_order(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.act_on_repair_work_order(uuid, uuid, uuid, uuid, integer, text, jsonb) to service_role;
