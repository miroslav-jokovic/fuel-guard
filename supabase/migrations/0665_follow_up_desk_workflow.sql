-- Silvicom 360 — 0665 the desk's workflow: an owner, a time to call back, a reason to set a line aside,
-- and what was done — every act through one door, one line or two hundred at once
-- (docs/plans/maintenance/WARNING-DESK-V2-PLAN.md B1, D-WD22–D-WD26, D-WD30)
--
-- ── WHY ──────────────────────────────────────────────────────────────────────────────────────────
-- On its first day in production the desk held 227 lines and nobody had acted on one (2026-11-28). A
-- line had no owner until somebody touched it ("Mine" was empty), "No answer" left nothing to come back
-- to, a close said only "fixed" or "not a problem", and 32 drivers had lines under two or more rules, so
-- one phone call had to be recorded line by line. The four columns and the one function below are the
-- schema of the fix. The API's reader and its routes follow in B2, their own merge: on staging
-- `migrate-staging` may apply this after Railway serves the code, and in a release new schema serves old
-- code for the deploy minutes (CLAUDE.md, the deploy window).
--
-- ── 1. FOUR COLUMNS ON THE LINE ──────────────────────────────────────────────────────────────────
--   due_at          "call back at" — set by No answer, cleared by any act that reaches the driver or closes.
--   snoozed_until   set aside until then, for a stated reason (`snooze_reason`, `snoozed_at`). Nothing
--                   reopens it: "an urgent warning ends the snooze" is DERIVED when the line is drawn
--                   (last_at > snoozed_at on an urgent line), as 0653 derived "looks fixed", so the
--                   collector's tick still never writes a person's columns (0653 §4).
--   outcome_code    what was done, from one catalogue whose FAMILY is the outcome (CHECK below). A
--                   close through 0653's function leaves it null, which stays true of every old close.
--
-- ── 2. THE ACTION RECORD NAMES WHAT EACH ACT SET ─────────────────────────────────────────────────
-- `follow_up_actions` gains the values an act carried (who it was given to, when to call back, the
-- outcome code, the snooze). The record stays append-only: ADD COLUMN rewrites no row and fires no
-- row trigger, and the WD011 guard is untouched. Two actions join the CHECK: `snoozed`, `unsnoozed`.
--
-- ── 3. ONE DOOR: act_on_follow_ups(p_org_id, p_actor_id, p_items) ────────────────────────────────
-- One item per line: {id, version, action, note?, assignee_id?, due_at?, outcome_code?,
-- snoozed_until?, snooze_reason?}. Every item is validated and applied, or none is: any refusal raises,
-- and the whole call rolls back, so a bulk close of thirty lines never stops at the eleventh (D-WD30)
-- and one phone call recorded on a driver's three lines is three rows or none (D-WD26). The error names
-- the line it stopped at. SQLSTATEs are 0653's — WD012 not found, WD013 version, WD014 invalid,
-- WD015 note required — plus:
--   WD016 outcome code missing, unknown, or of the other family;
--   WD017 the act needs a value it was not given (assigned without an assignee, snoozed without an end
--         or a reason), or got one outside its bounds (a call-back in the past or past 30 days, a snooze
--         past 30 days, more than 200 lines, the same line twice).
-- Whether the assignee may hold the line (holds the screen) is the API's question, asked before this
-- (B2, `surfaceHolders`). The database cannot see a surface grant.
--
-- `transition_follow_up` (0653) stays for one release: the code serving when this lands calls it. It
-- is dropped in the release after B2's reader is live (plan §4.2), never sooner.
--
-- New columns, no reader yet: `lint:migration-ordering` is satisfied by B2 being a later merge.
-- Rollback: drop function act_on_follow_ups; drop the added columns and constraints; put back 0653's
-- action CHECK (no row can carry snoozed/unsnoozed before B2 serves).

-- ── 1. the line ─────────────────────────────────────────────────────────────────────────────────
alter table public.follow_ups
  add column if not exists due_at         timestamptz,
  add column if not exists snoozed_until  timestamptz,
  add column if not exists snoozed_at     timestamptz,
  add column if not exists snooze_reason  text,
  add column if not exists outcome_code   text;

alter table public.follow_ups
  drop constraint if exists follow_ups_snooze_reason_known,
  add constraint follow_ups_snooze_reason_known
    check (snooze_reason is null or snooze_reason in ('unit_in_shop', 'home_time', 'waiting_parts', 'other')),
  drop constraint if exists follow_ups_snooze_whole,
  add constraint follow_ups_snooze_whole
    check ((snoozed_until is null) = (snooze_reason is null) and (snoozed_until is null) = (snoozed_at is null)),
  drop constraint if exists follow_ups_outcome_code_family,
  add constraint follow_ups_outcome_code_family
    check (outcome_code is null
        or (outcome = 'fixed' and outcome_code in ('coached', 'verbal_warning', 'training_assigned', 'repaired_on_road', 'repaired_in_shop', 'part_replaced'))
        or (outcome = 'not_a_problem' and outcome_code in ('false_alert', 'data_error', 'driver_disputes', 'already_handled')));

create index if not exists idx_follow_ups_org_due on public.follow_ups (org_id, due_at) where status <> 'closed' and due_at is not null;

comment on column public.follow_ups.due_at is '0665 (D-WD23): call back at — set by No answer, cleared by an act that reaches the driver or closes.';
comment on column public.follow_ups.snoozed_until is '0665 (D-WD25): set aside until then, for snooze_reason. An urgent warning after snoozed_at ends it when the line is drawn — derived, never written by the collector.';
comment on column public.follow_ups.outcome_code is '0665 (D-WD24): what was done. Its family is the outcome (follow_ups_outcome_code_family). Null on closes made before 0665.';

-- ── 2. the record ───────────────────────────────────────────────────────────────────────────────
alter table public.follow_up_actions
  add column if not exists assignee_id    uuid references auth.users(id) on delete set null,
  add column if not exists due_at         timestamptz,
  add column if not exists outcome_code   text,
  add column if not exists snoozed_until  timestamptz,
  add column if not exists snooze_reason  text;

alter table public.follow_up_actions
  drop constraint if exists follow_up_actions_action_check,
  add constraint follow_up_actions_action_check check (action in (
    'called', 'no_answer', 'sent_to_shop', 'note', 'assigned',
    'closed_fixed', 'closed_not_a_problem', 'snoozed', 'unsnoozed'));

-- ── 3. the one door ─────────────────────────────────────────────────────────────────────────────
create or replace function public.act_on_follow_ups(
  p_org_id    uuid,
  p_actor_id  uuid,
  p_items     jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now       timestamptz := now();
  v_item      jsonb;
  v_id        uuid;
  v_seen      uuid[] := '{}';
  v_action    text;
  v_note      text;
  v_status    text;
  v_version   int;
  v_target    text;
  v_assignee  uuid;
  v_due       timestamptz;
  v_code      text;
  v_until     timestamptz;
  v_reason    text;
  v_out       jsonb := '[]'::jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'missing_value: no follow-up to act on' using errcode = 'WD017';
  end if;
  if jsonb_array_length(p_items) > 200 then
    raise exception 'missing_value: at most 200 follow-ups at once, got %', jsonb_array_length(p_items) using errcode = 'WD017';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_id := nullif(v_item->>'id', '')::uuid;
    if v_id is null then
      raise exception 'missing_value: an item has no follow-up id' using errcode = 'WD017';
    end if;
    if v_id = any(v_seen) then
      raise exception 'missing_value: follow-up % is listed twice', v_id using errcode = 'WD017';
    end if;
    v_seen := v_seen || v_id;

    v_action   := v_item->>'action';
    v_note     := nullif(btrim(coalesce(v_item->>'note', '')), '');
    v_assignee := nullif(v_item->>'assignee_id', '')::uuid;
    v_due      := nullif(v_item->>'due_at', '')::timestamptz;
    v_code     := nullif(v_item->>'outcome_code', '');
    v_until    := nullif(v_item->>'snoozed_until', '')::timestamptz;
    v_reason   := nullif(v_item->>'snooze_reason', '');

    select status, version into v_status, v_version
      from public.follow_ups
     where id = v_id and org_id = p_org_id
     for update;
    if not found then
      raise exception 'not_found: follow-up % does not exist in org %', v_id, p_org_id using errcode = 'WD012';
    end if;
    if v_version <> coalesce((v_item->>'version')::int, -1) then
      raise exception 'conflict: follow-up % is at version %, expected %', v_id, v_version, v_item->>'version' using errcode = 'WD013';
    end if;
    if v_status = 'closed' then
      raise exception 'invalid_action: follow-up % is closed and takes no further action', v_id using errcode = 'WD014';
    end if;
    if v_note is not null and length(v_note) > 2000 then
      raise exception 'invalid_action: note on % exceeds 2000 characters', v_id using errcode = 'WD014';
    end if;

    v_target := case v_action
      when 'called' then 'called'
      when 'sent_to_shop' then 'sent_to_shop'
      when 'closed_fixed' then 'closed'
      when 'closed_not_a_problem' then 'closed'
      when 'no_answer' then v_status
      when 'note' then v_status
      when 'assigned' then v_status
      when 'snoozed' then v_status
      when 'unsnoozed' then v_status
      else null
    end;
    if v_target is null then
      raise exception 'invalid_action: unknown action % on %', v_action, v_id using errcode = 'WD014';
    end if;

    -- What each act needs, and nothing it should not carry.
    if v_action in ('note', 'closed_not_a_problem') and v_note is null then
      raise exception 'note_required: % on % needs a note', v_action, v_id using errcode = 'WD015';
    end if;
    if v_action = 'closed_fixed' and (v_code is null or v_code not in ('coached', 'verbal_warning', 'training_assigned', 'repaired_on_road', 'repaired_in_shop', 'part_replaced')) then
      raise exception 'outcome_code: closing % as fixed needs what was done, got %', v_id, coalesce(v_code, 'nothing') using errcode = 'WD016';
    end if;
    if v_action = 'closed_not_a_problem' and (v_code is null or v_code not in ('false_alert', 'data_error', 'driver_disputes', 'already_handled')) then
      raise exception 'outcome_code: closing % as not a problem needs why, got %', v_id, coalesce(v_code, 'nothing') using errcode = 'WD016';
    end if;
    if v_action not like 'closed_%' then v_code := null; end if;
    if v_action = 'assigned' and v_assignee is null then
      raise exception 'missing_value: assigning % needs the person', v_id using errcode = 'WD017';
    end if;
    if v_action <> 'assigned' then v_assignee := null; end if;
    if v_action = 'no_answer' and v_due is not null and (v_due <= v_now or v_due > v_now + interval '30 days') then
      raise exception 'missing_value: call back on % must be within the next 30 days', v_id using errcode = 'WD017';
    end if;
    if v_action <> 'no_answer' then v_due := null; end if;
    if v_action = 'snoozed' then
      if v_until is null or v_until <= v_now or v_until > v_now + interval '30 days' then
        raise exception 'missing_value: snoozing % needs an end within the next 30 days', v_id using errcode = 'WD017';
      end if;
      if v_reason is null or v_reason not in ('unit_in_shop', 'home_time', 'waiting_parts', 'other') then
        raise exception 'missing_value: snoozing % needs a reason', v_id using errcode = 'WD017';
      end if;
      if v_reason = 'other' and v_note is null then
        raise exception 'note_required: snoozing % for another reason needs a note', v_id using errcode = 'WD015';
      end if;
    else
      v_until := null;
      v_reason := null;
    end if;

    update public.follow_ups
       set status        = v_target,
           outcome       = case v_action when 'closed_fixed' then 'fixed' when 'closed_not_a_problem' then 'not_a_problem' else null end,
           outcome_code  = v_code,
           closed_at     = case when v_target = 'closed' then v_now else null end,
           closed_by     = case when v_target = 'closed' then p_actor_id else null end,
           contacted_at  = case when v_action in ('called', 'sent_to_shop') then v_now else contacted_at end,
           assignee_id   = case when v_action = 'assigned' then v_assignee else coalesce(assignee_id, p_actor_id) end,
           -- A call back stands until somebody reaches the driver, sends the unit, or closes the line.
           due_at        = case when v_action = 'no_answer' then v_due
                                when v_action in ('called', 'sent_to_shop', 'closed_fixed', 'closed_not_a_problem') then null
                                else due_at end,
           snoozed_until = case when v_action = 'snoozed' then v_until
                                when v_action in ('unsnoozed', 'closed_fixed', 'closed_not_a_problem') then null
                                else snoozed_until end,
           snoozed_at    = case when v_action = 'snoozed' then v_now
                                when v_action in ('unsnoozed', 'closed_fixed', 'closed_not_a_problem') then null
                                else snoozed_at end,
           snooze_reason = case when v_action = 'snoozed' then v_reason
                                when v_action in ('unsnoozed', 'closed_fixed', 'closed_not_a_problem') then null
                                else snooze_reason end,
           version       = v_version + 1,
           updated_at    = v_now
     where id = v_id and org_id = p_org_id;

    insert into public.follow_up_actions
      (org_id, follow_up_id, action, from_status, to_status, note, actor_id, created_at,
       assignee_id, due_at, outcome_code, snoozed_until, snooze_reason)
    values
      (p_org_id, v_id, v_action, v_status, v_target, v_note, p_actor_id, v_now,
       v_assignee, v_due, v_code, v_until, v_reason);

    v_out := v_out || jsonb_build_object('follow_up_id', v_id, 'from_status', v_status, 'to_status', v_target, 'version', v_version + 1);
  end loop;

  return v_out;
end;
$$;

revoke all on function public.act_on_follow_ups(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.act_on_follow_ups(uuid, uuid, jsonb) to service_role;
comment on function public.act_on_follow_ups(uuid, uuid, jsonb) is
  '0665 (WARNING-DESK-V2-PLAN D-WD22–D-WD26, D-WD30): validates and applies one act on each of up to 200 follow-ups — status, outcome and outcome code, owner, call-back time, snooze — and writes each one''s append-only action row; every item or none.';
