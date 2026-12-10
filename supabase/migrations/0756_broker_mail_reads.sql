-- What the AI read out of a broker's email about one of our loads (BROKER-MAIL-WORKER-PLAN BMW-4, D-BMW5,
-- D-BMW11): what is asked, how urgent it is, and the references it saw, checked against our own loads.
--
-- WHAT IS STORED. One row per message, written once:
--   · the read's words from closed lists: asks, urgency, and the AI's view of the kind;
--   · the references the AI proposed, as normalised tokens;
--   · what code made of those references (`mailgw_match_loads`, 0750). The AI proposes a number, never a load
--     (D-BMW2): `matched_load_id` is set only when code finds exactly one of THIS org's loads;
--   · the model, the prompt version, the tokens and the cost.
-- Never the email's text: that is `broker_mail_bodies` (0751), kept 7 days.
--
-- WHO WRITES. Only `broker_mail_record_read`, from the API's read job (`brokerMailRead.ts`, the `mail` lane). It
-- also adds the tokens to `org_usage_month`, so the carrier's monthly AI limit counts these reads like every other
-- AI spender (0584's rule, 0656's pattern).
--
-- SHADOW. Nothing reads these rows for a person yet: the page rebuild (BMW-7) shows them. Until then they are the
-- Shadow record the plan measures (§5) and the replay corpus is labelled from (BMW-0).
--
-- RETENTION. A read goes with its envelope (`on delete cascade`), which is pruned at 14 days (D-BMW8). No rule of
-- its own: a second rule would only race the first (0656's drafts, the same reasoning).
--
-- raw-access-waiver: none — no raw-layer table is read; loads are read only inside `mailgw_match_loads`.
-- cross-module-waiver: `broker_mail_record_read` increments org's `org_usage_month`, the org-wide token counter,
-- exactly as 0130/0451/0549/0584/0656 do; everything else here is broker-mail's own.
--
-- ADDITIVE: a new table and a new function that nobody calls until the API's read job ships beside it.
-- Old code never meets either. Rollback: drop the function, then the table.

create table if not exists public.broker_mail_reads (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.organizations(id) on delete cascade,
  message_id        uuid not null unique references public.broker_mail_messages(id) on delete cascade,
  read_at           timestamptz not null default now(),
  outcome           text not null check (outcome in ('read', 'off_schema', 'no_tool_use', 'refused')),
  ai_kind           text check (ai_kind in ('load', 'offer', 'system', 'auto_reply', 'other')),
  asks              text[] not null default '{}'
                    check (asks <@ array['eta', 'location', 'tracking_link', 'appointment', 'pod', 'delay_reason',
                                         'rate_confirmation', 'detention', 'other']::text[]),
  urgency           text check (urgency in ('high', 'normal', 'low')),
  ref_tokens        text[] not null default '{}' check (cardinality(ref_tokens) <= 5),
  match_outcome     text not null check (match_outcome in ('one', 'several', 'none')),
  matched_load_id   uuid references public.loads(id) on delete set null,
  model             text not null check (length(model) between 1 and 100),
  prompt_version    integer not null check (prompt_version >= 1),
  input_tokens      integer not null check (input_tokens >= 0),
  output_tokens     integer not null check (output_tokens >= 0),
  cost_micro_usd    bigint not null check (cost_micro_usd >= 0),
  -- Only a finished read names asks and urgency; the other outcomes are counted for their cost alone.
  check ((outcome = 'read') = (urgency is not null and ai_kind is not null)),
  check (outcome = 'read' or (cardinality(asks) = 0 and cardinality(ref_tokens) = 0)),
  -- `set null` when the load leaves 360 is fine; a load named on anything but one match is not.
  check (match_outcome = 'one' or matched_load_id is null)
);
alter table public.broker_mail_reads enable row level security;
-- The day's spend per org (the read job's daily ceiling) and the Shadow week's counts read by time.
create index if not exists idx_broker_mail_reads_org_read_at on public.broker_mail_reads (org_id, read_at);
comment on table public.broker_mail_reads is
  '0756 (BROKER-MAIL-WORKER-PLAN BMW-4): the AI''s read of a broker email about our load: asks, urgency, its view of the kind, and the references it proposed, checked by code against this org''s loads. Never the email''s text. Written only by broker_mail_record_read; goes with its envelope. Service-role only.';

create or replace function public.broker_mail_record_read(
  p_org uuid, p_message uuid, p_outcome text, p_kind text, p_asks text[], p_urgency text, p_refs text[],
  p_model text, p_prompt_version integer, p_input_tokens integer, p_output_tokens integer, p_cost_micro_usd bigint,
  p_yyyymm text)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_tokens text[];
  v_loads uuid[];
  v_match text := 'none';
  v_id uuid;
begin
  -- The message must be this org's: a read is never filed on another carrier's mail.
  if not exists (select 1 from public.broker_mail_messages m where m.id = p_message and m.org_id = p_org) then
    raise exception 'broker mail read: message % is not in org %', p_message, p_org using errcode = 'P0002';
  end if;

  -- The references as the matcher compares them, again here: the API normalises, but the door does not trust it.
  select coalesce(array_agg(distinct t), '{}') into v_tokens
    from (select upper(regexp_replace(r, '[^A-Za-z0-9]', '', 'g')) t from unnest(coalesce(p_refs, '{}')) r) x
   where length(t) between 4 and 25;
  if cardinality(v_tokens) > 5 then
    raise exception 'broker mail read: at most 5 references' using errcode = '22023';
  end if;

  if p_outcome = 'read' and cardinality(v_tokens) > 0 then
    select m.loads into v_loads from public.mailgw_match_loads(p_org, v_tokens) m;
    v_match := case cardinality(coalesce(v_loads, '{}')) when 0 then 'none' when 1 then 'one' else 'several' end;
  end if;

  insert into public.broker_mail_reads
    (org_id, message_id, outcome, ai_kind, asks, urgency, ref_tokens, match_outcome, matched_load_id,
     model, prompt_version, input_tokens, output_tokens, cost_micro_usd)
  values
    (p_org, p_message, p_outcome,
     case when p_outcome = 'read' then p_kind end,
     case when p_outcome = 'read' then coalesce(p_asks, '{}') else '{}' end,
     case when p_outcome = 'read' then p_urgency end,
     case when p_outcome = 'read' then v_tokens else '{}' end,
     v_match, case when v_match = 'one' then v_loads[1] end,
     p_model, p_prompt_version, greatest(coalesce(p_input_tokens, 0), 0), greatest(coalesce(p_output_tokens, 0), 0),
     greatest(coalesce(p_cost_micro_usd, 0), 0))
  on conflict (message_id) do nothing
  returning id into v_id;

  -- A second read of the same message (two ticks racing) writes nothing and counts nothing.
  if v_id is null then
    return 'already_read';
  end if;

  -- A call that reached no model spent nothing: a ledger row, no counter row (0584's rule).
  if coalesce(p_input_tokens, 0) + coalesce(p_output_tokens, 0) > 0 then
    insert into public.org_usage_month (org_id, yyyymm, input_tokens, output_tokens)
    values (p_org, p_yyyymm, greatest(p_input_tokens, 0), greatest(p_output_tokens, 0))
    on conflict (org_id, yyyymm) do update
       set input_tokens = public.org_usage_month.input_tokens + excluded.input_tokens,
           output_tokens = public.org_usage_month.output_tokens + excluded.output_tokens,
           updated_at = now();
  end if;
  return v_match;
end $$;
revoke all on function public.broker_mail_record_read(uuid, uuid, text, text, text[], text, text[], text, integer, integer, integer, bigint, text)
  from public, anon, authenticated;
grant execute on function public.broker_mail_record_read(uuid, uuid, text, text, text[], text, text[], text, integer, integer, integer, bigint, text)
  to service_role;
