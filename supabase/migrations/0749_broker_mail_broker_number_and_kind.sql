-- Broker mail finds the load by the BROKER'S load number, and every message gets a kind
-- (BROKER-MAIL-WORKER-PLAN BMW-1 + BMW-2, owner "go" 2026-12-09).
--
-- ── 1. WHY THE BROKER'S NUMBER ─────────────────────────────────────────────────────────────────────
-- In its first live day the reader linked 9 of 7,002 messages to a load (F2). Brokers write THEIR number
-- ("C.H. Robinson Load# 576832035"). 0738/0748 compared it with OUR order (`loads.ref`, "0139449"), an
-- empty `pickup_number`, the consignee reference and stop POs. McLeod keeps the broker's number in the
-- order's `blnum`, mirrored on 13,089 of 13,134 movements of the last 30 days (F10). Matched against the
-- stored subjects, it links 1,750 messages (F11). A load joins its movements on `loads.ref = order_id`
-- (measured 2026-12-09: 13,475 of 13,475 recent loads; `external_id` is "TMS:<n>", not the order).
--
-- Order (D-BMW3): the broker's number (`blnum`), then McLeod's consignee reference, and only when neither
-- finds a load, 0748's four references. A broker number that names one load wins even when a short token
-- elsewhere in the subject happens to equal some other load's reference. The customer check (the sender's
-- domain belongs to the load's customer) comes later. On a cold start the broker's number counts alone
-- (audit A5). The matching moves into `mailgw_match_loads`, so the one-time re-match below and every new
-- message use the same rule. Indexes are spelled in built-ins, never `mailgw_norm_token`: an index is
-- computed as the writer, and only the gateway's login may run that function (0748's lesson).
--
-- ── 2. WHY A KIND ──────────────────────────────────────────────────────────────────────────────────
-- At least 2,700 of the 7,002 were never broker mail about a load: Samsara alerts (798), load-board and
-- tender offers ("FedEx Custom Critical … is offering order", "requested a bid", "Capacity needed",
-- chaineapp lanes), marketing senders (`em.*`), auto-replies (F5, F6). `kind` is one of:
--   · load       — linked to one or several of our loads, whoever sent it. A linked message is never
--                  noise: highway.com also sends real "Revised Carrier Load Tender" mail for our loads.
--   · system     — Samsara, and marketing sub-domains (`em.`, `email.`, `news.`, `marketing.`).
--   · auto_reply — out-of-office and delivery notices.
--   · offer      — load-board, bid and capacity offers that name no load of ours (kept for Load Sources,
--                  D-BMW9, never queued).
--   · other      — the rest. "Needs a load" is drawn from here; it can also be a dispatcher's own mail.
-- Rules live in one function, so the page and the worker read one answer. Null on rows written before
-- this migration ran; the re-match fills the last 7 days.
--
-- ── 3. THE ONE-TIME RE-MATCH ───────────────────────────────────────────────────────────────────────
-- Unmatched tokens are not kept (D-BMR7), but the subject is. The block at the end re-reads the subjects of
-- the last 7 days and re-matches every row that is not `one`. It also gives every row of those 7 days its
-- kind.
--   · Its token rule is the run of `brokerMailTokensIn` (packages/shared/src/brokerMailContract.ts), the
--     first of that function's two rules. The PO/BOL-prefix form is left out: those forms name our POs,
--     not the broker's number.
--   · This copy runs once, here, and is not a function. New mail gets its tokens from the gateway, which
--     calls the shared rule.
--   · The block writes only the match and the kind. A thread's state, its answer and its texts are
--     untouched.

create index if not exists idx_mcleod_moves_org_norm_blnum
  on public.mcleod_dispatch_movements (org_id, (upper(regexp_replace(coalesce(blnum, ''), '[^A-Za-z0-9]', '', 'g'))));
create index if not exists idx_mcleod_moves_org_norm_consignee
  on public.mcleod_dispatch_movements (org_id, (upper(regexp_replace(coalesce(consignee_refno, ''), '[^A-Za-z0-9]', '', 'g'))));

alter table public.broker_mail_messages add column if not exists kind text
  check (kind in ('load', 'system', 'auto_reply', 'offer', 'other'));

create or replace function public.mailgw_match_loads(p_org uuid, p_tokens text[], out loads uuid[], out hits text[])
language plpgsql stable security definer set search_path = ''
as $$
begin
  loads := '{}'; hits := '{}';
  if cardinality(p_tokens) = 0 then return; end if;
  -- 1. The broker's number and McLeod's consignee reference, through the order's movements.
  select coalesce(array_agg(distinct l.id), '{}'), coalesce(array_agg(distinct t.tok), '{}') into loads, hits
    from (
      select m.order_id, upper(regexp_replace(coalesce(m.blnum, ''), '[^A-Za-z0-9]', '', 'g')) from public.mcleod_dispatch_movements m
       where m.org_id = p_org and upper(regexp_replace(coalesce(m.blnum, ''), '[^A-Za-z0-9]', '', 'g')) = any (p_tokens)
      union all
      select m.order_id, upper(regexp_replace(coalesce(m.consignee_refno, ''), '[^A-Za-z0-9]', '', 'g')) from public.mcleod_dispatch_movements m
       where m.org_id = p_org and upper(regexp_replace(coalesce(m.consignee_refno, ''), '[^A-Za-z0-9]', '', 'g')) = any (p_tokens)
    ) t(order_id, tok)
    join public.loads l on l.org_id = p_org and upper(regexp_replace(coalesce(l.ref, ''), '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(coalesce(t.order_id, ''), '[^A-Za-z0-9]', '', 'g'))
   where l.updated_at > now() - interval '45 days';
  if cardinality(loads) > 0 then return; end if;
  -- 2. 0748's four references, unchanged.
  select coalesce(array_agg(distinct m.load_id), '{}'), coalesce(array_agg(distinct m.tok), '{}') into loads, hits
    from (
      select l.id, upper(regexp_replace(coalesce(l.ref, ''), '[^A-Za-z0-9]', '', 'g')) from public.loads l
       where l.org_id = p_org and upper(regexp_replace(coalesce(l.ref, ''), '[^A-Za-z0-9]', '', 'g')) = any (p_tokens) and l.updated_at > now() - interval '45 days'
      union all
      select l.id, upper(regexp_replace(coalesce(l.pickup_number, ''), '[^A-Za-z0-9]', '', 'g')) from public.loads l
       where l.org_id = p_org and upper(regexp_replace(coalesce(l.pickup_number, ''), '[^A-Za-z0-9]', '', 'g')) = any (p_tokens) and l.updated_at > now() - interval '45 days'
      union all
      select l.id, upper(regexp_replace(coalesce(l.consignee_ref, ''), '[^A-Za-z0-9]', '', 'g')) from public.loads l
       where l.org_id = p_org and upper(regexp_replace(coalesce(l.consignee_ref, ''), '[^A-Za-z0-9]', '', 'g')) = any (p_tokens) and l.updated_at > now() - interval '45 days'
      union all
      select l.id, upper(regexp_replace(coalesce(s.po_number, ''), '[^A-Za-z0-9]', '', 'g')) from public.load_stops s
        join public.loads l on l.id = s.load_id and l.org_id = s.org_id
       where s.org_id = p_org and upper(regexp_replace(coalesce(s.po_number, ''), '[^A-Za-z0-9]', '', 'g')) = any (p_tokens) and l.updated_at > now() - interval '45 days'
    ) m(load_id, tok);
end $$;
revoke all on function public.mailgw_match_loads(uuid, text[]) from public, anon, authenticated, service_role;

create or replace function public.broker_mail_kind(p_domain text, p_subject text, p_linked boolean)
returns text language sql immutable set search_path = ''
as $$
  select case
    when coalesce(p_subject, '') ~* '^\s*(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|undeliverable|delivery status notification)'
      then 'auto_reply'
    when coalesce(p_domain, '') ~* '(^|\.)samsara\.com$' or coalesce(p_domain, '') ~* '^(em|email|news|marketing)\.'
      then 'system'
    when p_linked then 'load'
    when coalesce(p_subject, '') ~* '(is offering order|requested a bid|submit your bid|new loads? matched|countered your offer|received your offer|capacity needed|available loads?|open loads|load opportunit|opportunity \|)'
      or coalesce(p_domain, '') ~* '(^|\.)chaineapp\.com$'
      then 'offer'
    else 'other'
  end
$$;
revoke all on function public.broker_mail_kind(text, text, boolean) from public, anon, authenticated;

create or replace function public.mailgw_record_messages(p_cycle uuid, p_envelopes jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org uuid := public.mailgw_require_lease(p_cycle);
  c public.mail_gateway_config := public.mailgw_config();
  e jsonb;
  v_mailbox text; v_owner uuid; v_from text; v_domain text;
  v_tokens text[]; v_loads uuid[]; v_hits text[]; v_asks text[];
  v_new int := 0; v_ins int;
begin
  if jsonb_typeof(p_envelopes) is distinct from 'array' or jsonb_array_length(p_envelopes) > 500 then
    raise exception 'mail gateway: envelopes must be an array of at most 500' using errcode = '22023';
  end if;
  for e in select * from jsonb_array_elements(p_envelopes) loop
    v_mailbox := lower(e->>'mailbox');
    v_owner := null;
    select mb.owner_user_id into v_owner from public.mail_gateway_mailboxes mb
     where mb.org_id = v_org and mb.mailbox = v_mailbox and mb.unlinked_at is null
       and 'broker_mail' = any (mb.purposes);
    if v_owner is null then
      raise exception 'mail gateway: mailbox is not read for broker mail' using errcode = '42501';
    end if;
    v_from := lower(nullif(e->>'from_address', ''));
    v_domain := nullif(split_part(coalesce(v_from, ''), '@', 2), '');
    if v_domain = any (select lower(d) from unnest(c.mail_domains) d) then continue; end if;

    select coalesce(array_agg(distinct t) filter (where t is not null), '{}') into v_tokens
      from (select public.mailgw_norm_token(x) t
              from jsonb_array_elements_text(coalesce(e->'tokens', '[]'::jsonb)) x limit 50) s;
    select coalesce(array_agg(distinct k order by k), '{}') into v_asks
      from jsonb_array_elements_text(case when jsonb_typeof(e->'ask_kinds') = 'array' then e->'ask_kinds' else '[]'::jsonb end) k
     where k in ('eta', 'location', 'tracking_link', 'appointment', 'pod', 'delay_reason', 'other');
    -- 0749: the broker's own number first (BROKER-MAIL-WORKER-PLAN D-BMW3), in `mailgw_match_loads`.
    select m.loads, m.hits into v_loads, v_hits from public.mailgw_match_loads(v_org, v_tokens) m;

    insert into public.broker_mail_messages
      (org_id, owner_user_id, mailbox, internet_message_id, conversation_id, from_address, from_domain,
       received_at, subject, addressed_directly, was_candidate, body_was_read, matched_refs, match_state, load_id, ask_kinds, kind)
    values
      (v_org, v_owner, v_mailbox, e->>'internet_message_id', nullif(e->>'conversation_id', ''), v_from, v_domain,
       (e->>'received_at')::timestamptz, left(nullif(e->>'subject', ''), 255),
       coalesce((e->>'addressed_directly')::boolean, false), coalesce((e->>'was_candidate')::boolean, false),
       coalesce((e->>'body_was_read')::boolean, false), v_hits,
       case when cardinality(v_tokens) = 0 then 'not_tried'
            when cardinality(v_loads) = 0 then 'none'
            when cardinality(v_loads) = 1 then 'one' else 'several' end,
       case when cardinality(v_loads) = 1 then v_loads[1] end,
       v_asks,
       public.broker_mail_kind(v_domain, left(nullif(e->>'subject', ''), 255), cardinality(v_loads) > 0))
    on conflict (org_id, mailbox, internet_message_id) do nothing;
    get diagnostics v_ins = row_count;
    v_new := v_new + v_ins;
  end loop;
  return v_new;
end $function$;

-- ── 3. The one-time re-match of the last 7 days (see the header) ──────────────────────────────────────
do $$
declare r record; v_tokens text[]; v_loads uuid[]; v_hits text[];
begin
  for r in select b.id, b.org_id, b.subject, b.from_domain, b.match_state from public.broker_mail_messages b
            where b.received_at > now() - interval '7 days' loop
    v_loads := '{}'; v_hits := '{}';
    if r.match_state is distinct from 'one' then
      select coalesce(array_agg(distinct t), '{}') into v_tokens from (
        select public.mailgw_norm_token(x[1]) t
          from regexp_matches(coalesce(r.subject, ''), '[A-Za-z0-9][A-Za-z0-9#\-/]{3,}', 'g') x
         where x[1] ~ '[0-9]' limit 50) s where t is not null;
      select m.loads, m.hits into v_loads, v_hits from public.mailgw_match_loads(r.org_id, v_tokens) m;
      if cardinality(v_loads) > 0 then
        update public.broker_mail_messages
           set matched_refs = v_hits,
               match_state = case when cardinality(v_loads) = 1 then 'one' else 'several' end,
               load_id = case when cardinality(v_loads) = 1 then v_loads[1] end
         where id = r.id;
      end if;
    end if;
    update public.broker_mail_messages b
       set kind = public.broker_mail_kind(b.from_domain, b.subject, b.match_state in ('one', 'several'))
     where b.id = r.id;
  end loop;
end $$;
