-- 0715 — an AI worker's turn counts against the org's model budget (ORC-W1b)
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC67; orchestrator-log/2026-12-04-orc-w1b.md).
--
-- D-ORC67: "AI cost lives on the step … `org_usage_month` is bumped too, so the org's monthly total stays in one
-- place." Every other model spender moves that counter inside its own function, in the same transaction as its
-- own record — hazmat runs (0130), document reads (0451), chat catch-ups (0549), Ask 360 (0584) — so the counter
-- and the record cannot disagree. The worker's record is its `turn` step (0714), so this is the same pattern:
-- `ops_record_turn` writes the step through `ops_record_step` (0691) and, only when the step is NEW, adds its
-- tokens. A replayed turn (the runner re-claimed after a crash, D-ORC4) returns the row it wrote and counts
-- nothing twice.
--
-- What counts as prompt tokens is 0584's rule: input + cache read + cache write, every token the model read.
-- The daily AI budget is NOT here: it is derived from today's turn steps' `ai.costMicroUsd` (D-ORC67, "derived,
-- no new ledger"); this counter is the month's tokens across every spender, read by the org's AI usage page.
--
-- ⚠ DEPLOY WINDOW (MIGRATION-DISCIPLINE §the-deploy-window). A new function with no reader yet: old code never
-- calls it. Its first caller (the turn, `modules/ops/turn/`) ships in a LATER merge, released after this one
-- (`lint:migration-ordering`). It writes kind `turn`, which 0714 added, so it is numbered after 0714.
-- Rollback: drop the function; the steps it wrote stay (append-only evidence).

create or replace function public.ops_record_turn(
  p_org uuid, p_run uuid, p_run_created_at timestamptz, p_step_key text, p_attempt integer,
  p_outcome text, p_playbook_version integer, p_ai jsonb,
  p_hold_reason text default null, p_mode text default null, p_principal text default null,
  p_facts_hash text default null, p_detail jsonb default null
) returns table (step_id uuid, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_step uuid;
  v_replayed boolean;
  v_prompt bigint;
  v_output bigint;
begin
  if p_ai is null or jsonb_typeof(p_ai) <> 'object' then
    raise exception 'a turn records its model usage' using errcode = '22023';
  end if;
  -- Each count must be a whole number ≥ 0; a missing one is a caller defect, never a zero.
  if exists (
    select 1 from unnest(array['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']) k
     where jsonb_typeof(p_ai -> k) is distinct from 'number'
        or (p_ai ->> k)::numeric < 0
        or (p_ai ->> k)::numeric <> trunc((p_ai ->> k)::numeric)
  ) then
    raise exception 'a turn''s token counts must be whole numbers' using errcode = '22023';
  end if;
  v_prompt := (p_ai ->> 'inputTokens')::bigint + (p_ai ->> 'cacheReadTokens')::bigint + (p_ai ->> 'cacheWriteTokens')::bigint;
  v_output := (p_ai ->> 'outputTokens')::bigint;

  select r.step_id, r.replayed into v_step, v_replayed
    from public.ops_record_step(p_org, p_run, p_run_created_at, p_step_key, p_attempt, 'turn', p_outcome,
      p_playbook_version, p_hold_reason, p_mode, p_principal, p_facts_hash, null, p_ai, p_detail) r;

  -- The counter moves in this transaction, by what was spent, once.
  if not v_replayed and v_prompt + v_output > 0 then
    insert into public.org_usage_month (org_id, yyyymm, input_tokens, output_tokens, runs)
    values (p_org, to_char(now(), 'YYYY-MM'), v_prompt, v_output, 0)
    on conflict (org_id, yyyymm) do update
      set input_tokens  = public.org_usage_month.input_tokens  + excluded.input_tokens,
          output_tokens = public.org_usage_month.output_tokens + excluded.output_tokens,
          updated_at    = now();
  end if;
  return query select v_step, v_replayed;
end;
$$;

revoke all on function public.ops_record_turn(uuid, uuid, timestamptz, text, integer, text, integer, jsonb, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.ops_record_turn(uuid, uuid, timestamptz, text, integer, text, integer, jsonb, text, text, text, text, jsonb) to service_role;
