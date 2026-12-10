-- 0759 — month partitions for ANY partitioned table, made by the database itself every day
-- (DISPATCH-WORKERS-PLAN DSW-F0, D-DSW75; E28).
--
-- ── WHY ─────────────────────────────────────────────────────────────────────────────────────────────
-- Until now each partitioned table carried its own copy of the same body: 0691's `ops_ensure_partitions`
-- (three ops tables, called by the orchestrator's runner) and 0694's `communication_events_ensure_partitions`
-- (called by the Samsara messages tier). A third copy for each table the dispatch workers add (their unit
-- runs are partitioned by month from the first day, D-DSW75), each with a caller of its own, is the
-- restated fact CLAUDE.md forbids — and it would make a table's months depend on a worker lane being up
-- in that environment, which staging does not have (DSW plan E21). So the body is written once, for any
-- table, and the database calls it.
--
-- ── THE RULES IT KEEPS (the owner's Q-ORC1 amendment, 2026-12-02, binding on any partitioned table) ──
--   1. Children are `<parent>_yYYYYmMM` and `<parent>_default` — the one rule in scripts/lib/partitions.mjs.
--      pg_partman (0360, installed) is NOT used: it names a month `<parent>_pYYYYMMDD`, which that rule refuses.
--   2. Always at least one month ahead (it makes two), months are UTC months.
--   3. A row in a catch-all pages through `partition_health()` (0691) → scripts/platform-health.mjs.
-- A parent qualifies when it is range-partitioned on ONE `timestamptz` column — every partitioned table
-- this repo has. Anything else is refused by name (22023), never guessed at.
--
-- ── WHO CALLS IT, AND WHAT TELLS US IT STOPPED ─────────────────────────────────────────────────────
-- pg_cron (installed by 0360, which is where the database's own maintenance already runs), daily at 04:17
-- UTC, as `postgres`. It runs inside the one database, so it has exactly one holder fleet-wide by
-- construction — no lane, no lease, nothing for docs/WORKER-DEPLOYMENT.md to place. It is idempotent: the
-- runner's and the messages tier's own calls for their tables keep working beside it, creating nothing
-- this has made. If the job stops, `partition_health()` reports `next_month_ready = false` for every table
-- before the first row of an unmade month could land in a catch-all (two months are made ahead), and
-- platform health pages on that (0691's comment, scripts/platform-health.mjs `classifyPartitions`).
-- PGlite ships no pg_cron, so the job is installed only where pg_cron exists, as 0360 does; the function
-- itself exists everywhere and the matrix calls it directly.
--
-- One table refusing a month (its catch-all already holds that month's rows — moving them is a person's
-- decision, 0691) does not stop the others: the sweep notes it and goes on, and partition_health() has
-- already paged about that catch-all.
--
-- ⚠ DEPLOY WINDOW: two new functions and a database job; no table, no column, nothing in the API reads them.
-- Rollback: `select cron.unschedule('month-partitions')`, then drop both functions.

create or replace function public.ensure_month_partitions(
  p_parent text,
  p_from date default (now() at time zone 'utc')::date,
  p_months_ahead integer default 2)
returns setof text
language plpgsql security definer set search_path = '' as $$
declare
  v_oid oid := to_regclass(format('%I.%I', 'public', p_parent));
  v_month date;
  v_name text;
begin
  if p_months_ahead < 1 or p_months_ahead > 24 then
    raise exception 'p_months_ahead must be 1..24' using errcode = '22023';
  end if;
  -- Range on exactly one column, and that column a timestamptz: the bounds below are UTC midnights.
  if v_oid is null or not exists (
       select 1
         from pg_catalog.pg_partitioned_table pt
         join pg_catalog.pg_attribute a on a.attrelid = pt.partrelid and a.attnum = pt.partattrs[0]
        where pt.partrelid = v_oid and pt.partstrat = 'r' and pt.partnatts = 1
          and a.atttypid = 'pg_catalog.timestamptz'::pg_catalog.regtype) then
    raise exception '% is not a table in public partitioned by range on one timestamptz column', p_parent
      using errcode = '22023';
  end if;
  v_name := p_parent || '_default';
  if to_regclass(format('%I.%I', 'public', v_name)) is null then
    execute format('create table %I.%I partition of %I.%I default', 'public', v_name, 'public', p_parent);
    execute format('alter table %I.%I enable row level security', 'public', v_name);
    return next v_name;
  end if;
  for i in 0..p_months_ahead loop
    v_month := (date_trunc('month', p_from) + make_interval(months => i))::date;
    v_name := p_parent || '_y' || to_char(v_month, 'YYYY') || 'm' || to_char(v_month, 'MM');
    if to_regclass(format('%I.%I', 'public', v_name)) is null then
      -- Refused by Postgres (23514) when the DEFAULT already holds rows of this month (0691).
      execute format(
        'create table %I.%I partition of %I.%I for values from (%L) to (%L)',
        'public', v_name, 'public', p_parent,
        v_month::timestamp at time zone 'utc', (v_month + interval '1 month')::timestamp at time zone 'utc'
      );
      execute format('alter table %I.%I enable row level security', 'public', v_name);
      return next v_name;
    end if;
  end loop;
end;
$$;

-- Every qualifying partitioned table in public, the same set partition_health() reads (minus any that is
-- not range-by-timestamptz, which this cannot serve and which no table here is). Returns what it created.
create or replace function public.ensure_all_month_partitions(p_months_ahead integer default 2)
returns setof text
language plpgsql security definer set search_path = '' as $$
declare
  v_parent text;
  v_made text;
begin
  for v_parent in
    select c.relname
      from pg_catalog.pg_partitioned_table pt
      join pg_catalog.pg_class c on c.oid = pt.partrelid
      join pg_catalog.pg_attribute a on a.attrelid = pt.partrelid and a.attnum = pt.partattrs[0]
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'p'
       and pt.partstrat = 'r' and pt.partnatts = 1
       and a.atttypid = 'pg_catalog.timestamptz'::pg_catalog.regtype
     order by c.relname
  loop
    begin
      for v_made in select * from public.ensure_month_partitions(v_parent, (now() at time zone 'utc')::date, p_months_ahead) loop
        return next v_made;
      end loop;
    exception when check_violation then
      raise warning 'ensure_all_month_partitions: % refused a month its catch-all already holds rows of (%)', v_parent, sqlerrm;
    end;
  end loop;
end;
$$;

revoke all on function public.ensure_month_partitions(text, date, integer) from public, anon, authenticated;
revoke all on function public.ensure_all_month_partitions(integer) from public, anon, authenticated;
comment on function public.ensure_month_partitions(text, date, integer) is
  'DSW-F0 (D-DSW75): creates <parent>_default and the UTC month partitions from p_from through p_months_ahead (>= 1) after it, for any public table range-partitioned on one timestamptz column, named by scripts/lib/partitions.mjs''s rule. Idempotent.';
comment on function public.ensure_all_month_partitions(integer) is
  'DSW-F0: ensure_month_partitions for every qualifying partitioned table in public; one refusal does not stop the rest. Called daily by the pg_cron job month-partitions.';

select public.ensure_all_month_partitions();

do $$
begin
  if to_regclass('cron.job') is not null then
    -- `cron.schedule` with a name upserts, so re-applying this file does not add a second job.
    perform cron.schedule('month-partitions', '17 4 * * *', 'select public.ensure_all_month_partitions()');
  else
    raise notice '0759: pg_cron not available on this server — the daily month-partitions job is not installed (expected on PGlite only)';
  end if;
end
$$;
