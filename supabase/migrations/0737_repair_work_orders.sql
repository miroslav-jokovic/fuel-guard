-- RW-W1 (REPAIR-WORKER-PLAN D-RW24): the 360 repair work order — drafted here, approved by a person, then opened in FleetPal
--
-- ── WHY 360 HOLDS THE WORK ORDER FIRST (owner ruling D-RW24, 2026-12-07) ────────────────────────────
-- "We should first create a WO on 360 and after Maintenance (or a dedicated person, or a person we assign)
-- approve, then the WO will be open on FleetPal." So no FleetPal record is written in phase 1 without an
-- approved row here. Three things draft one: the `repair_bills` worker from a bill (lane B), the `repairs`
-- worker from a breakdown case at `shop_now` (lane R), and a person by hand. Approve enqueues ONE ops action,
-- `fleetpal.open_work_order` (lane F), which writes FleetPal and records each id back through this file's
-- `fleetpal_recorded` act. The owner module is `maintenance`: this is the office's record, and the
-- `fleetpal` collector writes no table it does not own (D-FP2).
--
-- ── ONE DOOR EACH WAY, LIKE 0681's BREAKDOWNS ───────────────────────────────────────────────────────
-- `draft_repair_work_order` creates an order (or, for a bill already on a live order, returns that one —
-- the same bill twice is one order, D-RW3: code deduplicates). `act_on_repair_work_order` is the only way an
-- order moves: validated, versioned (a stale screen gets `conflict`, never a silent overwrite), and every act
-- is an append-only `repair_work_order_events` row naming who did it — a person (`p_actor`) or a worker run
-- (`p_run`), exactly one of the two.
--
-- SQLSTATEs: RW001 not found · RW002 version conflict · RW003 invalid action for the status or for who is
-- acting · RW004 bad or missing value · RW005 events are append-only · RW006 a different FleetPal id is
-- already recorded · RW007 the bill is already on another open work order.
--
-- ── THE APPROVER CHECK IS THE API's ─────────────────────────────────────────────────────────────────
-- `approved` requires a person and records them (`approved_by`, the event's `actor_id`); WHETHER that person
-- holds `maintenance.approve_work_orders` (D-RW25) is answered by the API's `requireNamedPermission` before it
-- calls this function (RW-W2), the same split as every named permission (`org/namedPermissionGate.ts`). The
-- database cannot answer it: role grants live in `org_role_permissions` beside shipped defaults in
-- `packages/shared/src/rolePermissions.ts`, and per-person grants arrive with RW-W3. Both functions are
-- service-role only, so no browser reaches them around that check.
--
-- ── THE STATUSES ────────────────────────────────────────────────────────────────────────────────────
--   draft → awaiting_approval → approved → in_fleetpal → completed, plus rejected and cancelled (closed).
-- Which acts each status takes (anything else is RW003; a closed order takes none):
--   edited            — draft, awaiting_approval              → same status
--   submitted         — draft                                 → awaiting_approval (needs a whole order)
--   bill_attached     — draft, awaiting_approval, approved, in_fleetpal → same status, EXCEPT an approved or
--                       in_fleetpal order whose bill is above its approved amount goes back to
--                       awaiting_approval (Q-RW13, 0% tolerance, D-RW28)
--   approved          — awaiting_approval                     → approved          (a person only)
--   rejected          — awaiting_approval                     → rejected          (a person + a reason)
--   cancelled         — draft, awaiting_approval, approved with no FleetPal work order yet → cancelled (a person)
--   fleetpal_recorded — approved, in_fleetpal, completed      → in_fleetpal once a FleetPal work order id is
--                       recorded on an approved order, else the same status
--   completed         — in_fleetpal                           → completed
--   note              — any open status                       → same status       (a person)
--
-- ── WHAT A JOB LINE HOLDS ───────────────────────────────────────────────────────────────────────────
-- `{component_fleetpal_id, description, amount?}`. The VMRS component is FleetPal's opaque component id
-- (`fleetpal_jobs.component`, 0349), NEVER its TMC words: those are licensed and the owner declined the
-- distribution tier on 2026-09-10, so they are fetched on demand and never written to a table
-- (`apps/api/src/modules/fleetpal/vmrs.ts` header, D-FP8). `description` is our own or the shop's words for
-- the repair, as `fleetpal_jobs.description` already holds. A draft may leave a component unknown (lane B's
-- pick can miss, D-RW10); submitting needs every line's component.
--
-- ── WHERE THE WORK IS DONE ──────────────────────────────────────────────────────────────────────────
-- `work_place` = `vendor` names a FleetPal vendor location by its FleetPal id (`fleetpal_vendor_locations.fleetpal_id`,
-- 0672). It is NOT checked here: that table is the `fleetpal` collector's raw layer, and raw data is read only
-- through its owner's interface (D-ARC3, `lint:boundaries` → check-table-access). A SQL read from a
-- `maintenance` function would be exactly the cross-module read that gate exists to stop, so the API checks
-- the id against this org's stores through `fleetpal`'s exported reader before it calls these functions
-- (RW-W2). Neither function can reach another tenant's row with the text alone: the id is only ever sent to
-- FleetPal with this org's own key, which answers 404 for another company's object (`fleetpal/errors.ts`).
-- `own_shop` is our own FleetPal shop (435 of 862 work orders in 90 days, plan M1). Which FleetPal shop
-- record an outside work order hangs on, and whether a vendor-location work order creates its own
-- `WORK_ORDER` purchase order, are lane F's RW-F0 open items (only the real call can tell), so no column
-- here guesses at them.
--
-- ── A BILL ──────────────────────────────────────────────────────────────────────────────────────────
-- Invoice number, date and amount as the bill prints them, the file's SHA-256 and its document-reading
-- source (`document_sources`, 0448, by the composite (id, org_id) key so another tenant's file cannot be
-- named). The SHA-256 must equal the source's own: the ledger (`repair_bill_mails`, RW-B3) keys on it and the
-- two can never disagree. Amounts are numeric(12,2): the largest outside invoice in 90 days was $25,033 (M3).
-- A credit invoice is always a hand-off in phase 1 (Q-RW9), so a bill amount is never negative here.
--
-- RLS on both with no client policy: the web reads through the API (`maintenance/workOrders`, RW-W2).

create table if not exists public.repair_work_orders (
  id                          uuid primary key default gen_random_uuid(),
  org_id                      uuid not null references public.organizations(id) on delete cascade,
  unit_kind                   text not null check (unit_kind in ('truck', 'trailer')),
  vehicle_id                  uuid references public.vehicles(id),
  trailer_id                  uuid references public.trailers(id),
  -- Null while a draft does not yet know; submitting needs it.
  work_place                  text check (work_place in ('vendor', 'own_shop')),
  fleetpal_vendor_location_id text check (fleetpal_vendor_location_id is null or length(btrim(fleetpal_vendor_location_id)) > 0),
  job_lines                   jsonb not null default '[]'::jsonb
                                check (jsonb_typeof(job_lines) = 'array' and octet_length(job_lines::text) <= 16384),
  estimate                    numeric(12,2) check (estimate is null or estimate >= 0),
  -- What the approver approved: the larger of the estimate and the bill at the moment of approval. A later
  -- bill above it sends the order back (Q-RW13).
  approved_amount             numeric(12,2) check (approved_amount is null or approved_amount >= 0),
  bill_invoice_number         text check (bill_invoice_number is null or length(btrim(bill_invoice_number)) between 1 and 100),
  bill_invoice_date           date,
  bill_amount                 numeric(12,2) check (bill_amount is null or bill_amount >= 0),
  bill_sha256                 text check (bill_sha256 is null or bill_sha256 ~ '^[0-9a-f]{64}$'),
  document_source_id          uuid,
  source                      text not null check (source in ('bill', 'case', 'person')),
  breakdown_id                uuid references public.breakdowns(id),
  drafted_by_kind             text not null check (drafted_by_kind in ('run', 'user')),
  drafted_by_user             uuid references auth.users(id),
  -- An ops run (0691). No foreign key: `ops_playbook_runs` is keyed with its partition column, so the
  -- function checks the run is this org's instead.
  drafted_by_run              uuid,
  status                      text not null default 'draft'
                                check (status in ('draft', 'awaiting_approval', 'approved', 'in_fleetpal', 'completed', 'rejected', 'cancelled')),
  approved_by                 uuid references auth.users(id),
  approved_at                 timestamptz,
  rejected_reason             text check (rejected_reason is null or length(btrim(rejected_reason)) between 1 and 500),
  cancel_reason               text check (cancel_reason is null or length(btrim(cancel_reason)) between 1 and 500),
  closed_at                   timestamptz,
  closed_by                   uuid references auth.users(id),
  fleetpal_work_order_id      text check (fleetpal_work_order_id is null or length(btrim(fleetpal_work_order_id)) > 0),
  fleetpal_purchase_order_id  text check (fleetpal_purchase_order_id is null or length(btrim(fleetpal_purchase_order_id)) > 0),
  fleetpal_invoice_id         text check (fleetpal_invoice_id is null or length(btrim(fleetpal_invoice_id)) > 0),
  -- FleetPal job id per job line, keyed by the line's index: {"0": "<id>", "1": "<id>"}. Lookup-first
  -- writing (D-RW8) needs to know which lines already exist in FleetPal after a timeout.
  fleetpal_job_ids            jsonb not null default '{}'::jsonb check (jsonb_typeof(fleetpal_job_ids) = 'object'),
  version                     integer not null default 1,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  constraint repair_work_orders_one_unit check (
    (unit_kind = 'truck' and vehicle_id is not null and trailer_id is null)
    or (unit_kind = 'trailer' and trailer_id is not null and vehicle_id is null)
  ),
  constraint repair_work_orders_vendor_location_when_vendor check (
    (work_place = 'vendor') = (fleetpal_vendor_location_id is not null)
    or (work_place is null and fleetpal_vendor_location_id is null)
  ),
  constraint repair_work_orders_bill_whole check (
    (bill_invoice_number is null and bill_invoice_date is null and bill_amount is null and bill_sha256 is null and document_source_id is null)
    or (bill_invoice_number is not null and bill_invoice_date is not null and bill_amount is not null and bill_sha256 is not null and document_source_id is not null)
  ),
  constraint repair_work_orders_bill_when_from_one check (source <> 'bill' or bill_sha256 is not null),
  constraint repair_work_orders_case_when_from_one check (source <> 'case' or breakdown_id is not null),
  constraint repair_work_orders_drafter_whole check (
    (drafted_by_kind = 'user' and drafted_by_user is not null and drafted_by_run is null)
    or (drafted_by_kind = 'run' and drafted_by_run is not null and drafted_by_user is null)
  ),
  constraint repair_work_orders_person_drafts_by_hand check (source <> 'person' or drafted_by_kind = 'user'),
  constraint repair_work_orders_approved_whole check (
    status not in ('approved', 'in_fleetpal', 'completed')
    or (approved_by is not null and approved_at is not null and approved_amount is not null)
  ),
  constraint repair_work_orders_rejected_has_reason check ((status = 'rejected') = (rejected_reason is not null)),
  constraint repair_work_orders_closed_whole check (
    (status in ('completed', 'rejected', 'cancelled')) = (closed_at is not null)
  ),
  constraint repair_work_orders_fleetpal_when_in_it check (
    status not in ('in_fleetpal', 'completed') or fleetpal_work_order_id is not null
  ),
  constraint repair_work_orders_source_doc_fk
    foreign key (document_source_id, org_id) references public.document_sources (id, org_id)
);

comment on table public.repair_work_orders is
  'RW-W1 (REPAIR-WORKER-PLAN D-RW24): a repair work order drafted in 360 (from a bill, a breakdown case or by a person), approved by a holder of maintenance.approve_work_orders, then opened in FleetPal by fleetpal.open_work_order. Moves only through act_on_repair_work_order; every act is a repair_work_order_events row.';

-- One live order per bill: the same bill drafted twice lands on the first (D-RW3, code deduplicates). A
-- rejected or cancelled order releases it, so a corrected re-draft is possible.
create unique index if not exists uq_repair_work_orders_live_bill
  on public.repair_work_orders (org_id, bill_sha256)
  where bill_sha256 is not null and status not in ('rejected', 'cancelled');
create index if not exists idx_repair_work_orders_org_status on public.repair_work_orders (org_id, status, updated_at desc);
create index if not exists idx_repair_work_orders_breakdown on public.repair_work_orders (org_id, breakdown_id) where breakdown_id is not null;

alter table public.repair_work_orders enable row level security;

create trigger trg_repair_work_orders_updated before update on public.repair_work_orders
  for each row execute function set_updated_at();
create trigger trg_repair_work_orders_org_immutable before update on public.repair_work_orders
  for each row execute function forbid_org_change();

create table if not exists public.repair_work_order_events (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations(id) on delete cascade,
  work_order_id  uuid not null references public.repair_work_orders(id),
  kind           text not null check (kind in (
                   'drafted', 'edited', 'submitted', 'bill_attached', 'approved', 'rejected', 'cancelled',
                   'fleetpal_recorded', 'completed', 'note')),
  from_status    text,
  to_status      text not null,
  payload        jsonb not null default '{}'::jsonb check (octet_length(payload::text) <= 16384),
  actor_id       uuid references auth.users(id),
  run_id         uuid,
  created_at     timestamptz not null default now(),
  constraint repair_work_order_events_one_actor check ((actor_id is null) <> (run_id is null))
);

comment on table public.repair_work_order_events is
  'RW-W1 (REPAIR-WORKER-PLAN D-RW24): append-only record of every act on a 360 repair work order — drafted, edited, submitted, bill attached, approved, rejected, cancelled, FleetPal ids recorded, completed — with the person or the worker run that did it.';

create index if not exists idx_repair_work_order_events_order on public.repair_work_order_events (org_id, work_order_id, created_at);

alter table public.repair_work_order_events enable row level security;

create or replace function public.guard_repair_work_order_events_append_only()
returns trigger language plpgsql as $$
begin
  raise exception 'repair_work_order_events is append-only: a correction is a new event' using errcode = 'RW005';
end;
$$;

drop trigger if exists trg_repair_work_order_events_append_only on public.repair_work_order_events;
create trigger trg_repair_work_order_events_append_only before update or delete on public.repair_work_order_events
  for each row execute function public.guard_repair_work_order_events_append_only();

-- ── helpers: one reading of a unit, a shop and the job lines, shared by draft and edit ─────────────────
-- Internal: service-role only like the two doors (revoked below).

create or replace function public.repair_wo_check_unit(p_org uuid, p_kind text, p_vehicle uuid, p_trailer uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_kind = 'truck' then
    if p_vehicle is null or p_trailer is not null
       or not exists (select 1 from public.vehicles where id = p_vehicle and org_id = p_org) then
      raise exception 'not_found: truck % is not in organization %', p_vehicle, p_org using errcode = 'RW001';
    end if;
  elsif p_kind = 'trailer' then
    if p_trailer is null or p_vehicle is not null
       or not exists (select 1 from public.trailers where id = p_trailer and org_id = p_org) then
      raise exception 'not_found: trailer % is not in organization %', p_trailer, p_org using errcode = 'RW001';
    end if;
  else
    raise exception 'missing_value: unit_kind must be truck or trailer' using errcode = 'RW004';
  end if;
end;
$$;

create or replace function public.repair_wo_check_place(p_org uuid, p_place text, p_location text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_place is null then
    if p_location is not null then
      raise exception 'missing_value: a vendor location needs work_place = vendor' using errcode = 'RW004';
    end if;
  elsif p_place = 'own_shop' then
    if p_location is not null then
      raise exception 'missing_value: our own shop names no vendor location' using errcode = 'RW004';
    end if;
  elsif p_place = 'vendor' then
    -- Whether the store exists is the API's check, through `fleetpal`'s exported reader (see the header).
    if p_location is null then
      raise exception 'missing_value: work_place vendor names its FleetPal vendor location' using errcode = 'RW004';
    end if;
  else
    raise exception 'missing_value: work_place must be vendor or own_shop' using errcode = 'RW004';
  end if;
end;
$$;

-- Returns the lines with only the keys a line may hold, so nothing else (a third party's words, a licensed
-- VMRS description) rides along inside the jsonb.
create or replace function public.repair_wo_clean_lines(p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_line jsonb;
  v_out jsonb := '[]'::jsonb;
  v_desc text;
  v_comp text;
  v_amount numeric;
begin
  if p_lines is null then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_lines) <> 'array' then
    raise exception 'missing_value: job_lines must be a list' using errcode = 'RW004';
  end if;
  if jsonb_array_length(p_lines) > 50 then
    raise exception 'missing_value: at most 50 job lines' using errcode = 'RW004';
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(v_line) <> 'object' then
      raise exception 'missing_value: a job line is an object' using errcode = 'RW004';
    end if;
    v_desc := nullif(btrim(coalesce(v_line->>'description', '')), '');
    v_comp := nullif(btrim(coalesce(v_line->>'component_fleetpal_id', '')), '');
    if v_desc is null or length(v_desc) > 500 then
      raise exception 'missing_value: every job line needs a description of at most 500 characters' using errcode = 'RW004';
    end if;
    if v_comp is not null and length(v_comp) > 100 then
      raise exception 'missing_value: a component id is at most 100 characters' using errcode = 'RW004';
    end if;
    if v_line ? 'amount' and jsonb_typeof(v_line->'amount') <> 'null' then
      if jsonb_typeof(v_line->'amount') <> 'number' then
        raise exception 'missing_value: a line amount is a number' using errcode = 'RW004';
      end if;
      v_amount := (v_line->>'amount')::numeric;
      if v_amount < 0 or v_amount <> round(v_amount, 2) then
        raise exception 'missing_value: a line amount is dollars and cents, not negative' using errcode = 'RW004';
      end if;
    else
      v_amount := null;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'component_fleetpal_id', v_comp, 'description', v_desc, 'amount', v_amount)));
  end loop;
  return v_out;
end;
$$;

-- A bill's five facts, checked together; the SHA-256 must be the source file's own.
create or replace function public.repair_wo_check_bill(p_org uuid, p_bill jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_sha text;
begin
  if nullif(btrim(coalesce(p_bill->>'invoice_number', '')), '') is null
     or nullif(p_bill->>'invoice_date', '') is null
     or nullif(p_bill->>'amount', '') is null
     or nullif(p_bill->>'sha256', '') is null
     or nullif(p_bill->>'document_source_id', '') is null then
    raise exception 'missing_value: a bill needs invoice_number, invoice_date, amount, sha256 and document_source_id' using errcode = 'RW004';
  end if;
  if (p_bill->>'amount')::numeric < 0 or (p_bill->>'amount')::numeric <> round((p_bill->>'amount')::numeric, 2) then
    raise exception 'missing_value: a bill amount is dollars and cents, not negative (a credit is a hand-off, Q-RW9)' using errcode = 'RW004';
  end if;
  select sha256 into v_sha from public.document_sources
   where id = (p_bill->>'document_source_id')::uuid and org_id = p_org;
  if not found then
    raise exception 'not_found: document source % is not in organization %', p_bill->>'document_source_id', p_org using errcode = 'RW001';
  end if;
  if v_sha <> p_bill->>'sha256' then
    raise exception 'missing_value: the bill SHA-256 is not its source file''s' using errcode = 'RW004';
  end if;
end;
$$;

-- Exactly one of a person or a run; a run must be this org's.
create or replace function public.repair_wo_check_actor(p_org uuid, p_actor uuid, p_run uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (p_actor is null) = (p_run is null) then
    raise exception 'missing_value: an act names either a person or a worker run, not both and not neither' using errcode = 'RW004';
  end if;
  if p_run is not null and not exists (select 1 from public.ops_playbook_runs where id = p_run and org_id = p_org) then
    raise exception 'not_found: run % is not in organization %', p_run, p_org using errcode = 'RW001';
  end if;
end;
$$;

-- ── draft: a new order, or the live one this bill is already on ──────────────────────────────────────
-- p_input: unit_kind, vehicle_id | trailer_id, work_place, fleetpal_vendor_location_id, job_lines, estimate,
-- source, breakdown_id, bill {invoice_number, invoice_date, amount, sha256, document_source_id}, submit
-- (true → lands in awaiting_approval, which must then be a whole order).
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
    source, breakdown_id, drafted_by_kind, drafted_by_user, drafted_by_run, status)
  values (
    p_org, v_kind, v_vehicle, v_trailer, v_place, v_location, v_lines, v_estimate,
    btrim(v_bill->>'invoice_number'), (v_bill->>'invoice_date')::date, (v_bill->>'amount')::numeric,
    v_bill->>'sha256', (v_bill->>'document_source_id')::uuid,
    v_source, v_breakdown, case when p_actor is not null then 'user' else 'run' end, p_actor, p_run, v_status)
  returning id into v_id;
  insert into public.repair_work_order_events (org_id, work_order_id, kind, from_status, to_status, payload, actor_id, run_id)
  values (p_org, v_id, 'drafted', null, v_status,
          jsonb_strip_nulls(jsonb_build_object('source', v_source, 'breakdown_id', v_breakdown,
            'bill_sha256', v_bill->>'sha256', 'submitted', v_submit)),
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

-- A whole order is what an approver can approve: where, what (every line with its component), how much.
create or replace function public.repair_wo_assert_whole(p_place text, p_lines jsonb, p_estimate numeric, p_bill_amount numeric)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_place is null then
    raise exception 'missing_value: say where the work is done (vendor or own_shop)' using errcode = 'RW004';
  end if;
  if jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then
    raise exception 'missing_value: a work order needs at least one job line' using errcode = 'RW004';
  end if;
  if exists (select 1 from jsonb_array_elements(p_lines) l where nullif(l->>'component_fleetpal_id', '') is null) then
    raise exception 'missing_value: every job line needs its VMRS component' using errcode = 'RW004';
  end if;
  if p_estimate is null and p_bill_amount is null then
    raise exception 'missing_value: a work order needs an estimate or a bill amount' using errcode = 'RW004';
  end if;
end;
$$;

-- ── act: the only way an order moves ─────────────────────────────────────────────────────────────────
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
           fleetpal_vendor_location_id = v_location, job_lines = v_lines, estimate = v_estimate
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

revoke all on function public.repair_wo_check_unit(uuid, text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.repair_wo_check_place(uuid, text, text) from public, anon, authenticated;
revoke all on function public.repair_wo_clean_lines(jsonb) from public, anon, authenticated;
revoke all on function public.repair_wo_check_bill(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.repair_wo_check_actor(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.repair_wo_assert_whole(text, jsonb, numeric, numeric) from public, anon, authenticated;
revoke all on function public.draft_repair_work_order(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.act_on_repair_work_order(uuid, uuid, uuid, uuid, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.draft_repair_work_order(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.act_on_repair_work_order(uuid, uuid, uuid, uuid, integer, text, jsonb) to service_role;
