-- 0719 — a driver's reply wakes the problem's run at once, not at its next recheck (ORC-W2)
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md §3 "WAKE: … driver replied · call ended · person
-- answered", ORC-W2; orchestrator-log/2026-12-04-orc-w2-wakes.md).
--
-- A run sleeps until its `due_at` (0691). Until now only time moved it, and a person's approval (0701
-- `ops_confirm_action` → `confirmed` → `scheduled`, due now — that wake already exists and is not touched here).
-- A driver who answers "on break, leaving in 10" waited the worker's whole recheck (10–30 min) to be read.
--
-- WHERE THE WAKE COMES FROM: the communications ledger (0694), not a hook in each channel. Every message a run
-- sends carries its `run_id` (`communicationsSenders.ts`); every answer to it lands on that message as a
-- `communication_events` row — `replied` for a text reply today (`recordDriverLineInbound`), and whatever kind
-- lane V records when a call ends. So ONE set-based sweep, called by the runner's tick before it claims, wakes
-- every run whose message was answered since `p_since` — any channel, present or future, and no channel's code
-- imports the ops module. The kinds that wake are the CALLER's list (`OPS_WAKE_EVENT_KINDS`), so a new channel's
-- event is a code change, never a migration.
--
-- STOP NEVER WAKES (ORC-W2's test). A STOP, or "don't text me" read as one (B4), is recorded as `opted_out` on
-- the message it answered and never as `replied` (`recordDriverLineInbound`'s stop branch). `opted_out` is not
-- in the wake list, and this function refuses a list that names it (22023): a sweep can never be configured to
-- wake a run on an opt-out. The run reads the opt-out at its own recheck, where the harness holds (D-ORC51).
--
-- ONCE PER ANSWER. The wake is recorded as the run's `wake_<event>` step (kind `recheck`, done) — the desk
-- timeline's record of why the run woke early — and an event that already has its step never wakes the run
-- again, whichever claim it was written under. The sweep's look-back overlaps ticks on purpose (a missed tick
-- loses nothing); this step is what makes the overlap harmless.
--
-- WHICH RUNS: `scheduled` or `waiting` ones only, locked SKIP LOCKED (a run being claimed this instant is
-- skipped, and the next sweep sees it). A `running` run is mid-turn: it is not woken now, and the next sweep —
-- after it settles — wakes it if the answer is still inside the look-back. `awaiting_confirm` waits for a
-- person, not a driver. An ended run is not reopened: a reply to an escalated problem is the desk's. An answer
-- older than the run is not about it.
--
-- ⚠ DEPLOY WINDOW (MIGRATION-DISCIPLINE §the-deploy-window). A new function and a new index, no reader yet: old
-- code never calls it. Its caller (the runner's tick, `modules/ops/wakes.ts`) ships in a LATER merge
-- (`lint:migration-ordering` cannot see functions — the reader PR names the `pg_proc` check).
-- Rollback: drop the function and the index; the `wake_*` steps it wrote stay (append-only evidence).

-- The sweep reads one kind over the last few minutes every 30 seconds: without this, each tick scans the month's
-- partition. Partitioned like its table (0694), so each month's partition gets its own.
create index if not exists ix_communication_events_kind_recorded on public.communication_events (kind, recorded_at);

create or replace function public.ops_wake_from_ledger(p_since timestamptz, p_kinds text[])
returns table (org_id uuid, run_id uuid, run_created_at timestamptz, event_id uuid, event_kind text, playbook_key text)
language plpgsql security definer set search_path = '' as $$
declare
  e record;
  v_run public.ops_playbook_runs;
  v_key text;
  v_replayed boolean;
begin
  if p_since is null or p_since < now() - interval '1 day' then
    raise exception 'a wake sweep looks back at most a day' using errcode = '22023';
  end if;
  if p_kinds is null or cardinality(p_kinds) = 0 then
    raise exception 'a wake sweep names the event kinds that wake' using errcode = '22023';
  end if;
  if 'opted_out' = any(p_kinds) then
    raise exception 'an opt-out never wakes a run to act' using errcode = '22023';
  end if;

  for e in
    select ev.id as ev_id, ev.org_id as ev_org, ev.kind as ev_kind, ev.occurred_at as ev_at, c.id as comm_id, c.run_id as comm_run
      from public.communication_events ev
      join public.communications c on c.id = ev.communication_id and c.org_id = ev.org_id
     where ev.recorded_at >= p_since
       and ev.kind = any(p_kinds)
       and c.run_id is not null
     order by ev.recorded_at, ev.id
  loop
    v_key := 'wake_' || replace(e.ev_id::text, '-', '');
    v_run := null;
    select * into v_run from public.ops_playbook_runs r
     where r.id = e.comm_run and r.org_id = e.ev_org and r.state in ('scheduled', 'waiting')
     for update skip locked;
    continue when v_run.id is null;
    continue when e.ev_at < v_run.created_at;
    continue when exists (
      select 1 from public.ops_playbook_steps s
       where s.run_id = v_run.id and s.run_created_at = v_run.created_at and s.step_key = v_key
    );

    -- Recorded under the claim that will serve it (the next one); the existence check above, not this attempt,
    -- is what keeps it to once.
    select rs.replayed into v_replayed
      from public.ops_record_step(v_run.org_id, v_run.id, v_run.created_at, v_key, v_run.attempts + 1, 'recheck', 'done',
        v_run.playbook_version, null, null, 'policy:' || v_run.playbook_key, null, null, null,
        jsonb_build_object('playbook', v_run.playbook_key, 'woke', e.ev_kind, 'eventId', e.ev_id,
          'communicationId', e.comm_id, 'answeredAt', e.ev_at, 'wasDueAt', v_run.due_at)) rs;
    continue when v_replayed;

    update public.ops_playbook_runs r
       set due_at = least(r.due_at, now()), version = r.version + 1, updated_at = now()
     where r.id = v_run.id and r.created_at = v_run.created_at;

    org_id := v_run.org_id; run_id := v_run.id; run_created_at := v_run.created_at;
    event_id := e.ev_id; event_kind := e.ev_kind; playbook_key := v_run.playbook_key;
    return next;
  end loop;
end;
$$;

comment on function public.ops_wake_from_ledger(timestamptz, text[]) is
  'ORC-W2 (0719): wakes each scheduled/waiting run whose own message was answered (communication_events of the given kinds since p_since) — due now, once per event, recorded as its wake_<event> step. Refuses opted_out. Fleet-wide like ops_claim_runs; each row carries its org. Service-role only.';

revoke all on function public.ops_wake_from_ledger(timestamptz, text[]) from public, anon, authenticated;
grant execute on function public.ops_wake_from_ledger(timestamptz, text[]) to service_role;
