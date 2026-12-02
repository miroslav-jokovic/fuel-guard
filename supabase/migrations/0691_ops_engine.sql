-- Silvicom 360 — 0691 ops engine (ORC-K2): playbook settings, runs, steps, the generic action outbox,
-- and promotions (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC4, D-ORC11, D-ORC14;
-- Q-ORC1 + Q-ORC9 ruled 2026-12-02)
--
-- The orchestrator's engine (layer 4, docs/ARCHITECTURE.md §1) is a 30-second runner tick over a run
-- table — no workflow engine (D-ORC4). These six tables are all it stores; contracts in
-- packages/shared/src/ops/ (ORC-K1) decide every legal move, and the RPCs here refuse the same moves.
--
-- · ops_playbook_settings — mode off | watch | confirm | act per org × playbook, pilot + holdout vehicle
--   lists, limits, escalation minutes. No row = watch (D-ORC11). playbook_key '*' is the org's cap over
--   every playbook (its kill switch) — effectiveMode lowers by it.
-- · ops_playbook_runs — one playbook working one subject once. PARTITIONED BY MONTH on created_at (Q-ORC1's
--   condition, D-PH8). Claimed by ops_claim_runs with FOR UPDATE SKIP LOCKED + a lease, so two runners
--   never hold one run; moved only by ops_settle_run, which checks the lease, the version and the
--   transition (OPS_RUN_TRANSITIONS).
-- · ops_playbook_steps — APPEND-ONLY, one row per thing a run did, written BEFORE its effect; unique per
--   (run, step_key, attempt), so a replay finds the row and repeats nothing. PARTITIONED BY MONTH on the
--   RUN's created_at, so the unique key carries the partition key without weakening it.
-- · ops_actions — PH-62's generic outbox (Q-ORC9 (a)): one row per attempt to perform a capability, its
--   idempotency key `run:<id>:<step>:<n>` unique per org and written before the outside call. NOT
--   partitioned: the key must be unique across all time, and a partitioned table can only enforce
--   uniqueness within a month. EFS and McLeod keep their own ledgers (D-ORC14).
-- · ops_action_events — APPEND-ONLY status history of each action. PARTITIONED BY MONTH.
-- · ops_promotions — APPEND-ONLY, every mode change with who made it and the evidence shown (D-ORC11).
--
-- ── Partitions: plain Postgres, not pg_partman ─────────────────────────────────────────────────────
-- pg_partman is available on the project but not installed (DATA-LIFECYCLE-PLAN §2.6), and these are the
-- repo's first partitioned tables. ops_ensure_partitions() creates a month's partitions with ordinary
-- DDL; this migration creates this month and two ahead, and the runner calls it (ORC-K3). A DEFAULT
-- partition catches a row whose month was never created, so a missed day is never a failed insert —
-- and platform health pages the moment it holds a row (Q-ORC1 amendment, §Partitions below).
-- Retention is a DETACH of an old month (D-PH8), which fires no row trigger: append-only stays true.
--
-- ── No foreign keys between the partitioned tables ─────────────────────────────────────────────────
-- A step → run FK would make detaching an old runs month fail while a steps month still references it,
-- and the two are dropped together by month. ops_record_step checks the run instead.
--
-- · RLS on, no client policies: the API reads and writes with the service role and filters on org_id.
-- · Every RPC is service_role only.
--
-- ⚠ DEPLOY WINDOW: new tables and functions only, read by nothing until ORC-K3 (a later merge).
-- Rollback: drop the functions and the six tables (nothing else references them; dropping a
-- partitioned parent drops its children).

-- ─── Settings ────────────────────────────────────────────────────────────────────────────────────

create table if not exists public.ops_playbook_settings (
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- '*' = the org's cap over every playbook; otherwise a playbook key (lower snake case, D-ORC20).
  playbook_key text not null check (playbook_key = '*' or playbook_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  mode text not null default 'watch' check (mode in ('off', 'watch', 'confirm', 'act')),
  pilot_vehicle_ids uuid[] not null default '{}',
  holdout_vehicle_ids uuid[] not null default '{}',
  -- { "perDriverPerDay": n, "perOrgPerDay": n } overriding the playbook's declared limits; null = declared.
  limits jsonb check (limits is null or jsonb_typeof(limits) = 'object'),
  -- Minutes per escalation rung, owner-set (Q-ORC8); null = the playbook's declared ladder.
  escalation_minutes integer[] check (escalation_minutes is null or array_position(escalation_minutes, null) is null),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (org_id, playbook_key),
  -- A vehicle is in the pilot or the holdout, never both (D-ORC11: the holdout is the comparison).
  check (not (pilot_vehicle_ids && holdout_vehicle_ids)),
  check (playbook_key <> '*' or (pilot_vehicle_ids = '{}' and holdout_vehicle_ids = '{}' and limits is null and escalation_minutes is null))
);
alter table public.ops_playbook_settings enable row level security;
comment on table public.ops_playbook_settings is
  'OPS D-ORC11 (0691): playbook mode, pilot, holdout, limits per org. No row = watch; key * = the org cap. Changed only through the audited admin route (ORC-K4).';

-- ─── Runs (partitioned) ──────────────────────────────────────────────────────────────────────────

create table if not exists public.ops_playbook_runs (
  id uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  playbook_key text not null check (playbook_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  playbook_version integer not null check (playbook_version >= 1),
  -- What the run is about: a vehicle, a driver, a card, a connector … and its id as text (Samsara ids
  -- are not uuids, D-WD4).
  subject_kind text not null check (subject_kind ~ '^[a-z][a-z_]{1,30}$'),
  subject_id text not null check (length(subject_id) between 1 and 100),
  vehicle_id uuid references public.vehicles(id) on delete set null,
  -- The signal row that started it (D-ORC7's source_kind/source_id, mirrored here).
  source_kind text check (source_kind ~ '^[a-z][a-z_]{1,40}$'),
  source_id text check (length(source_id) <= 100),
  state text not null default 'scheduled'
    check (state in ('scheduled', 'running', 'waiting', 'awaiting_confirm', 'resolved', 'held', 'failed', 'cancelled')),
  due_at timestamptz not null default now(),
  locked_by text,
  lease_expires_at timestamptz,
  attempts integer not null default 0 check (attempts >= 0),
  -- Optimistic concurrency: every settle names the version it read.
  version integer not null default 0 check (version >= 0),
  outcome text check (outcome in ('fixed', 'not_a_problem')),
  reason text check (length(reason) <= 500),
  ended_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (id, created_at),
  check ((state = 'running') = (locked_by is not null and lease_expires_at is not null)),
  check ((state in ('resolved', 'held', 'failed', 'cancelled')) = (ended_at is not null)),
  check ((state = 'resolved') = (outcome is not null))
) partition by range (created_at);
create index if not exists ops_playbook_runs_due_idx on public.ops_playbook_runs (due_at)
  where state in ('scheduled', 'waiting');
create index if not exists ops_playbook_runs_lease_idx on public.ops_playbook_runs (lease_expires_at)
  where state = 'running';
create index if not exists ops_playbook_runs_subject_idx on public.ops_playbook_runs (org_id, playbook_key, subject_kind, subject_id)
  where state not in ('resolved', 'held', 'failed', 'cancelled');
create index if not exists ops_playbook_runs_id_idx on public.ops_playbook_runs (id);
alter table public.ops_playbook_runs enable row level security;
comment on table public.ops_playbook_runs is
  'OPS D-ORC4 (0691): one playbook working one subject once; partitioned by month. Claimed by ops_claim_runs, moved only by ops_settle_run. Service-role only.';

-- ─── Steps (partitioned, append-only) ────────────────────────────────────────────────────────────

create table if not exists public.ops_playbook_steps (
  id uuid not null default gen_random_uuid(),
  run_id uuid not null,
  -- The run's created_at: the partition key, so (run, step, attempt) stays unique per partition AND overall.
  run_created_at timestamptz not null,
  org_id uuid not null references public.organizations(id) on delete cascade,
  step_key text not null check (step_key ~ '^[a-z][a-z0-9_]{0,62}$'),
  attempt integer not null check (attempt >= 1),
  kind text not null check (kind in ('detect', 'verify', 'act', 'wait', 'recheck', 'escalate', 'resolve', 'case')),
  outcome text not null check (outcome in ('done', 'would_act', 'held', 'awaiting_confirm', 'acted', 'skipped', 'error')),
  hold_reason text check (hold_reason ~ '^[a-z_]{2,40}$'),
  -- Mode as read immediately before this step (D-ORC11), and who acted (policy:<key>, AI-NATIVE §10).
  mode text check (mode in ('off', 'watch', 'confirm', 'act')),
  principal text check (principal ~ '^(policy:[a-z][a-z0-9_]{1,40}|user:[0-9a-f-]{36})$'),
  playbook_version integer not null check (playbook_version >= 1),
  -- sha256 hex of the facts the step decided on (AI-NATIVE §10).
  facts_hash text check (facts_hash ~ '^[0-9a-f]{64}$'),
  action_id uuid,
  -- D-ORC23: model, prompt version, input hash, tokens, cost, request id — when the step called a model.
  ai jsonb check (ai is null or jsonb_typeof(ai) = 'object'),
  detail jsonb check (detail is null or jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default now(),
  primary key (id, run_created_at),
  unique (run_id, run_created_at, step_key, attempt),
  check ((outcome = 'held') = (hold_reason is not null))
) partition by range (run_created_at);
create index if not exists ops_playbook_steps_org_idx on public.ops_playbook_steps (org_id, created_at desc);
alter table public.ops_playbook_steps enable row level security;
comment on table public.ops_playbook_steps is
  'OPS D-ORC4 (0691): append-only record of each step a run took, written before its effect; partitioned by month. Service-role only.';

-- ─── Actions (the generic outbox, PH-62) ─────────────────────────────────────────────────────────

create table if not exists public.ops_actions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  run_id uuid not null,
  run_created_at timestamptz not null,
  step_key text not null check (step_key ~ '^[a-z][a-z0-9_]{0,62}$'),
  attempt integer not null check (attempt >= 1),
  -- ACTION_REGISTRY key, `<module>.<verb>` (D-ORC13).
  capability_key text not null check (capability_key ~ '^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_]*$'),
  idempotency_key text not null check (idempotency_key ~ '^run:[0-9a-f-]{36}:[a-z][a-z0-9_]{0,62}:[1-9][0-9]*$'),
  status text not null default 'pending' check (status in ('pending', 'sent', 'succeeded', 'failed', 'unverified')),
  principal text not null check (principal ~ '^(policy:[a-z][a-z0-9_]{1,40}|user:[0-9a-f-]{36})$'),
  approved_by uuid references auth.users(id) on delete set null,
  -- Redacted input as sent, and what came back (provider id, or the reconcile match, D-ORC15).
  request jsonb not null check (jsonb_typeof(request) = 'object'),
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),
  error text check (length(error) <= 1000),
  sent_at timestamptz,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, idempotency_key),
  check (idempotency_key = 'run:' || run_id::text || ':' || step_key || ':' || attempt::text),
  check ((status in ('succeeded', 'failed')) = (settled_at is not null))
);
create index if not exists ops_actions_inflight_idx on public.ops_actions (org_id, status) where status in ('pending', 'sent', 'unverified');
create index if not exists ops_actions_run_idx on public.ops_actions (run_id);
alter table public.ops_actions enable row level security;
comment on table public.ops_actions is
  'OPS D-ORC14 (0691): PH-62 generic outbox — one row per capability call, idempotency key written before the outside call. Moved only by ops_action_transition. Service-role only.';

-- ─── Action events (partitioned, append-only) ────────────────────────────────────────────────────

create table if not exists public.ops_action_events (
  id uuid not null default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  action_id uuid not null,
  event text not null check (event in ('opened', 'mark_sent', 'succeed', 'fail', 'mark_unverified', 'reconciled')),
  status text not null check (status in ('pending', 'sent', 'succeeded', 'failed', 'unverified')),
  detail jsonb check (detail is null or jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default now(),
  primary key (id, created_at)
) partition by range (created_at);
create index if not exists ops_action_events_action_idx on public.ops_action_events (action_id, created_at);
alter table public.ops_action_events enable row level security;
comment on table public.ops_action_events is
  'OPS D-ORC14 (0691): append-only status history of each ops_actions row; partitioned by month. Service-role only.';

-- ─── Promotions (append-only) ────────────────────────────────────────────────────────────────────

create table if not exists public.ops_promotions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  playbook_key text not null check (playbook_key = '*' or playbook_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  from_mode text not null check (from_mode in ('off', 'watch', 'confirm', 'act')),
  to_mode text not null check (to_mode in ('off', 'watch', 'confirm', 'act')),
  -- OpsPromotionEvidence as shown on screen when the owner decided (D-ORC11); {} for a demotion.
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object'),
  decided_by uuid not null references auth.users(id) on delete restrict,
  note text check (length(note) <= 1000),
  created_at timestamptz not null default now(),
  check (from_mode <> to_mode)
);
create index if not exists ops_promotions_org_idx on public.ops_promotions (org_id, playbook_key, created_at desc);
alter table public.ops_promotions enable row level security;
comment on table public.ops_promotions is
  'OPS D-ORC11 (0691): append-only record of every mode change — who, from, to, and the evidence shown. Service-role only.';

-- ─── Append-only ─────────────────────────────────────────────────────────────────────────────────

create or replace function public.ops_append_only() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only: a correction is a new row', tg_table_name using errcode = 'OP001';
end;
$$;
drop trigger if exists ops_playbook_steps_append_only on public.ops_playbook_steps;
create trigger ops_playbook_steps_append_only before update or delete on public.ops_playbook_steps
  for each row execute function public.ops_append_only();
drop trigger if exists ops_action_events_append_only on public.ops_action_events;
create trigger ops_action_events_append_only before update or delete on public.ops_action_events
  for each row execute function public.ops_append_only();
drop trigger if exists ops_promotions_append_only on public.ops_promotions;
create trigger ops_promotions_append_only before update or delete on public.ops_promotions
  for each row execute function public.ops_append_only();

-- ─── Partitions ──────────────────────────────────────────────────────────────────────────────────
--
-- Q-ORC1 amendment (Miki, 2026-12-02; orchestrator-log/2026-12-02-ORC-K2.md):
--   · children are named by ONE rule — `<parent>_yYYYYmMM` and `<parent>_default` — the rule
--     scripts/lib/partitions.mjs folds into the parent in the snapshot, the table gates and schema drift;
--   · this function is called by the runner (ORC-K3) and ALWAYS creates at least one month ahead, so a
--     missed tick never sends rows to the catch-all;
--   · the catch-all holding rows pages through platform health (partition_health(), below).
-- Months are UTC months: the partition bounds are UTC midnights, whatever the session's time zone.
-- DDL is written `%I.%I` with the schema as an argument, never `public.%I`: the migration gates read
-- `create table <name>` literally, and `public.%I` would read as a table called `public`.

-- Creates, for each partitioned ops table, its DEFAULT and the months from p_from's month through
-- p_months_ahead months after it. Idempotent. Returns the partitions it created.
create or replace function public.ops_ensure_partitions(p_from date default (now() at time zone 'utc')::date, p_months_ahead integer default 2)
returns setof text
language plpgsql security definer set search_path = '' as $$
declare
  v_table text;
  v_month date;
  v_name text;
begin
  -- At least one month ahead, always (the amendment): 0 would leave the next month to a tick that may not come.
  if p_months_ahead < 1 or p_months_ahead > 24 then
    raise exception 'p_months_ahead must be 1..24' using errcode = '22023';
  end if;
  foreach v_table in array array['ops_playbook_runs', 'ops_playbook_steps', 'ops_action_events'] loop
    v_name := v_table || '_default';
    if to_regclass(format('%I.%I', 'public', v_name)) is null then
      execute format('create table %I.%I partition of %I.%I default', 'public', v_name, 'public', v_table);
      execute format('alter table %I.%I enable row level security', 'public', v_name);
      return next v_name;
    end if;
    for i in 0..p_months_ahead loop
      v_month := (date_trunc('month', p_from) + make_interval(months => i))::date;
      v_name := v_table || '_y' || to_char(v_month, 'YYYY') || 'm' || to_char(v_month, 'MM');
      if to_regclass(format('%I.%I', 'public', v_name)) is null then
        -- Refused by Postgres (23514) when the DEFAULT already holds rows of this month: moving them is a
        -- decision for a person, and platform health has already paged about them.
        execute format(
          'create table %I.%I partition of %I.%I for values from (%L) to (%L)',
          'public', v_name, 'public', v_table,
          v_month::timestamp at time zone 'utc', (v_month + interval '1 month')::timestamp at time zone 'utc'
        );
        execute format('alter table %I.%I enable row level security', 'public', v_name);
        return next v_name;
      end if;
    end loop;
  end loop;
end;
$$;

select public.ops_ensure_partitions();

-- Platform health's read (scripts/platform-health.mjs): for EVERY partitioned table in public — not only
-- ops, so PH-23's tables inherit the alarm — how many rows its catch-all holds (counted to 1000) and
-- whether next month's partition exists. Read-only; called through the management API's read-only query.
create or replace function public.partition_health()
returns table (parent text, default_rows bigint, next_month_ready boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_parent text;
  v_next date := (date_trunc('month', now() at time zone 'utc') + interval '1 month')::date;
  v_rows bigint;
begin
  for v_parent in
    select c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'p'
     order by c.relname
  loop
    v_rows := 0;
    if to_regclass(format('%I.%I', 'public', v_parent || '_default')) is not null then
      execute format('select count(*) from (select 1 from %I.%I limit 1000) x', 'public', v_parent || '_default') into v_rows;
    end if;
    parent := v_parent;
    default_rows := v_rows;
    next_month_ready := to_regclass(format('%I.%I', 'public',
      v_parent || '_y' || to_char(v_next, 'YYYY') || 'm' || to_char(v_next, 'MM'))) is not null;
    return next;
  end loop;
end;
$$;

-- ─── The run state machine, in SQL (= OPS_RUN_TRANSITIONS; the matrix compares the two) ──────────

create or replace function public.ops_run_next_state(p_state text, p_event text) returns text
language sql immutable set search_path = '' as $$
  select case p_state || ':' || p_event
    when 'scheduled:claim' then 'running'
    when 'scheduled:cancel' then 'cancelled'
    when 'waiting:claim' then 'running'
    when 'waiting:cancel' then 'cancelled'
    when 'running:wait' then 'waiting'
    when 'running:request_confirm' then 'awaiting_confirm'
    when 'running:resolve' then 'resolved'
    when 'running:hold' then 'held'
    when 'running:fail' then 'failed'
    when 'running:lease_expired' then 'scheduled'
    when 'running:cancel' then 'cancelled'
    when 'awaiting_confirm:confirmed' then 'scheduled'
    when 'awaiting_confirm:rejected' then 'cancelled'
    when 'awaiting_confirm:cancel' then 'cancelled'
  end;
$$;

-- ─── Runs: start, claim, settle ──────────────────────────────────────────────────────────────────

-- Opens a run unless one is already open for the same org × playbook × subject (D-ORC8's one-open rule,
-- at the run level). A transaction-scoped advisory lock on the subject serialises two detectors racing
-- on the same truck, since a partitioned table cannot hold a partial unique index across months.
create or replace function public.ops_start_run(
  p_org uuid, p_playbook text, p_version integer, p_subject_kind text, p_subject_id text,
  p_vehicle uuid default null, p_source_kind text default null, p_source_id text default null,
  p_due_at timestamptz default now()
) returns table (run_id uuid, run_created_at timestamptz, created boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || '|' || p_playbook || '|' || p_subject_kind || '|' || p_subject_id, 0));
  select r.id, r.created_at into v_id, v_at from public.ops_playbook_runs r
   where r.org_id = p_org and r.playbook_key = p_playbook
     and r.subject_kind = p_subject_kind and r.subject_id = p_subject_id
     and r.state not in ('resolved', 'held', 'failed', 'cancelled')
   limit 1;
  if v_id is not null then
    return query select v_id, v_at, false;
    return;
  end if;
  insert into public.ops_playbook_runs (org_id, playbook_key, playbook_version, subject_kind, subject_id, vehicle_id, source_kind, source_id, due_at)
  values (p_org, p_playbook, p_version, p_subject_kind, p_subject_id, p_vehicle, p_source_kind, p_source_id, p_due_at)
  returning id, created_at into v_id, v_at;
  return query select v_id, v_at, true;
end;
$$;

-- Claims up to p_limit due runs for one runner: scheduled/waiting runs whose time has come, and running
-- runs whose lease lapsed (a runner that died mid-run — the `lease_expired` + `claim` pair in one move).
-- FOR UPDATE SKIP LOCKED: a second runner in the same instant skips these rows instead of waiting or
-- taking them, so one run is never held by two.
create or replace function public.ops_claim_runs(p_worker text, p_limit integer default 20, p_lease_seconds integer default 120)
returns setof public.ops_playbook_runs
language plpgsql security definer set search_path = '' as $$
begin
  if p_worker is null or length(trim(p_worker)) = 0 then
    raise exception 'a worker name is required' using errcode = '22023';
  end if;
  return query
  with due as (
    select r.id, r.created_at from public.ops_playbook_runs r
     where (r.state in ('scheduled', 'waiting') and r.due_at <= now())
        or (r.state = 'running' and r.lease_expires_at < now())
     order by r.due_at
     for update skip locked
     limit greatest(1, least(p_limit, 200))
  )
  update public.ops_playbook_runs r
     set state = 'running', locked_by = p_worker,
         lease_expires_at = now() + make_interval(secs => greatest(10, least(p_lease_seconds, 900))),
         attempts = r.attempts + 1, version = r.version + 1, updated_at = now()
    from due
   where r.id = due.id and r.created_at = due.created_at
  returning r.*;
end;
$$;

-- Moves a run the runner holds. Refuses (errcode OP002) when the caller does not hold the lease, the
-- version moved under it, or the transition is not in the state machine. `cancel`, `confirmed` and
-- `rejected` come from people and the kill switch, not the lease holder: they pass p_worker null and are
-- refused on a running run unless it is the holder.
create or replace function public.ops_settle_run(
  p_run uuid, p_run_created_at timestamptz, p_worker text, p_version integer, p_event text,
  p_due_at timestamptz default null, p_outcome text default null, p_reason text default null
) returns public.ops_playbook_runs
language plpgsql security definer set search_path = '' as $$
declare
  v_run public.ops_playbook_runs;
  v_next text;
begin
  select * into v_run from public.ops_playbook_runs
   where id = p_run and created_at = p_run_created_at for update;
  if v_run.id is null then
    raise exception 'run % not found', p_run using errcode = 'P0002';
  end if;
  if v_run.version <> p_version then
    raise exception 'run % moved (version % ≠ %)', p_run, v_run.version, p_version using errcode = 'OP002';
  end if;
  if v_run.state = 'running' and (p_worker is distinct from v_run.locked_by) then
    raise exception 'run % is held by another runner', p_run using errcode = 'OP002';
  end if;
  v_next := public.ops_run_next_state(v_run.state, p_event);
  if v_next is null then
    raise exception 'cannot % a % run', p_event, v_run.state using errcode = 'OP002';
  end if;
  if p_event = 'wait' and p_due_at is null then
    raise exception 'wait needs a due time' using errcode = '22023';
  end if;
  if p_event in ('hold', 'cancel', 'fail') and coalesce(trim(p_reason), '') = '' then
    raise exception '% needs a reason', p_event using errcode = '22023';
  end if;
  update public.ops_playbook_runs
     set state = v_next,
         due_at = case when p_event = 'wait' then p_due_at when v_next = 'scheduled' then now() else due_at end,
         locked_by = case when v_next = 'running' then locked_by end,
         lease_expires_at = case when v_next = 'running' then lease_expires_at end,
         outcome = case when v_next = 'resolved' then p_outcome end,
         reason = coalesce(p_reason, reason),
         ended_at = case when v_next in ('resolved', 'held', 'failed', 'cancelled') then now() end,
         version = version + 1, updated_at = now()
   where id = p_run and created_at = p_run_created_at
  returning * into v_run;
  return v_run;
end;
$$;

-- ─── Steps ───────────────────────────────────────────────────────────────────────────────────────

-- Records a step BEFORE its effect. A replay (same run, step_key, attempt) returns the existing row with
-- replayed = true and inserts nothing, so the caller skips the effect (D-ORC4).
create or replace function public.ops_record_step(
  p_org uuid, p_run uuid, p_run_created_at timestamptz, p_step_key text, p_attempt integer,
  p_kind text, p_outcome text, p_playbook_version integer,
  p_hold_reason text default null, p_mode text default null, p_principal text default null,
  p_facts_hash text default null, p_action uuid default null, p_ai jsonb default null, p_detail jsonb default null
) returns table (step_id uuid, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from public.ops_playbook_runs where id = p_run and created_at = p_run_created_at and org_id = p_org) then
    raise exception 'run % not found in this org', p_run using errcode = 'P0002';
  end if;
  insert into public.ops_playbook_steps (run_id, run_created_at, org_id, step_key, attempt, kind, outcome, hold_reason,
    mode, principal, playbook_version, facts_hash, action_id, ai, detail)
  values (p_run, p_run_created_at, p_org, p_step_key, p_attempt, p_kind, p_outcome, p_hold_reason,
    p_mode, p_principal, p_playbook_version, p_facts_hash, p_action, p_ai, p_detail)
  on conflict (run_id, run_created_at, step_key, attempt) do nothing
  returning id into v_id;
  if v_id is not null then
    return query select v_id, false;
    return;
  end if;
  return query select s.id, true from public.ops_playbook_steps s
   where s.run_id = p_run and s.run_created_at = p_run_created_at and s.step_key = p_step_key and s.attempt = p_attempt;
end;
$$;

-- ─── Actions ─────────────────────────────────────────────────────────────────────────────────────

-- Opens the outbox row BEFORE the outside call (D-ORC14). A replayed key returns the existing row with
-- replayed = true — its status says whether it already went — and never opens a second.
create or replace function public.ops_open_action(
  p_org uuid, p_run uuid, p_run_created_at timestamptz, p_step_key text, p_attempt integer,
  p_capability text, p_principal text, p_request jsonb
) returns table (action_id uuid, status text, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_key text := 'run:' || p_run::text || ':' || p_step_key || ':' || p_attempt::text;
  v_id uuid;
begin
  insert into public.ops_actions (org_id, run_id, run_created_at, step_key, attempt, capability_key, idempotency_key, principal, request)
  values (p_org, p_run, p_run_created_at, p_step_key, p_attempt, p_capability, v_key, p_principal, p_request)
  on conflict (org_id, idempotency_key) do nothing
  returning id into v_id;
  if v_id is not null then
    insert into public.ops_action_events (org_id, action_id, event, status) values (p_org, v_id, 'opened', 'pending');
    return query select v_id, 'pending'::text, false;
    return;
  end if;
  return query select a.id, a.status, true from public.ops_actions a where a.org_id = p_org and a.idempotency_key = v_key;
end;
$$;

-- The action lifecycle, in SQL (= OPS_ACTION_TRANSITIONS; the matrix compares every pair). `unverified`
-- never goes back to `sent`: a send with no confirmation is never re-sent automatically (D-ORC15).
create or replace function public.ops_action_next_status(p_status text, p_event text) returns text
language sql immutable set search_path = '' as $$
  select case p_status || ':' || p_event
    when 'pending:mark_sent' then 'sent'
    when 'pending:fail' then 'failed'
    when 'sent:succeed' then 'succeeded'
    when 'sent:fail' then 'failed'
    when 'sent:mark_unverified' then 'unverified'
    when 'unverified:reconciled' then 'succeeded'
    when 'unverified:fail' then 'failed'
  end;
$$;

-- Moves an action through its lifecycle (= OPS_ACTION_TRANSITIONS) and appends the event.
create or replace function public.ops_action_transition(
  p_org uuid, p_action uuid, p_event text, p_result jsonb default null, p_error text default null, p_approved_by uuid default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_next text;
begin
  select status into v_status from public.ops_actions where id = p_action and org_id = p_org for update;
  if v_status is null then
    raise exception 'action % not found in this org', p_action using errcode = 'P0002';
  end if;
  v_next := public.ops_action_next_status(v_status, p_event);
  if v_next is null then
    raise exception 'cannot % a % action', p_event, v_status using errcode = 'OP002';
  end if;
  update public.ops_actions
     set status = v_next,
         sent_at = case when v_next = 'sent' then now() else sent_at end,
         approved_by = coalesce(p_approved_by, approved_by),
         result = coalesce(p_result, result),
         error = coalesce(p_error, error),
         settled_at = case when v_next in ('succeeded', 'failed') then now() end,
         updated_at = now()
   where id = p_action and org_id = p_org;
  insert into public.ops_action_events (org_id, action_id, event, status, detail)
  values (p_org, p_action, p_event, v_next, case when p_error is not null then jsonb_build_object('error', p_error) end);
  return v_next;
end;
$$;

-- ─── Grants ──────────────────────────────────────────────────────────────────────────────────────

revoke all on function public.ops_append_only() from public, anon, authenticated;
revoke all on function public.ops_ensure_partitions(date, integer) from public, anon, authenticated;
revoke all on function public.partition_health() from public, anon, authenticated;
revoke all on function public.ops_run_next_state(text, text) from public, anon, authenticated;
revoke all on function public.ops_action_next_status(text, text) from public, anon, authenticated;
revoke all on function public.ops_start_run(uuid, text, integer, text, text, uuid, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.ops_claim_runs(text, integer, integer) from public, anon, authenticated;
revoke all on function public.ops_settle_run(uuid, timestamptz, text, integer, text, timestamptz, text, text) from public, anon, authenticated;
revoke all on function public.ops_record_step(uuid, uuid, timestamptz, text, integer, text, text, integer, text, text, text, text, uuid, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.ops_open_action(uuid, uuid, timestamptz, text, integer, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.ops_action_transition(uuid, uuid, text, jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.ops_ensure_partitions(date, integer) to service_role;
grant execute on function public.partition_health() to service_role;
grant execute on function public.ops_start_run(uuid, text, integer, text, text, uuid, text, text, timestamptz) to service_role;
grant execute on function public.ops_claim_runs(text, integer, integer) to service_role;
grant execute on function public.ops_settle_run(uuid, timestamptz, text, integer, text, timestamptz, text, text) to service_role;
grant execute on function public.ops_record_step(uuid, uuid, timestamptz, text, integer, text, text, integer, text, text, text, text, uuid, jsonb, jsonb) to service_role;
grant execute on function public.ops_open_action(uuid, uuid, timestamptz, text, integer, text, text, jsonb) to service_role;
grant execute on function public.ops_action_transition(uuid, uuid, text, jsonb, text, uuid) to service_role;
