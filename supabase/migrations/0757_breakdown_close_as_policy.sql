-- RW-R6 (REPAIR-WORKER-PLAN; MAIN's audit rulings 2026-12-09, lane R "R#2 … `not_a_repair` closes through a policy
-- door — migration 0757 reserved"): the road worker may close a breakdown case it judged not a repair — only a case
-- no person has touched.
--
-- ── WHY ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- The worker's `not_a_repair` (a sensor after a tire job, a lamp that cleared, a duplicate) ended its RUN, but a turn
-- writes nothing to the CASE (repairs/runtime.ts). The case stayed open with nothing moving its `updated_at`, so no
-- new run ever started: an open case nobody would look at again (lane R audit, finding #2(b)). 0681's
-- `act_on_breakdown` is the person's door and refuses a null actor (BD004); a policy's acts get their own doors, as
-- 0740 (open) and 0753 (issue) did — what a policy may do is narrower, and each limit is a ruling (0695's reasoning).
--
-- ── WHAT A POLICY MAY CLOSE (D-ORC8: a policy never overrides a person's decision) ───────────────────────────
-- `close_breakdown_as_policy(org, policy, run, id, version, why)` closes the case `not_needed` only when ALL hold:
--   • the run is this org's (`breakdown_issue_check_run`, 0753) and the policy is shaped `policy:<playbook>`;
--   • the case is at the version the run decided on (BD002 otherwise — a person's act since then is a new question);
--   • no detector signal reached the case after the run started (BD002). A signal moves only `updated_at`, never
--     `version` (0740's `breakdown_record_signal`), so the version alone would close a case under an answer given
--     before its newest signal. The run's own start is the line: a newer signal starts a new run (the run starter's
--     source is the case at its `updated_at`), which decides again. Measured by this migration's matrix, which
--     failed on the version check alone;
--   • the case is `open` — nobody chose a shop, sent the driver or linked a work order (BD003);
--   • a POLICY opened it (`opened_by_policy` set): a case a person or a driver reported is theirs to close (BD003);
--   • no person has acted on it — no event carries an `actor_id` (BD003): a note, a location, a description means a
--     person is on it;
--   • no FleetPal issue was proposed on it (BD003): that proposal waits for a person's approval (0753).
-- `why` (optional, ≤ 400 characters) is the worker's one-sentence summary, kept on the `closed` event for the desk.
--
-- The close is the same row change as a person's (0681: status, version + 1, `close_reason`, `closed_at` in one
-- statement, so `breakdowns_closed_whole` holds). `closed_by` stays null — it references `auth.users`; WHO closed is
-- the `closed` event's `policy`, as 0740 names a policy everywhere (`breakdown_events_policy_shape`). The event's
-- payload is 0681's close payload (`reason`) plus `run_id` and `why`.
--
-- What it means afterwards: the case's sources stay on a CLOSED case, so 0746's door answers them with this case and
-- writes nothing — the same lamp episode or DVIR defect does not reopen it, exactly as after a person's close. A new
-- source (a new lamp onset, a new defect) opens a new case.
--
-- ── THE DEPLOY WINDOW (MIGRATION-DISCIPLINE.md) ──────────────────────────────────────────────────────────────
-- A new function, no column, no CHECK change: old code never calls it. The caller (the repairs runtime's close
-- action) merges after this is on staging.
--
-- Rollback: drop function public.close_breakdown_as_policy(uuid, text, uuid, uuid, integer, text);
-- No rows to undo beyond `closed` events with a policy, which a person's later reading treats like any close.

create or replace function public.close_breakdown_as_policy(
  p_org uuid, p_policy text, p_run uuid, p_id uuid, p_version integer, p_why text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.breakdowns%rowtype;
  v_why text := nullif(btrim(coalesce(p_why, '')), '');
  v_payload jsonb;
begin
  perform public.breakdown_issue_check_run(p_org, p_policy, p_run);
  r := public.breakdown_issue_lock(p_org, p_id, p_version);
  if exists (select 1 from public.breakdown_events e
              where e.org_id = p_org and e.breakdown_id = p_id and e.kind = 'signal'
                and e.created_at > (select created_at from public.ops_playbook_runs where id = p_run and org_id = p_org)) then
    raise exception 'conflict: breakdown % took a new signal after run % started', p_id, p_run using errcode = 'BD002';
  end if;
  if r.status <> 'open' then
    raise exception 'invalid_action: a policy closes only an open case nobody has moved on (it is %)', r.status using errcode = 'BD003';
  end if;
  if r.opened_by_policy is null then
    raise exception 'invalid_action: breakdown % was reported by a person; a person closes it', p_id using errcode = 'BD003';
  end if;
  if exists (select 1 from public.breakdown_events where org_id = p_org and breakdown_id = p_id and actor_id is not null) then
    raise exception 'invalid_action: a person has acted on breakdown %; a person closes it', p_id using errcode = 'BD003';
  end if;
  if public.breakdown_issue_has(p_org, p_id, 'issue_proposed') then
    raise exception 'invalid_action: breakdown % has a FleetPal issue waiting for approval', p_id using errcode = 'BD003';
  end if;
  if v_why is not null and length(v_why) > 400 then
    raise exception 'missing_value: a policy''s reason for closing is at most 400 characters' using errcode = 'BD004';
  end if;

  v_payload := jsonb_strip_nulls(jsonb_build_object('reason', 'not_needed', 'run_id', p_run, 'why', v_why));
  update public.breakdowns
     set status = 'closed', version = version + 1, close_reason = 'not_needed', closed_at = now()
   where id = p_id;
  insert into public.breakdown_events (org_id, breakdown_id, kind, from_status, to_status, payload, policy)
  values (p_org, p_id, 'closed', r.status, 'closed', v_payload, p_policy);
  return jsonb_build_object('id', p_id, 'status', 'closed', 'version', r.version + 1);
end;
$$;

revoke all on function public.close_breakdown_as_policy(uuid, text, uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.close_breakdown_as_policy(uuid, text, uuid, uuid, integer, text) to service_role;

comment on function public.close_breakdown_as_policy(uuid, text, uuid, uuid, integer, text) is
  '0757 (RW-R6, lane R audit R#2): the road worker closes a case it judged not a repair (not_needed) — only an open case a policy opened, at the version it decided on, that no person has acted on and with no FleetPal issue waiting.';
