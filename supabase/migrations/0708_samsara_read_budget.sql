-- Silvicom 360 — 0708 Q-ORC20: the Samsara read budget, shared by every process
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC16, Q-ORC20 ruled (a) 2026-12-03 —
-- orchestrator-log 2026-12-03-rulings-q16-q23.md)
--
-- ── WHAT THIS IS ───────────────────────────────────────────────────────────────────────────────
-- One token bucket per (Samsara organisation, endpoint tier). Until now the read governor
-- (apps/api/src/modules/samsara/lib/samsaraGovernor.ts, ORC-M4) kept its bucket in memory, so "half of
-- Samsara's limit" held per PROCESS: N processes could ask for N halves, and a 429 closed only the
-- bucket of the process that got it. Here every process leases from one row.
--
-- ── HOW IT IS USED ─────────────────────────────────────────────────────────────────────────────
-- `lease_samsara_read_tokens` refills the row by the time elapsed on the DATABASE clock (`now()`, so no
-- process's clock decides) and hands out up to N whole tokens (the governor asks for a block of 10, so the
-- database is asked about once per ten reads; the bucket's capacity — one second of the tier's governed
-- rate — caps a block below that on the slow tiers). The row is locked for the call, so two leases at
-- once never grant more than the bucket holds. It answers how many were granted and, when none, how long
-- to wait. `penalize_samsara_read_tier` records a 429's Retry-After: the tier is closed for every process
-- until then, and its bucket starts again from empty.
--
-- The rate and capacity are the CALLER's, from `SAMSARA_TIER_RATE` × `SAMSARA_GOVERNOR_SHARE` in the
-- governor — the one place Samsara's tiers are written. No tier list or rate is restated here; the tier
-- column holds whatever key the governor uses.
--
-- ── KEYS ───────────────────────────────────────────────────────────────────────────────────────
-- `org_key` is the governor's `governorOrgKey`: 16 hex characters of a SHA-256 of the Samsara token —
-- Samsara counts limits per Samsara organisation, one token each. Never the token itself, and not our
-- `organizations.id`: the budget belongs to the Samsara account, so there is no tenant row to cascade.
--
-- RLS on with no client policy: service role only (the API's governor). Rows: one per Samsara org × tier
-- in use (two today), overwritten in place — the table does not grow with time.
-- NEW table, so its reader ships in the same PR (process v2 R2).

create table if not exists public.samsara_read_budget (
  org_key       text not null check (org_key ~ '^[0-9a-f]{16}$'),
  tier          text not null check (tier ~ '^[a-z][a-z0-9_]{0,40}$'),
  tokens        double precision not null check (tokens >= 0),
  refilled_at   timestamptz not null,
  -- A 429's Retry-After: no process asks this tier before it.
  closed_until  timestamptz,
  last_429_at   timestamptz,
  penalties     integer not null default 0 check (penalties >= 0),
  primary key (org_key, tier)
);
comment on table public.samsara_read_budget is
  '0708 (Q-ORC20, D-ORC16): the Samsara read governor''s token bucket per (Samsara org key, tier), shared by every process. Written only through lease_samsara_read_tokens / penalize_samsara_read_tier.';
alter table public.samsara_read_budget enable row level security;

create or replace function public.lease_samsara_read_tokens(
  p_org_key text, p_tier text, p_rate double precision, p_capacity double precision, p_want integer
) returns table (granted integer, wait_ms integer)
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_now    timestamptz := now();
  v_row    public.samsara_read_budget;
  v_tokens double precision;
  v_grant  integer;
begin
  if p_rate is null or p_rate <= 0 or p_capacity is null or p_capacity < 1 or p_want is null or p_want < 1 or p_want > 100 then
    raise exception 'lease_samsara_read_tokens: rate > 0, capacity >= 1 and 1..100 tokens' using errcode = '22023';
  end if;
  -- A new bucket starts full, as the in-process one does. A whole row: never a partial payload.
  insert into public.samsara_read_budget (org_key, tier, tokens, refilled_at)
    values (p_org_key, p_tier, p_capacity, v_now)
    on conflict (org_key, tier) do nothing;
  select * into v_row from public.samsara_read_budget where org_key = p_org_key and tier = p_tier for update;

  v_tokens := least(p_capacity, v_row.tokens + greatest(0, extract(epoch from (v_now - v_row.refilled_at))) * p_rate);
  if v_row.closed_until is not null and v_row.closed_until > v_now then
    -- Closed by a 429: the bucket does not fill while it is closed; it starts again at the close's end.
    return query select 0, ceil(extract(epoch from (v_row.closed_until - v_now)) * 1000)::integer;
    return;
  end if;
  v_grant := least(p_want, floor(v_tokens)::integer);
  v_tokens := v_tokens - v_grant;
  update public.samsara_read_budget set tokens = v_tokens, refilled_at = v_now
    where org_key = p_org_key and tier = p_tier;
  return query select v_grant, case when v_grant > 0 then 0 else ceil((1 - v_tokens) / p_rate * 1000)::integer end;
end;
$fn$;

create or replace function public.penalize_samsara_read_tier(p_org_key text, p_tier text, p_retry_after_ms integer)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_now   timestamptz := now();
  -- Samsara's default is 1 s; a header asking for more than ten minutes is capped, never trusted forever.
  v_until timestamptz := v_now + make_interval(secs => least(greatest(coalesce(p_retry_after_ms, 1000), 0), 600000) / 1000.0);
  v_out   timestamptz;
begin
  insert into public.samsara_read_budget (org_key, tier, tokens, refilled_at)
    values (p_org_key, p_tier, 0, v_until)
    on conflict (org_key, tier) do nothing;
  -- Empty, refilling only from the end of the close: every process backs off, not only the one refused.
  update public.samsara_read_budget
     set closed_until = greatest(coalesce(closed_until, v_until), v_until),
         tokens = 0,
         refilled_at = greatest(coalesce(closed_until, v_until), v_until),
         last_429_at = v_now,
         penalties = penalties + 1
   where org_key = p_org_key and tier = p_tier
  returning closed_until into v_out;
  return v_out;
end;
$fn$;

revoke all on function public.lease_samsara_read_tokens(text, text, double precision, double precision, integer) from public, anon, authenticated;
grant execute on function public.lease_samsara_read_tokens(text, text, double precision, double precision, integer) to service_role;
revoke all on function public.penalize_samsara_read_tier(text, text, integer) from public, anon, authenticated;
grant execute on function public.penalize_samsara_read_tier(text, text, integer) to service_role;
