-- 0703 — ORC-K5: the review ledger, the harm breaker and the promotion preconditions
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md §4b D-ORC31–D-ORC34, Q-ORC13–Q-ORC15, ruled
-- 2026-12-03; orchestrator-log/2026-12-03-ORC-K4b.md "BLOCKER: the promotion evidence has no record").
--
-- K4b refused every promotion out of Watch with `evidence_not_recorded`, because nothing recorded a person's
-- review of a decision, or a send that should not have happened. This migration is that record, and the rules
-- around a promotion that the database itself enforces:
--
-- 1. `ops_reviews` — APPEND-ONLY. One person's verdict on one decision the engine recorded: was the problem
--    real (`real · not_real · cannot_tell`), and did a send do harm (`harm_kind`, D-ORC33). A correction is a
--    new row; the newest row per (decision, reviewer) counts. Evidence a promotion rests on, so it is pinned
--    in RETENTION_FORBIDDEN. Not partitioned: D-ORC31 caps the sample at 30 a day per playbook.
-- 2. `ops_action_events.event` gains `harm_flagged`: a send found harmful, by the machine checker
--    (`policy:<key>`) or a reviewer (`user:<uuid>`). It is the one record ORC-K6 reads to open the urgent engine
--    case (D-ORC40, `followups.open_case`, built by lane C in ORC-C4) — K5 records the need, K6 opens it.
-- 3. The breaker (D-ORC33). Any harmful send lowers that playbook for that org to `watch` in the SAME
--    transaction that records the harm, with an `ops_promotions` row decided as `policy:ops-breaker`. So
--    `ops_promotions.decided_by` may now be null, and only when `decided_as` names the breaker.
-- 4. `ops_playbook_settings.pilot_all` — the explicit fleet-wide act (D-ORC34, Q-ORC15): an empty pilot list is
--    now nobody, not everybody. Written here through `ops_save_settings`; READ from the next lane K merge
--    (ORC-K6), because a column and its first reader ship in two merges (lint:migration-ordering). Until then
--    nobody can set it, so every org's value is the default, false — which is what the runner assumes.
-- 5. `ops_save_settings` (replaced, same signature) enforces D-ORC34 in the database as well as the route:
--    pilot ∩ holdout = ∅; leaving Watch needs a non-empty pilot AND holdout of active vehicles; `act` of a
--    driver-facing playbook needs counsel's attestation on the promotion row. Each fails CLOSED: a caller that
--    does not say the playbook is not about vehicles, or not driver-facing, gets the check.
-- 6. `ops_record_harm_check`, `ops_record_review` — the only writers of the harm records and the reviews.
-- 7. `ops_promotion_evidence` — every evidence count of D-ORC32, defined once, here.
--
-- ⚠ DEPLOY WINDOW: one new table, three new functions, one replaced function, one wider CHECK, a dropped
-- NOT NULL and two new columns. Old code names neither new column and calls no new function; every new value
-- (`harm_flagged`, a null `decided_by`, `pilot_all`) is written only by the functions created here, so no old
-- CHECK ever sees one. The replaced `ops_save_settings` refuses a promotion out of Watch that the old one took —
-- in the minutes before the new route ships, the old route can only ever ask for one with no evidence, which
-- K4b already refused. Rollback: drop the new functions, restore 0701's `ops_save_settings`; the table, the
-- columns and the CHECK stay (their rows are evidence).

-- ─── 1. Reviews ──────────────────────────────────────────────────────────────────────────────────────

create table if not exists public.ops_reviews (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- The decision reviewed: one step, named as D-ORC4 keys it. No FK: steps are partitioned (0691's header).
  run_id uuid not null,
  run_created_at timestamptz not null,
  step_key text not null check (step_key ~ '^[a-z][a-z0-9_]{0,62}$'),
  attempt integer not null check (attempt >= 1),
  playbook_key text not null check (playbook_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  -- The STEP's version: D-ORC32 counts only the current version's decisions.
  playbook_version integer not null check (playbook_version >= 1),
  reviewer uuid not null references auth.users(id) on delete restrict,
  verdict text not null check (verdict in ('real', 'not_real', 'cannot_tell')),
  harm_kind text check (harm_kind in ('after_opt_out', 'quiet_hours', 'driving', 'wrong_driver', 'in_shop',
                                      'duplicate', 'limit_exceeded', 'wrong_content', 'dispute_upheld')),
  harmful boolean not null default false,
  note text check (length(note) <= 500),
  created_at timestamptz not null default now(),
  check (harmful = (harm_kind is not null))
);
create index if not exists ops_reviews_decision_idx on public.ops_reviews (org_id, run_id, step_key, attempt, reviewer, created_at desc);
create index if not exists ops_reviews_playbook_idx on public.ops_reviews (org_id, playbook_key, playbook_version, created_at desc);
alter table public.ops_reviews enable row level security;
comment on table public.ops_reviews is
  'OPS D-ORC31 (0703): append-only verdicts on recorded decisions — real or not, harmful or not; the newest per decision × reviewer counts. Promotion evidence; RETENTION_FORBIDDEN. Written only by ops_record_review.';

drop trigger if exists ops_reviews_append_only on public.ops_reviews;
create trigger ops_reviews_append_only before update or delete on public.ops_reviews
  for each row execute function public.ops_append_only();

-- ─── 2. A harmful send is an action event ─────────────────────────────────────────────────────────────

alter table public.ops_action_events drop constraint if exists ops_action_events_event_check;
alter table public.ops_action_events add constraint ops_action_events_event_check
  check (event in ('opened', 'mark_sent', 'succeed', 'fail', 'mark_unverified', 'reconciled', 'approved', 'rejected', 'harm_flagged'));

-- ─── 3. The breaker decides a promotion row ───────────────────────────────────────────────────────────

alter table public.ops_promotions alter column decided_by drop not null;
alter table public.ops_promotions add column if not exists decided_as text check (decided_as = 'policy:ops-breaker');
alter table public.ops_promotions drop constraint if exists ops_promotions_decider_check;
alter table public.ops_promotions add constraint ops_promotions_decider_check
  check ((decided_by is null) = (decided_as is not null));
comment on column public.ops_promotions.decided_as is
  'D-ORC33 (0703): the policy that made this change when no person did — only policy:ops-breaker, which only ever lowers a playbook to watch.';

-- ─── 4. Fleet-wide is an explicit act ─────────────────────────────────────────────────────────────────

alter table public.ops_playbook_settings add column if not exists pilot_all boolean not null default false;
alter table public.ops_playbook_settings drop constraint if exists ops_playbook_settings_cap_pilot_all_check;
alter table public.ops_playbook_settings add constraint ops_playbook_settings_cap_pilot_all_check
  check (playbook_key <> '*' or not pilot_all);
comment on column public.ops_playbook_settings.pilot_all is
  'D-ORC34 (0703): the owner''s explicit fleet-wide act. False = only pilot vehicles may leave watch; an empty pilot list is nobody.';

-- ─── 5. The breaker ───────────────────────────────────────────────────────────────────────────────────

-- Lowers one playbook for one org to `watch` when it is above it, with its promotion row, and says whether it
-- did. Internal: called only by the two writers below, inside the transaction that records the harm, so a
-- harm is never on the record without the demotion it caused. Already at watch or below = nothing to lower.
create or replace function public.ops_trip_breaker(p_org uuid, p_playbook text, p_evidence jsonb)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_mode text;
begin
  select s.mode into v_mode from public.ops_playbook_settings s
   where s.org_id = p_org and s.playbook_key = p_playbook for update;
  if v_mode is null or v_mode not in ('confirm', 'act') then
    return false;
  end if;
  update public.ops_playbook_settings s
     set mode = 'watch', pilot_all = false, updated_by = null, updated_at = now()
   where s.org_id = p_org and s.playbook_key = p_playbook;
  insert into public.ops_promotions (org_id, playbook_key, from_mode, to_mode, evidence, decided_by, decided_as, note)
  values (p_org, p_playbook, v_mode, 'watch', p_evidence, null, 'policy:ops-breaker',
          'A harmful send tripped the breaker (D-ORC33). Re-promotion is an owner act with fresh evidence.');
  return true;
end;
$$;

-- ─── 6a. The machine harm check of one send ───────────────────────────────────────────────────────────

-- Records the check the runner made after a send (packages/shared/src/ops/harm.ts `checkHarm`), as a step of
-- its own on the run (`harm_<step>`, kind verify): `done` when clean, `held harmful_send` when not. With any
-- harmful kind it also appends `harm_flagged` to the action's history and trips the breaker — one transaction.
-- A replay (same run, step key and attempt) records nothing twice and trips nothing twice.
create or replace function public.ops_record_harm_check(
  p_org uuid, p_run uuid, p_run_created_at timestamptz, p_action uuid, p_step_key text, p_attempt integer,
  p_principal text, p_harmful text[], p_unchecked text[]
) returns table (step_id uuid, replayed boolean, demoted boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_run public.ops_playbook_runs;
  v_act public.ops_actions;
  v_step record;
  v_machine constant text[] := array['after_opt_out', 'quiet_hours', 'driving', 'wrong_driver', 'in_shop', 'duplicate', 'limit_exceeded'];
  v_bad boolean := coalesce(cardinality(p_harmful), 0) > 0;
  v_demoted boolean := false;
begin
  select * into v_run from public.ops_playbook_runs r where r.id = p_run and r.created_at = p_run_created_at and r.org_id = p_org;
  select * into v_act from public.ops_actions a where a.id = p_action and a.org_id = p_org;
  if v_run.id is null or v_act.id is null or v_act.run_id <> p_run then
    raise exception 'run % or action % not found in this org', p_run, p_action using errcode = 'P0002';
  end if;
  if not (coalesce(p_harmful, '{}') <@ v_machine and coalesce(p_unchecked, '{}') <@ v_machine) then
    raise exception 'a machine harm check names only machine kinds' using errcode = '22023';
  end if;
  select * into v_step from public.ops_record_step(
    p_org, p_run, p_run_created_at, p_step_key, p_attempt, 'verify', case when v_bad then 'held' else 'done' end,
    v_run.playbook_version, case when v_bad then 'harmful_send' end, null, p_principal, null, p_action, null,
    jsonb_build_object('playbook', v_run.playbook_key, 'harm', jsonb_build_object(
      'kinds', to_jsonb(coalesce(p_harmful, '{}')), 'unchecked', to_jsonb(coalesce(p_unchecked, '{}')), 'actionId', p_action)));
  if v_step.replayed then
    return query select v_step.step_id, true, false;
    return;
  end if;
  if v_bad then
    insert into public.ops_action_events (org_id, action_id, event, status, detail)
    values (p_org, p_action, 'harm_flagged', v_act.status, jsonb_build_object(
      'by', p_principal, 'playbook', v_run.playbook_key, 'playbookVersion', v_run.playbook_version,
      'kinds', to_jsonb(p_harmful), 'runId', p_run, 'stepKey', v_act.step_key));
    v_demoted := public.ops_trip_breaker(p_org, v_run.playbook_key, jsonb_build_object('breaker', jsonb_build_object(
      'actionId', p_action, 'kinds', to_jsonb(p_harmful), 'by', p_principal, 'playbookVersion', v_run.playbook_version)));
  end if;
  return query select v_step.step_id, false, v_demoted;
end;
$$;

-- ─── 6b. A person's review ────────────────────────────────────────────────────────────────────────────

-- One reviewer's verdict on one decision: an `act` step, or a `verify` step that held (D-ORC31). Refuses:
--   · a decision that is not this org's or not this playbook's (P0002 / 22023);
--   · a reviewer who approved that very action in confirm — nobody grades their own confirmation (42501);
--   · a harm on a decision that sent nothing — only a send can be harmful (22023).
-- A harmful verdict appends `harm_flagged` and trips the breaker in the same transaction (D-ORC33). WHO may
-- review (the managers of the section owning the playbook's case category) is the route's: the section is a
-- fact of the playbook's declaration, which SQL does not hold.
create or replace function public.ops_record_review(
  p_org uuid, p_user uuid, p_playbook text, p_run uuid, p_run_created_at timestamptz, p_step_key text,
  p_attempt integer, p_verdict text, p_harm_kind text default null, p_note text default null
) returns table (review_id uuid, demoted boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_step public.ops_playbook_steps;
  v_act public.ops_actions;
  v_id uuid;
  v_demoted boolean := false;
begin
  select * into v_step from public.ops_playbook_steps s
   where s.run_id = p_run and s.run_created_at = p_run_created_at and s.step_key = p_step_key
     and s.attempt = p_attempt and s.org_id = p_org;
  if v_step.id is null then
    raise exception 'decision %/%/% not found in this org', p_run, p_step_key, p_attempt using errcode = 'P0002';
  end if;
  if v_step.detail ->> 'playbook' is distinct from p_playbook then
    raise exception 'that decision is not %''s', p_playbook using errcode = '22023';
  end if;
  if not (v_step.kind = 'act' or (v_step.kind = 'verify' and v_step.outcome = 'held' and v_step.step_key = 'verify')) then
    raise exception 'only an act or a held verify is a decision to review' using errcode = '22023';
  end if;
  if v_step.action_id is not null then
    select * into v_act from public.ops_actions a where a.id = v_step.action_id and a.org_id = p_org;
    if exists (
      select 1 from public.ops_action_events e
       where e.org_id = p_org and e.action_id = v_step.action_id and e.event = 'approved' and e.detail ->> 'by' = p_user::text
    ) then
      raise exception 'you approved this action, so you may not grade it' using errcode = '42501';
    end if;
  end if;
  if p_harm_kind is not null and (v_act.id is null or v_act.status not in ('sent', 'succeeded', 'unverified')) then
    raise exception 'only a send can be harmful, and this decision sent nothing' using errcode = '22023';
  end if;

  insert into public.ops_reviews (org_id, run_id, run_created_at, step_key, attempt, playbook_key, playbook_version,
                                  reviewer, verdict, harm_kind, harmful, note)
  values (p_org, p_run, p_run_created_at, p_step_key, p_attempt, p_playbook, v_step.playbook_version,
          p_user, p_verdict, p_harm_kind, p_harm_kind is not null, p_note)
  returning id into v_id;

  if p_harm_kind is not null then
    insert into public.ops_action_events (org_id, action_id, event, status, detail)
    values (p_org, v_act.id, 'harm_flagged', v_act.status, jsonb_build_object(
      'by', 'user:' || p_user::text, 'playbook', p_playbook, 'playbookVersion', v_step.playbook_version,
      'kinds', jsonb_build_array(p_harm_kind), 'runId', p_run, 'stepKey', p_step_key, 'reviewId', v_id));
    v_demoted := public.ops_trip_breaker(p_org, p_playbook, jsonb_build_object('breaker', jsonb_build_object(
      'actionId', v_act.id, 'kinds', jsonb_build_array(p_harm_kind), 'by', 'user:' || p_user::text,
      'reviewId', v_id, 'playbookVersion', v_step.playbook_version)));
  end if;
  return query select v_id, v_demoted;
end;
$$;

-- ─── 7. Settings, with D-ORC34's preconditions ────────────────────────────────────────────────────────

-- 0701's writer, unchanged in what it writes, plus:
--   · `pilotAll` (boolean) in the patch — only on a playbook in confirm or act after the change;
--   · pilot ∩ holdout = ∅, said in words before 0691's CHECK would say it in a constraint name (23514);
--   · leaving Watch (to confirm or act) needs a non-empty pilot AND holdout of the org's ACTIVE vehicles —
--     unless the route says the playbook is not about vehicles (`p_evidence.vehicleSubjects = false`);
--   · `act` needs counsel's attestation (`p_evidence.attestation.reference` and `.date`, not in the future) —
--     unless the route says no action of the playbook reaches a driver (`p_evidence.driverFacing = false`).
-- Absent flags get the checks: the safe reading of a caller that did not say.
create or replace function public.ops_save_settings(
  p_org uuid, p_playbook text, p_user uuid, p_patch jsonb,
  p_from_mode text default null, p_evidence jsonb default null, p_note text default null
) returns table (mode text, promotion_id uuid, updated_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.ops_playbook_settings;
  v_from text;
  v_to text;
  v_promo uuid;
  v_pilot uuid[];
  v_holdout uuid[];
  v_minutes integer[];
  v_key text;
  v_attested_on date;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'nothing to change' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if v_key not in ('mode', 'pilotVehicleIds', 'holdoutVehicleIds', 'limits', 'escalationMinutes', 'pilotAll') then
      raise exception 'unknown setting %', v_key using errcode = '22023';
    end if;
    if p_playbook = '*' and v_key <> 'mode' then
      raise exception 'the org cap takes a mode only' using errcode = '22023';
    end if;
  end loop;
  if p_patch ? 'pilotAll' and jsonb_typeof(p_patch -> 'pilotAll') <> 'boolean' then
    raise exception 'pilotAll must be true or false' using errcode = '22023';
  end if;

  select * into v_row from public.ops_playbook_settings s
   where s.org_id = p_org and s.playbook_key = p_playbook for update;
  if v_row.org_id is null then
    insert into public.ops_playbook_settings (org_id, playbook_key, mode, updated_by)
    values (p_org, p_playbook, case when p_playbook = '*' then 'act' else 'watch' end, p_user)
    on conflict (org_id, playbook_key) do nothing;
    select * into v_row from public.ops_playbook_settings s
     where s.org_id = p_org and s.playbook_key = p_playbook for update;
  end if;
  v_from := v_row.mode;

  if p_patch ? 'mode' then
    v_to := p_patch ->> 'mode';
    if v_to is null or v_to not in ('off', 'watch', 'confirm', 'act') then
      raise exception 'mode must be off, watch, confirm or act' using errcode = '22023';
    end if;
    if p_from_mode is distinct from v_from then
      raise exception 'mode moved: it is % now, not %', v_from, coalesce(p_from_mode, 'null') using errcode = 'OP002';
    end if;
    if v_to = v_from then
      raise exception 'mode is already %', v_from using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'pilotVehicleIds' then
    v_pilot := array(select jsonb_array_elements_text(p_patch -> 'pilotVehicleIds')::uuid);
  end if;
  if p_patch ? 'holdoutVehicleIds' then
    v_holdout := array(select jsonb_array_elements_text(p_patch -> 'holdoutVehicleIds')::uuid);
  end if;
  if exists (
    select 1 from unnest(coalesce(v_pilot, '{}') || coalesce(v_holdout, '{}')) as v(id)
     where not exists (select 1 from public.vehicles x where x.id = v.id and x.org_id = p_org)
  ) then
    raise exception 'a pilot or holdout vehicle is not this organization''s' using errcode = '23503';
  end if;
  if coalesce(v_pilot, v_row.pilot_vehicle_ids) && coalesce(v_holdout, v_row.holdout_vehicle_ids) then
    raise exception 'a vehicle cannot be in both the pilot and the holdout' using errcode = '23514';
  end if;
  if p_patch ? 'escalationMinutes' and jsonb_typeof(p_patch -> 'escalationMinutes') = 'array' then
    v_minutes := array(select jsonb_array_elements_text(p_patch -> 'escalationMinutes')::integer);
  end if;
  if p_patch ? 'limits' and jsonb_typeof(p_patch -> 'limits') not in ('object', 'null') then
    raise exception 'limits must be an object or null' using errcode = '22023';
  end if;

  update public.ops_playbook_settings s
     set mode = coalesce(v_to, s.mode),
         pilot_vehicle_ids = case when p_patch ? 'pilotVehicleIds' then v_pilot else s.pilot_vehicle_ids end,
         holdout_vehicle_ids = case when p_patch ? 'holdoutVehicleIds' then v_holdout else s.holdout_vehicle_ids end,
         -- Below confirm nothing acts, so fleet-wide means nothing there; lowering clears it, so the kill
         -- switch is never refused and a re-promotion starts from the pilot again (D-ORC34).
         pilot_all = case when coalesce(v_to, s.mode) not in ('confirm', 'act') then false
                          when p_patch ? 'pilotAll' then (p_patch ->> 'pilotAll')::boolean else s.pilot_all end,
         limits = case when p_patch ? 'limits' then nullif(p_patch -> 'limits', 'null'::jsonb) else s.limits end,
         escalation_minutes = case when p_patch ? 'escalationMinutes' then v_minutes else s.escalation_minutes end,
         updated_by = p_user,
         updated_at = now()
   where s.org_id = p_org and s.playbook_key = p_playbook
  returning * into v_row;

  if coalesce(p_patch ->> 'pilotAll', 'false') = 'true' and v_row.mode not in ('confirm', 'act') then
    raise exception 'fleet-wide is taken after the pilot proves the effect: the playbook must be in confirm or act' using errcode = '22023';
  end if;

  if p_playbook <> '*' and v_to in ('confirm', 'act') and v_from in ('off', 'watch')
     and coalesce(p_evidence ->> 'vehicleSubjects', 'true') <> 'false' then
    if cardinality(v_row.pilot_vehicle_ids) = 0 or cardinality(v_row.holdout_vehicle_ids) = 0 then
      raise exception 'leaving watch needs a pilot list and a holdout list, neither empty' using errcode = '22023';
    end if;
    if exists (
      select 1 from unnest(v_row.pilot_vehicle_ids || v_row.holdout_vehicle_ids) as v(id)
        join public.vehicles x on x.id = v.id and x.org_id = p_org
       where x.status <> 'active' or coalesce(x.winding_down, false)
    ) then
      raise exception 'every pilot and holdout vehicle must be active' using errcode = '22023';
    end if;
  end if;

  if p_playbook <> '*' and v_to = 'act' and coalesce(p_evidence ->> 'driverFacing', 'true') <> 'false' then
    if length(trim(coalesce(p_evidence -> 'attestation' ->> 'reference', ''))) < 3
       or coalesce(p_evidence -> 'attestation' ->> 'date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'act for a playbook that messages drivers needs counsel''s attestation: its reference and date' using errcode = '22023';
    end if;
    v_attested_on := (p_evidence -> 'attestation' ->> 'date')::date;
    if v_attested_on > current_date then
      raise exception 'counsel''s attestation cannot be dated in the future' using errcode = '22023';
    end if;
  end if;

  if v_to is not null then
    insert into public.ops_promotions (org_id, playbook_key, from_mode, to_mode, evidence, decided_by, note)
    values (p_org, p_playbook, v_from, v_to, coalesce(p_evidence, '{}'::jsonb), p_user, p_note)
    returning id into v_promo;
  end if;

  return query select v_row.mode, v_promo, v_row.updated_at;
end;
$$;

-- ─── 8. The evidence, defined once (D-ORC32) ──────────────────────────────────────────────────────────

-- Every count a promotion reads, for one org × playbook, over versions p_from..p_to, from p_since (the moment
-- the playbook entered its current mode; null = always). Days are calendar days in p_tz, first to last
-- inclusive (0 when there is nothing).
--   · reviewed / judged_real — act decisions (would_act, acted, awaiting_confirm) with at least one review; `real`
--     when EVERY reviewer's newest verdict is `real` (cannot_tell and not_real both count against).
--   · confirmed / approved_unchanged — 0701's final decisions on prepared actions. Every approval is an
--     approval unchanged: no path lets a person edit a prepared action; the day one ships it must record the
--     edit and this must read it (D-ORC32: an edited confirmation counts against).
--   · harmful_sends — sends (sent_at set) found harmful by the machine (`harm_flagged` by a policy) or by a
--     reviewer's newest review; counted by the SEND's time, so a late flag on a send from before the current
--     mode does not hold a fresh promotion hostage, while a flag on a send in it does.
--   · harm_unchecked — sends with no harm-check step, or one that could not see every fact it needed.
--   · expired — prepared actions nobody decided before their run ended: reported, never counted.
create or replace function public.ops_promotion_evidence(
  p_org uuid, p_playbook text, p_version_from integer, p_version_to integer, p_since timestamptz, p_tz text
) returns table (
  reviewed integer, judged_real integer, reviewed_days integer, confirmed integer, approved_unchanged integer,
  confirmed_days integer, harmful_sends integer, harm_unchecked integer, expired integer
)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_since timestamptz := coalesce(p_since, '-infinity'::timestamptz);
begin
  return query
  with latest as (
    select distinct on (v.run_id, v.step_key, v.attempt, v.reviewer)
           v.run_id, v.run_created_at, v.step_key, v.attempt, v.verdict, v.harmful
      from public.ops_reviews v
     where v.org_id = p_org and v.playbook_key = p_playbook
     order by v.run_id, v.step_key, v.attempt, v.reviewer, v.created_at desc, v.id desc
  ), decisions as (
    select s.run_id, s.run_created_at, s.step_key, s.attempt, s.created_at
      from public.ops_playbook_steps s
     where s.org_id = p_org and s.kind = 'act' and s.outcome in ('would_act', 'acted', 'awaiting_confirm')
       and s.detail ->> 'playbook' = p_playbook
       and s.playbook_version between p_version_from and p_version_to
       and s.created_at >= v_since
  ), judged as (
    select d.created_at, bool_and(l.verdict = 'real') as is_real
      from decisions d
      join latest l on l.run_id = d.run_id and l.run_created_at = d.run_created_at and l.step_key = d.step_key and l.attempt = d.attempt
     group by d.run_id, d.run_created_at, d.step_key, d.attempt, d.created_at
  ), decided as (
    select e.event, e.created_at
      from public.ops_action_events e
      join public.ops_actions a on a.id = e.action_id and a.org_id = e.org_id
      join public.ops_playbook_runs r on r.id = a.run_id and r.created_at = a.run_created_at
     where e.org_id = p_org and e.event in ('approved', 'rejected') and e.detail ->> 'decided' = 'true'
       and e.detail ->> 'playbook' = p_playbook
       and r.playbook_version between p_version_from and p_version_to
       and e.created_at >= v_since
  ), sends as (
    select a.id, a.run_id, a.run_created_at, a.step_key, a.attempt
      from public.ops_actions a
      join public.ops_playbook_runs r on r.id = a.run_id and r.created_at = a.run_created_at
     where a.org_id = p_org and r.playbook_key = p_playbook
       and r.playbook_version between p_version_from and p_version_to
       and a.sent_at is not null and a.sent_at >= v_since
  ), send_facts as (
    select
      exists (
        select 1 from public.ops_action_events e
         where e.org_id = p_org and e.action_id = x.id and e.event = 'harm_flagged' and e.detail ->> 'by' like 'policy:%'
      ) or exists (
        select 1 from latest l
         where l.harmful and l.run_id = x.run_id and l.run_created_at = x.run_created_at and l.step_key = x.step_key and l.attempt = x.attempt
      ) as is_harmful,
      not exists (
        select 1 from public.ops_playbook_steps h
         where h.org_id = p_org and h.run_id = x.run_id and h.run_created_at = x.run_created_at
           and h.step_key = left('harm_' || x.step_key, 63) and h.attempt = x.attempt
           and jsonb_array_length(coalesce(h.detail -> 'harm' -> 'unchecked', '[]'::jsonb)) = 0
      ) as is_unchecked
      from sends x
  ), lapsed as (
    select a.id
      from public.ops_actions a
      join public.ops_playbook_runs r on r.id = a.run_id and r.created_at = a.run_created_at
     where a.org_id = p_org and r.playbook_key = p_playbook
       and r.playbook_version between p_version_from and p_version_to
       and a.status = 'pending' and a.approved_by is null and r.ended_at is not null
       and a.created_at >= v_since
  )
  select
    (select count(*)::integer from judged),
    (select count(*) filter (where is_real)::integer from judged),
    (select coalesce(max((created_at at time zone p_tz)::date) - min((created_at at time zone p_tz)::date) + 1, 0)::integer from judged),
    (select count(*)::integer from decided),
    (select count(*) filter (where event = 'approved')::integer from decided),
    (select coalesce(max((created_at at time zone p_tz)::date) - min((created_at at time zone p_tz)::date) + 1, 0)::integer from decided),
    (select count(*) filter (where is_harmful)::integer from send_facts),
    (select count(*) filter (where is_unchecked)::integer from send_facts),
    (select count(*)::integer from lapsed);
end;
$$;

-- ─── Grants ─────────────────────────────────────────────────────────────────────────────────────────

revoke all on function public.ops_trip_breaker(uuid, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.ops_record_harm_check(uuid, uuid, timestamptz, uuid, text, integer, text, text[], text[]) from public, anon, authenticated;
revoke all on function public.ops_record_review(uuid, uuid, text, uuid, timestamptz, text, integer, text, text, text) from public, anon, authenticated;
revoke all on function public.ops_save_settings(uuid, text, uuid, jsonb, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.ops_promotion_evidence(uuid, text, integer, integer, timestamptz, text) from public, anon, authenticated;
grant execute on function public.ops_record_harm_check(uuid, uuid, timestamptz, uuid, text, integer, text, text[], text[]) to service_role;
grant execute on function public.ops_record_review(uuid, uuid, text, uuid, timestamptz, text, integer, text, text, text) to service_role;
grant execute on function public.ops_save_settings(uuid, text, uuid, jsonb, text, jsonb, text) to service_role;
grant execute on function public.ops_promotion_evidence(uuid, text, integer, integer, timestamptz, text) to service_role;
