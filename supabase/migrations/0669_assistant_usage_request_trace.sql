-- 0669 — Ask AI's usage row learns which request it was and how long each tool took (AIN-0,
-- docs/plans/architecture/AI-NATIVE-PLATFORM-PLAN.md D-AIN10; owner accepted the plan 2026-11-28, Q-AIN1).
--
-- THE GAP THIS CLOSES (plan §3 G7). "Why did the assistant say that, and why was it slow?" has no answer
-- today: `ai_assistant_usage` (0584) knows an answer's tokens, cost, latency, tool NAMES and outcome, but
-- not which API request it was (the API mints no request id; Sentry events and this row cannot be joined)
-- and not where the time went (a 15.9 s p90 answer is model rounds or a slow page read — the row cannot
-- say which). D-AIN10 first proposed a new `ai_runs` table; measured on 2026-11-28, 0584's row already
-- holds every other field it listed, so a second per-answer table would restate this one (CLAUDE.md "a
-- copy is a workaround with a delay fuse"). This migration extends the one row instead.
--
-- ── 1. TWO COLUMNS, BOTH OPTIONAL FOR OLD ROWS ───────────────────────────────────────────────────────
-- `request_id`: the API's per-request id (the `X-Request-Id` response header, the Sentry tag), so an
-- answer, its `ai.ask` audit row and an error report are one join. NULL on every row before this merge.
-- `tool_calls`: one object per tool call in call order — `{ "name", "ms", "ok" }` — the timing and success
-- 0584's `tools text[]` cannot hold. Still NO text: no tool input, no result, no question (0584 §1 — this
-- ledger outlives the text, which stays on the audit row). `tools` stays as is: the budget and the eval
-- read it, and it keeps meaning "names, in order".
--
-- ── 2. `record_assistant_answer` GAINS TWO DEFAULTED ARGUMENTS ───────────────────────────────────────
-- Dropped and re-created rather than overloaded: a second signature whose extra arguments have defaults
-- makes PostgREST's named-argument call from OLD code ambiguous between the two ("could not choose the
-- best candidate function"). With one function and defaults, the old 12-argument call keeps working
-- unchanged in the deploy window (docs/MIGRATION-DISCIPLINE.md §the-deploy-window), and the new code that
-- passes `p_request_id` / `p_tool_calls` ships in the NEXT merge (lint:migration-ordering). The body is
-- 0584's, plus the two columns.
--
-- cross-module-waiver: the one write outside insights is org's `org_usage_month`, the org-wide token
-- counter, inside the re-created function exactly as 0584 wrote it (unchanged body, same counter rule).
--
-- ADDITIVE. Two nullable/defaulted columns; one function re-created with a superset signature; grants
-- restated for the new signature. Rollback: re-run 0584's function and grants; drop the two columns.

alter table public.ai_assistant_usage
  add column if not exists request_id uuid,
  add column if not exists tool_calls jsonb not null default '[]'::jsonb;

alter table public.ai_assistant_usage drop constraint if exists ai_assistant_usage_tool_calls_array;
alter table public.ai_assistant_usage
  add constraint ai_assistant_usage_tool_calls_array check (jsonb_typeof(tool_calls) = 'array');

comment on column public.ai_assistant_usage.request_id is
  'The API request that produced this answer (X-Request-Id header, Sentry tag). NULL before 0669.';
comment on column public.ai_assistant_usage.tool_calls is
  'One {name, ms, ok} per tool call, in call order (0669). No inputs, results or text.';

drop function if exists public.record_assistant_answer(uuid, uuid, text, integer, integer, integer, integer, integer, bigint, integer, text[], text);

create or replace function public.record_assistant_answer(
  p_org                uuid,
  p_user               uuid,
  p_model              text,
  p_rounds             integer,
  p_input_tokens       integer,
  p_cache_read_tokens  integer,
  p_cache_write_tokens integer,
  p_output_tokens      integer,
  p_cost_micro_usd     bigint,
  p_latency_ms         integer,
  p_tools              text[],
  p_outcome            text,
  p_request_id         uuid default null,
  p_tool_calls         jsonb default '[]'::jsonb
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_prompt bigint := coalesce(p_input_tokens, 0) + coalesce(p_cache_read_tokens, 0) + coalesce(p_cache_write_tokens, 0);
begin
  insert into public.ai_assistant_usage (
    org_id, user_id, model, rounds, input_tokens, cache_read_tokens, cache_write_tokens,
    output_tokens, cost_micro_usd, latency_ms, tools, outcome, request_id, tool_calls
  ) values (
    p_org, p_user, p_model, coalesce(p_rounds, 0), coalesce(p_input_tokens, 0), coalesce(p_cache_read_tokens, 0),
    coalesce(p_cache_write_tokens, 0), coalesce(p_output_tokens, 0), coalesce(p_cost_micro_usd, 0),
    coalesce(p_latency_ms, 0), coalesce(p_tools, '{}'), p_outcome, p_request_id, coalesce(p_tool_calls, '[]'::jsonb)
  )
  returning id into v_id;

  -- 0584 §2: the counter moves in the same transaction, by what was spent, not at all when nothing was.
  if v_prompt + coalesce(p_output_tokens, 0) > 0 then
    insert into public.org_usage_month (org_id, yyyymm, input_tokens, output_tokens, runs)
    values (p_org, to_char(now(), 'YYYY-MM'), v_prompt, coalesce(p_output_tokens, 0), 0)
    on conflict (org_id, yyyymm) do update
      set input_tokens  = public.org_usage_month.input_tokens + excluded.input_tokens,
          output_tokens = public.org_usage_month.output_tokens + excluded.output_tokens,
          updated_at    = now();
  end if;
  return v_id;
end;
$$;

revoke all on function public.record_assistant_answer(uuid, uuid, text, integer, integer, integer, integer, integer, bigint, integer, text[], text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_assistant_answer(uuid, uuid, text, integer, integer, integer, integer, integer, bigint, integer, text[], text, uuid, jsonb) to service_role;
