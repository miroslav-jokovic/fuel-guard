-- 0725 — a call's end wakes its run, once: the wake sweep matches an event by kind AND, where named, by its key
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md §3 "WAKE: … driver replied · call ended", ORC-W2;
-- orchestrator-log/2026-12-04-orc-w2-wakes.md "Call end").
--
-- 0719's `ops_wake_from_ledger(since, kinds)` wakes a waiting run on any event of the given kinds on its own message.
-- That fits a text reply (`replied`, one event per answer). It does not fit a call: lane V's voice webhooks (0721,
-- `messaging/voice/callEvents.ts`) write several events on one call — `answered` / `voicemail` / `no_answer` / `busy`,
-- a status `completed` when the line closes, and THEN, once per call, `completed` with event key `call:summary`,
-- whose detail carries the outcome, our summary and `optedOut`. Waking on the kind `completed` would wake the run at
-- the line's close, before the summary exists, and again at the summary: two turns, the first one blind.
--
-- So this adds `ops_wake_from_events(since, events)`, `events` a JSON list of `{kind}` or `{kind, key}`: an entry
-- with a key matches only that event key. The runner sends the list each tick from packages/shared/src/ops/wake.ts
-- (`OPS_WAKE_EVENTS`, in the merge after this one: `[{kind: "replied"}, {kind: "completed", key: "call:summary"}]`),
-- so the shared list stays the one statement of what wakes a run, as 0719's kinds were.
--
-- Everything else is 0719's rule, unchanged: a scheduled/waiting run only, locked SKIP LOCKED; an event older than
-- the run wakes nothing; once per event (its `wake_<event>` step); the run due now. Two additions:
--   · STOP never wakes a run to act. 0719 refused `opted_out` as a kind; this refuses it too, AND skips any event
--     whose detail says `optedOut: true` — a call in which the driver said stop. That call's opt-out is recorded on
--     its own (`optout:scan`, an `opted_out` event, and the driver's choice), and the run meets it at its recheck
--     through the executor's own doors (consent, opt-out), never early because of it.
--   · The wake step's `woke` names the event key when the matching entry named one (`call:summary`), else the kind
--     (`replied`) — what the desk words (lane C) read.
--
-- 0719's function stays: production's runner calls it until the code that calls this one is released. It is dropped
-- a release after that (MIGRATION-DISCIPLINE: a function goes only after its last reader).
--
-- ⚠ DEPLOY WINDOW: a new function, no change to any existing one. Old code never calls it. The code that calls it
-- ships in the merge AFTER this one (a function reader is held behind its migration; lint:migration-ordering cannot
-- see functions). Rollback: drop the function; 0719's sweep still runs.

create or replace function public.ops_wake_from_events(p_since timestamptz, p_events jsonb)
returns table (org_id uuid, run_id uuid, run_created_at timestamptz, event_id uuid, event_kind text, event_key text, playbook_key text)
language plpgsql security definer set search_path = '' as $$
declare
  e record;
  v_run public.ops_playbook_runs;
  v_step text;
  v_replayed boolean;
begin
  if p_since is null or p_since < now() - interval '1 day' then
    raise exception 'a wake sweep looks back at most a day' using errcode = '22023';
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) = 0 then
    raise exception 'a wake sweep names the events that wake' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_events) x
     where jsonb_typeof(x) <> 'object' or jsonb_typeof(x -> 'kind') is distinct from 'string'
        or (x ? 'key' and jsonb_typeof(x -> 'key') <> 'string')
  ) then
    raise exception 'each wake event is {kind} or {kind, key}, both text' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_events) x where x ->> 'kind' = 'opted_out') then
    raise exception 'an opt-out never wakes a run to act' using errcode = '22023';
  end if;

  for e in
    select ev.id as ev_id, ev.org_id as ev_org, ev.kind as ev_kind, ev.event_key as ev_key, ev.occurred_at as ev_at,
           c.id as comm_id, c.run_id as comm_run, w.x ->> 'key' as spec_key
      from public.communication_events ev
      join public.communications c on c.id = ev.communication_id and c.org_id = ev.org_id
      join lateral (
        select x from jsonb_array_elements(p_events) x
         where x ->> 'kind' = ev.kind and (not (x ? 'key') or x ->> 'key' = ev.event_key)
         limit 1
      ) w on true
     where ev.recorded_at >= p_since
       and ev.kind in (select x ->> 'kind' from jsonb_array_elements(p_events) x) -- 0719's (kind, recorded_at) index
       and c.run_id is not null
       and coalesce(ev.detail ->> 'optedOut', 'false') <> 'true'
     order by ev.recorded_at, ev.id
  loop
    v_step := 'wake_' || replace(e.ev_id::text, '-', '');
    v_run := null;
    select * into v_run from public.ops_playbook_runs r
     where r.id = e.comm_run and r.org_id = e.ev_org and r.state in ('scheduled', 'waiting')
     for update skip locked;
    continue when v_run.id is null;
    continue when e.ev_at < v_run.created_at;
    continue when exists (
      select 1 from public.ops_playbook_steps s
       where s.run_id = v_run.id and s.run_created_at = v_run.created_at and s.step_key = v_step
    );

    -- As 0719: recorded under the claim that will serve it (the next one); the existence check above is the once.
    select rs.replayed into v_replayed
      from public.ops_record_step(v_run.org_id, v_run.id, v_run.created_at, v_step, v_run.attempts + 1, 'recheck', 'done',
        v_run.playbook_version, null, null, 'policy:' || v_run.playbook_key, null, null, null,
        jsonb_build_object('playbook', v_run.playbook_key, 'woke', coalesce(e.spec_key, e.ev_kind), 'eventId', e.ev_id,
          'communicationId', e.comm_id, 'answeredAt', e.ev_at, 'wasDueAt', v_run.due_at)) rs;
    continue when v_replayed;

    update public.ops_playbook_runs r
       set due_at = least(r.due_at, now()), version = r.version + 1, updated_at = now()
     where r.id = v_run.id and r.created_at = v_run.created_at;

    org_id := v_run.org_id; run_id := v_run.id; run_created_at := v_run.created_at;
    event_id := e.ev_id; event_kind := e.ev_kind; event_key := e.ev_key; playbook_key := v_run.playbook_key;
    return next;
  end loop;
end;
$$;

comment on function public.ops_wake_from_events(timestamptz, jsonb) is
  'ORC-W2 (0725): wakes each scheduled/waiting run whose own communication got an event matching p_events ({kind} or {kind, key}) since p_since — due now, once per event, as its wake_<event> step. Refuses opted_out and skips any event whose detail says optedOut. Replaces 0719 ops_wake_from_ledger once its caller is released. Service-role only.';

revoke all on function public.ops_wake_from_events(timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.ops_wake_from_events(timestamptz, jsonb) to service_role;
