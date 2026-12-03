-- 0707 — the review sample is the evidence, and pilot/holdout edits above Watch keep D-ORC34's checks
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC31, D-ORC32, D-ORC34; the coordinator's engine
-- audit of 2026-12-03, defects 2 and 5; orchestrator-log/2026-12-03-engine-audit-fixes-2-5.md).
--
-- Defect 2. D-ORC31: "the queue is a bounded random sample ... drawn by a seeded pure function in shared, so nobody
-- chooses which decisions get graded." 0703 built the sampler (packages/shared/src/ops/reviews.ts
-- `opsReviewSample`) and the screen's read of it, but `ops_record_review` took a verdict on ANY act step and
-- `ops_promotion_evidence` counted every reviewed decision — so a reviewer could grade the decisions they liked and
-- carry a promotion on them. The sample was a suggestion, not the evidence.
--
--   1. `ops_review_samples` — APPEND-ONLY. One row per decision a day's seeded sample drew: which day, which seed,
--      and why (`sampled`, `disputed`, `harm_flagged`). Written only by `ops_record_review_sample`, which only the
--      API calls (service role), with what `opsReviewSample` drew — the shared function stays the ONE sampler, and
--      no client can claim a decision was drawn. Evidence, so RETENTION_FORBIDDEN beside `ops_reviews`. Not
--      partitioned: D-ORC31 caps it at 30 a day per org × playbook × version, plus the flagged sends.
--
--      Why record the draw and not recompute it here: the sampler is FNV-1a ranks over the day's candidates in
--      the carrier's zone. Recomputing it in plpgsql would be a second copy of a shared rule, held equal only by a
--      parity test — CLAUDE.md "deriving beats restating". The API draws it once with the shared function and the
--      database keeps what was drawn.
--   2. `ops_record_review` (replaced, same signature): a verdict on a decision OUTSIDE its day's recorded sample is
--      refused (22023) — unless it names a harm. A harm flag can only ever lower a playbook (the breaker), so it
--      cannot be used to pick evidence, and refusing it would silence a person who saw a harmful send.
--   3. `ops_promotion_evidence` (replaced, same signature): `reviewed`, `judged_real` and their span count only
--      decisions in a recorded sample. Harmful sends are still counted from EVERY flag, sampled or not.
--
-- Defect 5. D-ORC34: "a vehicle-subject playbook cannot leave watch unless both lists are non-empty, they don't
-- overlap, and every vehicle on them is active." 0703 checked that only at the moment of leaving Watch, so an owner
-- could promote with a proper pilot and holdout and then, already in Confirm or Act, empty the holdout or put a
-- winding-down truck on the pilot — the state the rule exists to prevent, reached one edit later.
--
--   4. `ops_save_settings` (replaced, same signature): the SAME check (one predicate, not a second copy) runs
--      whenever the playbook is in confirm or act after the change AND the change either left Watch or touched a
--      list. Lowering a mode is never refused — a playbook in watch or off after the change is never checked, so the
--      kill switch stays a kill switch.
--
-- ⚠ DEPLOY WINDOW: one new table (exempt, lint:migration-ordering), one new function, three replaced functions
-- with the same signatures. Old code meeting the new schema: it never records a sample, so every non-harm review is
-- refused until the next merge ships the recording — the review screen does not exist yet (lane R, ORC-R2b), so
-- nobody is refused anything; and the evidence reads `reviewed: 0` where it read the hand-picked count, which can
-- only refuse a promotion, never allow one. New code meeting the old schema: the code that calls
-- `ops_record_review_sample` ships in the merge AFTER this one, once migrate-staging has applied it.
-- Rollback: restore 0703's three functions and drop `ops_record_review_sample`; the table and its rows stay (they
-- are evidence).

-- ─── 1. The sample, as drawn ─────────────────────────────────────────────────────────────────────────

create table if not exists public.ops_review_samples (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  playbook_key text not null check (playbook_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  -- The carrier's calendar day whose decisions were sampled, and the seed `opsReviewSeed` made of it.
  day date not null,
  seed text not null check (length(seed) between 1 and 200),
  -- The decision drawn: one step, named as D-ORC4 keys it. No FK: steps are partitioned (0691's header).
  run_id uuid not null,
  run_created_at timestamptz not null,
  step_key text not null check (step_key ~ '^[a-z][a-z0-9_]{0,62}$'),
  attempt integer not null check (attempt >= 1),
  playbook_version integer not null check (playbook_version >= 1),
  why text not null check (why in ('sampled', 'disputed', 'harm_flagged')),
  created_at timestamptz not null default now(),
  -- A decision belongs to one carrier day, so it is drawn at most once.
  unique (org_id, run_id, step_key, attempt)
);
create index if not exists ops_review_samples_day_idx on public.ops_review_samples (org_id, playbook_key, day);
alter table public.ops_review_samples enable row level security;
comment on table public.ops_review_samples is
  'OPS D-ORC31 (0707): append-only record of which decisions each day''s seeded review sample drew (packages/shared opsReviewSample). Only these count as promotion evidence. RETENTION_FORBIDDEN. Written only by ops_record_review_sample.';

drop trigger if exists ops_review_samples_append_only on public.ops_review_samples;
create trigger ops_review_samples_append_only before update or delete on public.ops_review_samples
  for each row execute function public.ops_append_only();

-- Records one day's draw. Each item must be a decision of this org and this playbook that a reviewer may grade (an
-- act step, or a held verify — 0703's rule); anything else refuses the whole draw (22023), because a sample with a
-- stranger in it is not the sample the shared function drew. A decision already recorded is left as it is: the
-- draw for a day that is over is the same draw every time (the sampler is pure), so a second call adds nothing.
-- p_items: [{runId, runCreatedAt, stepKey, attempt, version, why}].
create or replace function public.ops_record_review_sample(
  p_org uuid, p_playbook text, p_day date, p_seed text, p_items jsonb
) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_item jsonb;
  v_step public.ops_playbook_steps;
  v_added integer := 0;
  v_n integer;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'the sample is an array of decisions' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_step from public.ops_playbook_steps s
     where s.org_id = p_org and s.run_id = (v_item ->> 'runId')::uuid and s.run_created_at = (v_item ->> 'runCreatedAt')::timestamptz
       and s.step_key = v_item ->> 'stepKey' and s.attempt = (v_item ->> 'attempt')::integer;
    if v_step.id is null then
      raise exception 'decision %/% is not this organization''s', v_item ->> 'runId', v_item ->> 'stepKey' using errcode = '22023';
    end if;
    if v_step.detail ->> 'playbook' is distinct from p_playbook
       or not (v_step.kind = 'act' or (v_step.kind = 'verify' and v_step.outcome = 'held' and v_step.step_key = 'verify')) then
      raise exception 'decision %/% is not a % decision a reviewer may grade', v_item ->> 'runId', v_item ->> 'stepKey', p_playbook using errcode = '22023';
    end if;
    insert into public.ops_review_samples (org_id, playbook_key, day, seed, run_id, run_created_at, step_key, attempt, playbook_version, why)
    values (p_org, p_playbook, p_day, p_seed, v_step.run_id, v_step.run_created_at, v_step.step_key, v_step.attempt,
            v_step.playbook_version, coalesce(v_item ->> 'why', 'sampled'))
    on conflict (org_id, run_id, step_key, attempt) do nothing;
    get diagnostics v_n = row_count;
    v_added := v_added + v_n;
  end loop;
  return v_added;
end;
$$;

-- ─── 2. A review is of a sampled decision ────────────────────────────────────────────────────────────

-- 0703's function, plus the sample check (above). Everything else as 0703 wrote it.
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
  -- D-ORC31: only a decision its day's seeded sample drew is graded — nobody chooses which. A harm may be flagged on
  -- any send: it can only lower the playbook, so it cannot pick evidence, and refusing it would silence the person.
  if p_harm_kind is null and not exists (
    select 1 from public.ops_review_samples m
     where m.org_id = p_org and m.run_id = p_run and m.run_created_at = p_run_created_at
       and m.step_key = p_step_key and m.attempt = p_attempt
  ) then
    raise exception 'that decision is not in its day''s review sample: the sample, not the reviewer, chooses what is graded' using errcode = '22023';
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

-- ─── 3. Settings: D-ORC34's lists hold above Watch, not only on the way out of it ──────────────────────

-- 0703's function; only the condition of the list check (and its message) changed.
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

  -- D-ORC34's lists, checked whenever the playbook is ABOVE Watch after this change and the change either left Watch
  -- or touched a list (audit 2026-12-03, defect 5): emptying the holdout or adding a winding-down truck once in
  -- Confirm is the state leaving Watch was refused for. One predicate for both moments. A playbook in watch or off
  -- after the change is never checked, so lowering is never refused.
  if p_playbook <> '*' and v_row.mode in ('confirm', 'act')
     and ((v_to is not null and v_from in ('off', 'watch')) or p_patch ? 'pilotVehicleIds' or p_patch ? 'holdoutVehicleIds')
     and coalesce(p_evidence ->> 'vehicleSubjects', 'true') <> 'false' then
    if cardinality(v_row.pilot_vehicle_ids) = 0 or cardinality(v_row.holdout_vehicle_ids) = 0 then
      raise exception 'above watch a check needs a pilot list and a holdout list, neither empty' using errcode = '22023';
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

-- ─── 4. The evidence counts the sample ───────────────────────────────────────────────────────────────

-- 0703's function; only `decisions` changed — it now requires the decision to be in a recorded sample.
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
       -- D-ORC31 (0707): only what a day's seeded sample drew is evidence; a hand-picked review is not.
       and exists (
         select 1 from public.ops_review_samples m
          where m.org_id = p_org and m.run_id = s.run_id and m.run_created_at = s.run_created_at
            and m.step_key = s.step_key and m.attempt = s.attempt
       )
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

revoke all on function public.ops_record_review_sample(uuid, text, date, text, jsonb) from public, anon, authenticated;
grant execute on function public.ops_record_review_sample(uuid, text, date, text, jsonb) to service_role;
revoke all on function public.ops_record_review(uuid, uuid, text, uuid, timestamptz, text, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.ops_record_review(uuid, uuid, text, uuid, timestamptz, text, integer, text, text, text) to service_role;
revoke all on function public.ops_save_settings(uuid, text, uuid, jsonb, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.ops_save_settings(uuid, text, uuid, jsonb, text, jsonb, text) to service_role;
revoke all on function public.ops_promotion_evidence(uuid, text, integer, integer, timestamptz, text) from public, anon, authenticated;
grant execute on function public.ops_promotion_evidence(uuid, text, integer, integer, timestamptz, text) to service_role;
