-- Silvicom 360 — 0695 the Follow-ups desk becomes the case desk: where a case came from, which playbook
-- run works it, how far it has been escalated, and the one door a playbook acts through
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md ORC-C1 — D-ORC7, D-ORC8, D-ORC12, D-ORC22)
--
-- ── WHY ──────────────────────────────────────────────────────────────────────────────────────────
-- D-ORC7: `follow_ups` is THE case table. A second table for playbook cases would be a second source of
-- truth for "what is open and who owns it" — the desk already has assignee, call-back, snooze, outcome
-- codes, an append-only action record and one bulk door (0653, 0665). What it lacks is what a playbook
-- needs to own a case beside a person, and that is all this migration adds. Signals stay in their own
-- tables (`samsara_warnings`, `idle_episodes`, `card_fraud_incidents`, `fuel_exceptions`); the case points
-- at the one that opened it.
--
-- ── 1. FIVE COLUMNS ON THE CASE ──────────────────────────────────────────────────────────────────
--   source_kind, source_id  the signal row that opened the case. Both or neither (old rule lines have
--                           neither: their source is the rule's warnings, read through `rule_key`).
--                           `source_id` is text: the signal tables' keys are uuids, a connector's is its
--                           name (`samsara`).
--   run_id                  the playbook run working the case (`ops_playbook_runs`, ORC-K2). No foreign
--                           key: that table is partitioned by month (Q-ORC1), and a foreign key to a
--                           partitioned table must name its partition key, which the case cannot know.
--                           The runner writes it; the matrix of K2 owns that side.
--   escalation_level        the ladder's rung, 0 = never escalated (D-ORC22). Never goes down: a rung is
--   escalated_at            history, and the colour reads it (`caseColour`, D-ORC9). Level 0 ⇔ no time.
--   closed_by_policy        `policy:<playbook>` when a PLAYBOOK closed the case (its recheck proved it
--                           fixed); null when a person did. This is the line D-ORC8 turns on: a case
--                           closed by a person is never re-opened by a playbook. `closed_by` alone cannot
--                           say it — it is nulled when the user is deleted (0653 `on delete set null`).
-- No severity column (plan amended 2026-12-02): D-ORC12's "critical" is the existing `severity = 'urgent'`.
--
-- ── 2. TWO NEW SUBJECTS ──────────────────────────────────────────────────────────────────────────
-- `subject_kind` gains `card` (a fuel card) and `connector` (a data feed gone stale — one case for the
-- office, not one per truck, D-ORC6). Their key rides in the existing `subject_samsara_id` column: the
-- canonical card id, or the connector's name. The column's name is wrong for them and renaming it is the
-- four-step dance (MIGRATION-DISCIPLINE.md), out of this plan's scope; its comment below says so, and
-- the open-problem unique index (0653) dedups the new kinds with no change (D-ORC8).
--
-- ── 3. THE RECORD NAMES A PLAYBOOK AS PLAINLY AS A PERSON ────────────────────────────────────────
-- `follow_up_actions.actor_id` is NOT NULL and references auth.users: only a person could act. A playbook
-- acts as its policy principal (`policy:idling`, AI-NATIVE §10), which is no login. So: `actor_id` may be
-- null, the new `policy` column names the playbook, and exactly one of the two is set (CHECK). Three
-- actions join the CHECK — `escalated`, `reopened`, and the playbook's close reuses `closed_fixed`. The
-- record stays append-only: ADD COLUMN and DROP NOT NULL rewrite no row and fire no row trigger, and
-- WD011's guard is untouched. Every existing row has an actor, so the new CHECK validates as it is added.
--
-- ── 4. THE PLAYBOOK'S ONE DOOR: act_on_follow_up_as_policy ───────────────────────────────────────
-- A person acts through `act_on_follow_ups` (0665). A playbook gets its own door rather than a flag on
-- that one, because what it may do is narrower and each limit is a ruling:
--   escalated   one rung up the ladder (D-ORC22). Refused on a closed case and on a line a person set
--               aside (D-ORC10: a snooze is a person's decision; an urgent warning ends it first). A
--               level at or below the current one is a REPLAY — the runner retried a step — and changes
--               nothing (returns `changed: false`), so a ladder can never ring twice for one rung.
--   closed_fixed the playbook's recheck proved it fixed. Only on a case no PERSON has acted on
--               (incident.io's "auto-close only untouched", D-ORC8's why): closing a line under somebody
--               mid-call undoes their work. A touched case stays open; its colour is still GREEN from the
--               run (`caseColour` reads the run), and the person closes it.
--   reopened    the same problem came back within the rule's window. Only on a case a PLAYBOOK closed,
--               never one a person closed (D-ORC8) — then the caller opens a NEW case. Refused too when
--               the same problem already has an open case (the unique index would say so; this says it
--               in words).
-- SQLSTATEs are 0653/0665's — WD012 not found, WD013 version, WD014 invalid — plus:
--   WD018 a playbook may not do that to this case: a person's decision stands (closed by a person, set
--         aside, touched), or the re-open window has passed, or the problem is already open again.
-- The policy name is checked for shape here; whether the playbook may act at all (mode, kill switch,
-- limits, D-ORC11) is the runner's question, asked before this (ORC-K3). The database cannot see a mode.
--
-- New columns and a new function, no reader yet: the API's reader (ORC-C2b) and the ladder (ORC-C3) are
-- later merges (`lint:migration-ordering`; the deploy window, MIGRATION-DISCIPLINE.md). Old code survives
-- the new schema: every new column is nullable or defaulted, and no row carries a new action, subject or
-- null actor until those merges write one.
--
-- Rollback: drop function act_on_follow_up_as_policy; delete no rows (none carry the new values before
-- ORC-C3); restore 0665's action CHECK and 0653's subject CHECK; set actor_id not null; drop the added
-- columns and constraints.

-- ── 1. the case ─────────────────────────────────────────────────────────────────────────────────
alter table public.follow_ups
  add column if not exists source_kind       text,
  add column if not exists source_id         text,
  add column if not exists run_id            uuid,
  add column if not exists escalation_level  smallint not null default 0,
  add column if not exists escalated_at      timestamptz,
  add column if not exists closed_by_policy  text;

alter table public.follow_ups
  drop constraint if exists follow_ups_source_kind_known,
  add constraint follow_ups_source_kind_known
    check (source_kind is null or source_kind in (
      'samsara_warning', 'idle_episode', 'card_fraud_incident', 'fuel_exception', 'tpms_episode', 'connector')),
  drop constraint if exists follow_ups_source_whole,
  add constraint follow_ups_source_whole
    check ((source_kind is null) = (source_id is null) and (source_id is null or length(btrim(source_id)) > 0)),
  drop constraint if exists follow_ups_escalation_level_range,
  add constraint follow_ups_escalation_level_range check (escalation_level between 0 and 10),
  drop constraint if exists follow_ups_escalation_has_time,
  add constraint follow_ups_escalation_has_time check ((escalation_level = 0) = (escalated_at is null)),
  drop constraint if exists follow_ups_closed_by_policy_shape,
  add constraint follow_ups_closed_by_policy_shape
    check (closed_by_policy is null or (status = 'closed' and closed_by is null and closed_by_policy ~ '^policy:[a-z][a-z0-9_]*$'));

alter table public.follow_ups drop constraint if exists follow_ups_subject_kind_check;
alter table public.follow_ups add constraint follow_ups_subject_kind_check
  check (subject_kind in ('truck', 'trailer', 'driver', 'card', 'connector'));

-- A new signal for an open case attaches to it (D-ORC8): the playbook finds the case by its signal.
create index if not exists idx_follow_ups_source on public.follow_ups (org_id, source_kind, source_id)
  where source_kind is not null;
create index if not exists idx_follow_ups_run on public.follow_ups (run_id) where run_id is not null;

comment on column public.follow_ups.source_kind is '0695 (D-ORC7): the kind of signal row that opened the case; null on a rule line (its source is its rule''s warnings).';
comment on column public.follow_ups.source_id is '0695 (D-ORC7): that signal row''s key (uuid as text, or a connector''s name). Set with source_kind or not at all.';
comment on column public.follow_ups.run_id is '0695 (D-ORC7): the playbook run working the case (ops_playbook_runs.id). No FK: that table is partitioned by month.';
comment on column public.follow_ups.escalation_level is '0695 (D-ORC22): the escalation ladder''s rung, 0 = never escalated. Only rises, through act_on_follow_up_as_policy.';
comment on column public.follow_ups.escalated_at is '0695 (D-ORC22): when the last rung was taken. Null exactly when escalation_level = 0.';
comment on column public.follow_ups.closed_by_policy is '0695 (D-ORC8): policy:<playbook> when a playbook closed the case; null when a person did. A playbook re-opens only its own closes.';
comment on column public.follow_ups.subject_samsara_id is '0653 (D-WD4): the subject''s key. Samsara''s id for a truck, trailer or driver; since 0695 also the canonical card id (subject_kind card) or the connector''s name (subject_kind connector). Name kept: a rename is the four-step dance, outside ORC-C1.';

-- ── 2. the record ───────────────────────────────────────────────────────────────────────────────
alter table public.follow_up_actions
  alter column actor_id drop not null,
  add column if not exists policy            text,
  add column if not exists escalation_level  smallint;

alter table public.follow_up_actions
  drop constraint if exists follow_up_actions_one_actor,
  add constraint follow_up_actions_one_actor
    check ((actor_id is null) <> (policy is null) and (policy is null or policy ~ '^policy:[a-z][a-z0-9_]*$')),
  drop constraint if exists follow_up_actions_escalation_level,
  add constraint follow_up_actions_escalation_level
    check ((action = 'escalated') = (escalation_level is not null) and (escalation_level is null or escalation_level between 1 and 10)),
  drop constraint if exists follow_up_actions_action_check,
  add constraint follow_up_actions_action_check check (action in (
    'called', 'no_answer', 'sent_to_shop', 'note', 'assigned',
    'closed_fixed', 'closed_not_a_problem', 'snoozed', 'unsnoozed',
    'escalated', 'reopened'));

comment on column public.follow_up_actions.policy is '0695 (D-ORC22, AI-NATIVE §10): policy:<playbook> when a playbook acted; null when a person did (actor_id). Exactly one is set.';
comment on column public.follow_up_actions.escalation_level is '0695 (D-ORC22): the rung an escalated action took. Set exactly on escalated rows.';

-- ── 3. the playbook's door ──────────────────────────────────────────────────────────────────────
create or replace function public.act_on_follow_up_as_policy(
  p_org_id              uuid,
  p_follow_up_id        uuid,
  p_policy              text,
  p_action              text,
  p_expected_version    int,
  p_note                text default null,
  p_escalation_level    smallint default null,
  p_reopen_window_days  int default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now      timestamptz := now();
  v_case     public.follow_ups%rowtype;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_target   text;
begin
  if p_policy is null or p_policy !~ '^policy:[a-z][a-z0-9_]*$' then
    raise exception 'invalid_action: % is not a policy principal (policy:<playbook>)', coalesce(p_policy, 'null') using errcode = 'WD014';
  end if;
  if p_action is null or p_action not in ('escalated', 'closed_fixed', 'reopened') then
    raise exception 'invalid_action: a playbook may not %', coalesce(p_action, 'null') using errcode = 'WD014';
  end if;
  if v_note is not null and length(v_note) > 2000 then
    raise exception 'invalid_action: note exceeds 2000 characters' using errcode = 'WD014';
  end if;

  select * into v_case from public.follow_ups where id = p_follow_up_id and org_id = p_org_id for update;
  if not found then
    raise exception 'not_found: follow-up % does not exist in org %', p_follow_up_id, p_org_id using errcode = 'WD012';
  end if;

  -- A replayed rung is a no-op, asked BEFORE the version: the runner's retry may follow a person's act.
  if p_action = 'escalated' then
    if p_escalation_level is null or p_escalation_level not between 1 and 10 then
      raise exception 'invalid_action: escalating needs a rung from 1 to 10, got %', coalesce(p_escalation_level::text, 'none') using errcode = 'WD014';
    end if;
    if p_escalation_level <= v_case.escalation_level then
      return jsonb_build_object('follow_up_id', v_case.id, 'changed', false, 'version', v_case.version);
    end if;
  end if;

  if v_case.version <> p_expected_version then
    raise exception 'conflict: follow-up version is %, expected %', v_case.version, p_expected_version using errcode = 'WD013';
  end if;

  if p_action = 'escalated' then
    if v_case.status = 'closed' then
      raise exception 'invalid_action: a closed follow-up is not escalated' using errcode = 'WD014';
    end if;
    if v_case.snoozed_until is not null and v_case.snoozed_until > v_now then
      raise exception 'policy_refused: follow-up % is set aside by a person until %', v_case.id, v_case.snoozed_until using errcode = 'WD018';
    end if;
    v_target := v_case.status;
    update public.follow_ups
       set escalation_level = p_escalation_level, escalated_at = v_now, version = v_case.version + 1, updated_at = v_now
     where id = v_case.id;

  elsif p_action = 'closed_fixed' then
    if v_case.status = 'closed' then
      raise exception 'invalid_action: follow-up % is already closed', v_case.id using errcode = 'WD014';
    end if;
    if exists (select 1 from public.follow_up_actions a where a.follow_up_id = v_case.id and a.actor_id is not null) then
      raise exception 'policy_refused: a person has acted on follow-up %; they close it', v_case.id using errcode = 'WD018';
    end if;
    v_target := 'closed';
    update public.follow_ups
       set status = 'closed', outcome = 'fixed', outcome_code = null, closed_at = v_now, closed_by = null,
           closed_by_policy = p_policy, due_at = null, snoozed_until = null, snoozed_at = null, snooze_reason = null,
           version = v_case.version + 1, updated_at = v_now
     where id = v_case.id;

  else -- reopened
    if v_case.status <> 'closed' then
      raise exception 'invalid_action: follow-up % is open', v_case.id using errcode = 'WD014';
    end if;
    if v_case.closed_by_policy is null then
      raise exception 'policy_refused: a person closed follow-up %; open a new case', v_case.id using errcode = 'WD018';
    end if;
    if p_reopen_window_days is null or p_reopen_window_days not between 1 and 30 then
      raise exception 'invalid_action: re-opening needs the rule''s window, 1 to 30 days' using errcode = 'WD014';
    end if;
    if v_case.closed_at < v_now - make_interval(days => p_reopen_window_days) then
      raise exception 'policy_refused: follow-up % closed more than % days ago; open a new case', v_case.id, p_reopen_window_days using errcode = 'WD018';
    end if;
    if exists (
      select 1 from public.follow_ups o
       where o.org_id = v_case.org_id and o.rule_key = v_case.rule_key and o.subject_kind = v_case.subject_kind
         and o.subject_samsara_id = v_case.subject_samsara_id and o.status <> 'closed'
    ) then
      raise exception 'policy_refused: the same problem is already open; attach to it' using errcode = 'WD018';
    end if;
    v_target := 'new';
    update public.follow_ups
       set status = 'new', outcome = null, outcome_code = null, closed_at = null, closed_by = null, closed_by_policy = null,
           version = v_case.version + 1, updated_at = v_now
     where id = v_case.id;
  end if;

  insert into public.follow_up_actions
    (org_id, follow_up_id, action, from_status, to_status, note, actor_id, policy, escalation_level, created_at)
  values
    (p_org_id, v_case.id, p_action, v_case.status, v_target, v_note, null, p_policy,
     case when p_action = 'escalated' then p_escalation_level end, v_now);

  return jsonb_build_object('follow_up_id', v_case.id, 'changed', true, 'from_status', v_case.status,
                            'to_status', v_target, 'version', v_case.version + 1);
end;
$$;

revoke all on function public.act_on_follow_up_as_policy(uuid, uuid, text, text, int, text, smallint, int) from public, anon, authenticated;
grant execute on function public.act_on_follow_up_as_policy(uuid, uuid, text, text, int, text, smallint, int) to service_role;
comment on function public.act_on_follow_up_as_policy(uuid, uuid, text, text, int, text, smallint, int) is
  '0695 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC8, D-ORC22): a playbook''s one door onto a case — escalate one rung (a replayed rung is a no-op), close an untouched case as fixed, or re-open a case it closed itself within the rule''s window. A person''s decision is never undone (WD018).';
