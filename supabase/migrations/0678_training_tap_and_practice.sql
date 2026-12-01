-- Silvicom 360 — training: tap-the-screen questions and the practice step
-- (SAMSARA-DRIVER-APP-TRAINING-PLAN-2026-11-30.md §11, slice S1).
--
-- The Samsara Course teaches an app, so a driver is tested by doing: tapping the right place on a
-- captured screen (a TAP question), and finishing a task on a working replica after the film (a
-- PRACTICE). Both run on one pure engine in packages/shared (§11.1); this migration only stores them.
-- Nothing reads these columns or tables until slice S2 (lint:migration-ordering: a column and its first
-- reader ship in separate merges).
--
-- 1. training_questions gains kind ('choice' | 'tap') and steps. A choice question keeps exactly the
--    shape it had (2–5 choices and an answer); a tap question has no choices and no answer, and 1–5
--    steps. `answer` loses NOT NULL for that reason only — every existing row is a choice question and
--    still has one, which the new shape check keeps true.
-- 2. training_attempts.taps keeps, per tap question, where the driver tapped — so the office sees WHERE
--    a driver went wrong, not only that they did. It is frozen with the attempt by the existing guard
--    (TR032 — the guard refuses any change to a submitted attempt, this column included).
-- 3. training_practices: one practice per film version, after a chapter, holding its screen graph and
--    two or more task versions (a retry is a different task, D-TR15). Frozen once its version is
--    published (TR050), like questions (TR010); a version with a practice of fewer than 2 tasks is not
--    published (TR052).
-- 4. training_practice_runs: one driver's go at a practice. The API replays the tap log through the
--    engine and writes the outcome; the page never reports its own pass. A finished run is never
--    changed (TR055) and no run is deleted while its carrier exists (TR054) — it is a training record,
--    like an attempt.
-- 5. RLS on, no client policy, on both new tables (the API uses the service role and org-filters
--    every query itself).

-- ── 1. tap questions ──────────────────────────────────────────────────────────────────────────
alter table public.training_questions add column if not exists kind text not null default 'choice';
alter table public.training_questions add column if not exists steps jsonb;
alter table public.training_questions alter column answer drop not null;

alter table public.training_questions drop constraint if exists training_questions_kind_check;
alter table public.training_questions add constraint training_questions_kind_check check (kind in ('choice', 'tap'));

-- The per-kind shape replaces the two checks 0648 wrote for choice questions only.
alter table public.training_questions drop constraint if exists training_questions_choices_check;
alter table public.training_questions drop constraint if exists training_questions_answer_check;
alter table public.training_questions drop constraint if exists training_questions_shape_check;
alter table public.training_questions add constraint training_questions_shape_check check (
  (kind = 'choice'
     and jsonb_typeof(choices) = 'array' and jsonb_array_length(choices) between 2 and 5
     and answer is not null and answer in ('a', 'b', 'c', 'd', 'e')
     and steps is null)
  or
  (kind = 'tap'
     and jsonb_typeof(choices) = 'array' and jsonb_array_length(choices) = 0
     and answer is null
     and steps is not null and jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) between 1 and 5)
);

-- ── 2. where a driver tapped ──────────────────────────────────────────────────────────────────
alter table public.training_attempts add column if not exists taps jsonb;
alter table public.training_attempts drop constraint if exists training_attempts_taps_check;
alter table public.training_attempts add constraint training_attempts_taps_check
  check (taps is null or jsonb_typeof(taps) = 'object');

-- ── 3. practices ──────────────────────────────────────────────────────────────────────────────
create table if not exists public.training_practices (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.organizations(id) on delete cascade,
  version_id          uuid not null references public.training_versions(id) on delete cascade,
  -- The practice opens once this chapter's stop is passed; the film's last stop in the Samsara Course.
  after_chapter       integer not null,
  title               text not null,
  graph               jsonb not null,
  tasks               jsonb not null,
  -- The app version the screens were captured on (Samsara updates over the air, §9).
  source_app_version  text,
  -- Where its screens are, under the version's folder in the private training-media bucket.
  assets_prefix       text not null,
  created_by          uuid not null,
  created_at          timestamptz not null default now(),
  constraint training_practices_chapter_check check (after_chapter between 0 and 50),
  constraint training_practices_title_check check (length(btrim(title)) between 3 and 120),
  constraint training_practices_graph_check check (
    jsonb_typeof(graph) = 'object' and jsonb_typeof(graph -> 'screens') = 'object' and graph ? 'start'
  ),
  constraint training_practices_tasks_check check (jsonb_typeof(tasks) = 'array' and jsonb_array_length(tasks) between 1 and 10),
  constraint training_practices_app_version_check check (source_app_version is null or length(source_app_version) <= 60),
  constraint training_practices_assets_check check (length(assets_prefix) between 3 and 300 and assets_prefix !~ '\.\.')
);
-- One practice per film version: the lesson's practice step is ONE task to finish.
create unique index if not exists ux_training_practices_version on public.training_practices (version_id);
create index if not exists ix_training_practices_org on public.training_practices (org_id);
alter table public.training_practices enable row level security;

create or replace function public.training_practice_guard() returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_state text;
  v_version uuid := case when tg_op = 'DELETE' then old.version_id else new.version_id end;
begin
  -- The organisation going away takes everything, frozen or not (0627's exemption, as in 0648).
  if tg_op = 'DELETE' and not exists (select 1 from organizations o where o.id = old.org_id) then
    return old;
  end if;
  select state into v_state from training_versions where id = v_version;
  if v_state in ('published', 'withdrawn') then
    raise exception 'the practice of a published training video is never changed; upload a new version' using errcode = 'TR050';
  end if;
  if tg_op = 'UPDATE' and (old.version_id is distinct from new.version_id or old.org_id is distinct from new.org_id) then
    raise exception 'a practice stays with its video' using errcode = 'TR051';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
drop trigger if exists trg_training_practices_guard on public.training_practices;
create trigger trg_training_practices_guard before insert or update or delete on public.training_practices
  for each row execute function public.training_practice_guard();

-- Publishing a version with a practice needs two task versions, so a retry is a different task
-- (D-TR15). A separate trigger so 0648's version guard stays as written.
create or replace function public.training_version_practice_guard() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.state = 'published' and old.state <> 'published' then
    if exists (select 1 from training_practices p where p.version_id = new.id and jsonb_array_length(p.tasks) < 2) then
      raise exception 'this video''s practice needs at least 2 task versions before it is published' using errcode = 'TR052';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_training_versions_practice_guard on public.training_versions;
create trigger trg_training_versions_practice_guard before update on public.training_versions
  for each row execute function public.training_version_practice_guard();

-- ── 4. practice runs ──────────────────────────────────────────────────────────────────────────
create table if not exists public.training_practice_runs (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations(id) on delete cascade,
  assignment_id  uuid not null references public.training_assignments(id),
  practice_id    uuid not null references public.training_practices(id),
  task_no        integer not null,
  started_at     timestamptz not null default now(),
  taps           jsonb,
  outcome        text,
  critical       text,
  finished_at    timestamptz,
  constraint training_practice_runs_task_check check (task_no between 0 and 9),
  constraint training_practice_runs_taps_check check (taps is null or (jsonb_typeof(taps) = 'array' and jsonb_array_length(taps) <= 500)),
  constraint training_practice_runs_critical_check check (critical is null or length(critical) <= 200),
  constraint training_practice_runs_finished_shape check (
    (finished_at is null and outcome is null and critical is null)
    or (finished_at is not null and taps is not null and outcome in ('passed', 'failed')
        and ((outcome = 'failed') = (critical is not null)))
  )
);
-- One open run per driver and practice: the page resumes it rather than starting a second.
create unique index if not exists ux_training_practice_runs_open on public.training_practice_runs (assignment_id, practice_id) where finished_at is null;
create index if not exists ix_training_practice_runs_assignment on public.training_practice_runs (assignment_id, started_at);
create index if not exists ix_training_practice_runs_org on public.training_practice_runs (org_id, started_at desc);
alter table public.training_practice_runs enable row level security;

create or replace function public.training_practice_run_guard() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations o where o.id = old.org_id) then
      raise exception 'a practice run is a record and is never deleted' using errcode = 'TR054';
    end if;
    return old;
  end if;
  if new.id is distinct from old.id or new.org_id is distinct from old.org_id or new.assignment_id is distinct from old.assignment_id
     or new.practice_id is distinct from old.practice_id or new.task_no is distinct from old.task_no
     or new.started_at is distinct from old.started_at then
    raise exception 'a practice run keeps what it served' using errcode = 'TR053';
  end if;
  if old.finished_at is not null then
    raise exception 'a finished practice run is never changed' using errcode = 'TR055';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_training_practice_runs_guard on public.training_practice_runs;
create trigger trg_training_practice_runs_guard before update or delete on public.training_practice_runs
  for each row execute function public.training_practice_run_guard();

-- Trigger functions only; nothing here is a client's to call (0412's default, stated).
revoke all on function public.training_practice_guard() from public, anon, authenticated;
revoke all on function public.training_version_practice_guard() from public, anon, authenticated;
revoke all on function public.training_practice_run_guard() from public, anon, authenticated;
