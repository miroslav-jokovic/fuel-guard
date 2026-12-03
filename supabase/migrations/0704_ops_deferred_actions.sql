-- 0704 — ORC-K6: a deferred action is not a failure
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md §4b D-ORC38, D-ORC39; §8.3b ORC-K6;
-- orchestrator-log/2026-12-03-plan-amendment.md finding E2: "a quiet-hours hold spent an attempt and was
-- recorded as failed").
--
-- Until now an action had three ways to end — succeeded, failed, unverified — so an executor that answered
-- "not now" (quiet hours, a 429's Retry-After, the app's motion lock) or "never, the driver opted out" could only
-- say `failed`. That spent the action, counted it as a failed send, and put a GRAY-for-the-wrong-reason run on
-- the desk. This migration gives the outbox the three answers that mean NOTHING WENT OUT:
--
-- 1. `defer` — the action stays `pending` with `not_before` (a new column) and the run waits until then. No
--    attempt is spent. Written ONLY by `ops_defer_action`, which also enforces the playbook's `maxDeferMin`
--    (PlaybookContract, D-ORC38): a deferral that would end more than that many minutes after the action's
--    FIRST deferral ends it `expired` instead. The first deferral is read from the action's own history
--    (its `defer` events), so the bound cannot drift by being re-stated on the row.
-- 2. `cancel` → `cancelled` — the gate re-run before a deferred send now holds (D-IT5's live re-check), the
--    mode fell to Watch, the run ended, or the executor said the driver opted out (D-ORC37).
-- 3. `expire` → `expired` — deferred past `maxDeferMin`.
--
-- All three may leave `sent` as well as `pending`: `mark_sent` is written BEFORE every call (the outbox
-- discipline, D-ORC15), so an executor's definitive "nothing went out" has to be able to undo it. Each clears
-- `sent_at`, so 0703's evidence — whose sends are `sent_at is not null` — never counts a message nobody got, and
-- never asks for a harm check of one. `unverified` stays exactly as it was: never deferred, cancelled or
-- expired, because only the executor's own answer may say nothing went out (D-ORC15).
--
-- `mark_sent` before `not_before` is refused (OP002), so no runner — a clock-skewed one, a replay — can send a
-- deferred action early. That is the column's reader; the API never selects it (lint:migration-ordering).
--
-- The lists equal packages/shared/src/ops/actionState.ts (OPS_ACTION_STATUSES, OPS_ACTION_EVENT_TYPES,
-- OPS_ACTION_TRANSITIONS); supabase/tests/ops-engine.test.mjs compares every pair.
--
-- ⚠ DEPLOY WINDOW: one new column (read only by the functions here), wider CHECKs, one replaced function with
-- the same signature, one new function. Old code calls no new function and writes no new value. Old code meeting
-- the new schema: unchanged behaviour (it never defers). New code meeting the old schema (staging's minutes
-- before migrate-staging): only an executor that answers `deferred` or `held` reaches a new call, and none on
-- main does — `followups.open_case` never defers, and the driver channels are not registered (P2 is held). The
-- runner's other new event is `cancel`, which the old function would refuse (OP002) and the tick would turn
-- into a failed run. It is only ever sent for an action still `pending` at a run's end — one deferred, or
-- prepared in confirm — and a pending action needs a playbook above Watch. Promotion has no screen yet (ORC-R2b)
-- and 0703 refuses it without a pilot, a holdout and counsel's attestation; `select 1 from ops_playbook_settings
-- where mode in ('confirm', 'act') and playbook_key <> '*'` answering nothing is the check. An engine case runs
-- and settles in the same call (a process dying between opening and sending one is the exception: one run
-- fails, and the desk dedupes the case on the next breach). Rollback: restore 0691's two functions; the column,
-- the CHECKs and any rows written stay (they are the outbox's history).

-- ─── 1. Statuses and events ──────────────────────────────────────────────────────────────────────────

alter table public.ops_actions add column if not exists not_before timestamptz;
comment on column public.ops_actions.not_before is
  'D-ORC38 (0704): a deferred action is not sent before this time. Set only by ops_defer_action; ops_action_transition refuses mark_sent before it.';

alter table public.ops_actions drop constraint if exists ops_actions_status_check;
alter table public.ops_actions add constraint ops_actions_status_check
  check (status in ('pending', 'sent', 'succeeded', 'failed', 'unverified', 'cancelled', 'expired'));
alter table public.ops_actions drop constraint if exists ops_actions_check1;
alter table public.ops_actions add constraint ops_actions_check1
  check ((status in ('succeeded', 'failed', 'cancelled', 'expired')) = (settled_at is not null));

alter table public.ops_action_events drop constraint if exists ops_action_events_status_check;
alter table public.ops_action_events add constraint ops_action_events_status_check
  check (status in ('pending', 'sent', 'succeeded', 'failed', 'unverified', 'cancelled', 'expired'));
alter table public.ops_action_events drop constraint if exists ops_action_events_event_check;
alter table public.ops_action_events add constraint ops_action_events_event_check
  check (event in ('opened', 'mark_sent', 'succeed', 'fail', 'mark_unverified', 'reconciled', 'defer', 'cancel', 'expire',
                   'approved', 'rejected', 'harm_flagged'));

-- ─── 2. The lifecycle (= OPS_ACTION_TRANSITIONS) ─────────────────────────────────────────────────────

create or replace function public.ops_action_next_status(p_status text, p_event text) returns text
language sql immutable set search_path = '' as $$
  select case p_status || ':' || p_event
    when 'pending:mark_sent' then 'sent'
    when 'pending:fail' then 'failed'
    when 'pending:defer' then 'pending'
    when 'pending:cancel' then 'cancelled'
    when 'pending:expire' then 'expired'
    when 'sent:succeed' then 'succeeded'
    when 'sent:fail' then 'failed'
    when 'sent:mark_unverified' then 'unverified'
    when 'sent:defer' then 'pending'
    when 'sent:cancel' then 'cancelled'
    when 'sent:expire' then 'expired'
    when 'unverified:reconciled' then 'succeeded'
    when 'unverified:fail' then 'failed'
  end;
$$;

-- Moves an action through its lifecycle and appends the event (replaces 0691's; same signature). New since 0691:
-- `cancel` and `expire` settle the action and clear `sent_at` (nothing went out); `mark_sent` is refused before
-- `not_before`; `defer` is refused here, because a deferral needs its time and its bound (`ops_defer_action`).
create or replace function public.ops_action_transition(
  p_org uuid, p_action uuid, p_event text, p_result jsonb default null, p_error text default null, p_approved_by uuid default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_not_before timestamptz;
  v_next text;
begin
  if p_event = 'defer' then
    raise exception 'a deferral names its time and bound: call ops_defer_action' using errcode = '22023';
  end if;
  select status, not_before into v_status, v_not_before from public.ops_actions where id = p_action and org_id = p_org for update;
  if v_status is null then
    raise exception 'action % not found in this org', p_action using errcode = 'P0002';
  end if;
  v_next := public.ops_action_next_status(v_status, p_event);
  if v_next is null then
    raise exception 'cannot % a % action', p_event, v_status using errcode = 'OP002';
  end if;
  if p_event = 'mark_sent' and v_not_before is not null and v_not_before > now() then
    raise exception 'action % is deferred until %', p_action, v_not_before using errcode = 'OP002';
  end if;
  update public.ops_actions
     set status = v_next,
         sent_at = case when v_next = 'sent' then now() when p_event in ('cancel', 'expire') then null else sent_at end,
         approved_by = coalesce(p_approved_by, approved_by),
         result = coalesce(p_result, result),
         error = coalesce(p_error, error),
         settled_at = case when v_next in ('succeeded', 'failed', 'cancelled', 'expired') then now() end,
         updated_at = now()
   where id = p_action and org_id = p_org;
  insert into public.ops_action_events (org_id, action_id, event, status, detail)
  values (p_org, p_action, p_event, v_next, case when p_error is not null then jsonb_build_object('error', p_error) end);
  return v_next;
end;
$$;

-- ─── 3. A deferral ───────────────────────────────────────────────────────────────────────────────────

-- "Not now, until p_until" (D-ORC38), from `pending` (held before the call) or `sent` (the executor answered so).
-- Returns the action's status: `pending` (deferred; `not_before` = p_until, `sent_at` cleared) or `expired` (the
-- deferral would end more than p_max_defer_min minutes after the action's FIRST deferral — this one, when it has
-- none). Either way one event is appended with the time and the reason, so the history says what was waited for.
create or replace function public.ops_defer_action(
  p_org uuid, p_action uuid, p_until timestamptz, p_reason text, p_max_defer_min integer
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_act public.ops_actions;
  v_first timestamptz;
  v_next text;
begin
  if p_until is null or p_reason is null or length(btrim(p_reason)) not between 1 and 200 then
    raise exception 'a deferral needs its time and a reason' using errcode = '22023';
  end if;
  if p_max_defer_min is null or p_max_defer_min < 1 then
    raise exception 'maxDeferMin must be at least one minute' using errcode = '22023';
  end if;
  select * into v_act from public.ops_actions where id = p_action and org_id = p_org for update;
  if v_act.id is null then
    raise exception 'action % not found in this org', p_action using errcode = 'P0002';
  end if;
  if public.ops_action_next_status(v_act.status, 'defer') is null then
    raise exception 'cannot defer a % action', v_act.status using errcode = 'OP002';
  end if;
  -- The bound runs from the FIRST deferral, read from the action's own history: the partition is pruned by the
  -- action's own created_at (events are never older than their action).
  select min(e.created_at) into v_first
    from public.ops_action_events e
   where e.org_id = p_org and e.action_id = p_action and e.event = 'defer' and e.created_at >= v_act.created_at;
  v_next := case when p_until > coalesce(v_first, now()) + make_interval(mins => p_max_defer_min) then 'expired' else 'pending' end;
  update public.ops_actions
     set status = v_next,
         not_before = case when v_next = 'pending' then p_until else not_before end,
         sent_at = null,
         error = case when v_next = 'expired' then left(format('deferred past %s min: %s', p_max_defer_min, p_reason), 1000) else error end,
         settled_at = case when v_next = 'expired' then now() end,
         updated_at = now()
   where id = p_action and org_id = p_org;
  insert into public.ops_action_events (org_id, action_id, event, status, detail)
  values (p_org, p_action, case when v_next = 'expired' then 'expire' else 'defer' end, v_next,
          jsonb_build_object('until', p_until, 'reason', p_reason, 'maxDeferMin', p_max_defer_min));
  return v_next;
end;
$$;

-- ─── Grants ──────────────────────────────────────────────────────────────────────────────────────────

revoke all on function public.ops_action_next_status(text, text) from public, anon, authenticated;
revoke all on function public.ops_action_transition(uuid, uuid, text, jsonb, text, uuid) from public, anon, authenticated;
revoke all on function public.ops_defer_action(uuid, uuid, timestamptz, text, integer) from public, anon, authenticated;
grant execute on function public.ops_action_transition(uuid, uuid, text, jsonb, text, uuid) to service_role;
grant execute on function public.ops_defer_action(uuid, uuid, timestamptz, text, integer) to service_role;
