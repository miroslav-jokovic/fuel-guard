-- The broker-mail door matches a message to a load by index, not by walking every load (production
-- go-live of the mail gateway, 2026-12-09 00:08 UTC).
--
-- WHY. `mailgw_record_messages` (0738) found a message's load by joining EVERY load the org touched in
-- the last 45 days (13,184 on 2026-12-09) to its four normalised references, per outside message:
-- 0.86 s each, measured with EXPLAIN ANALYZE on production. The gateway sends a page of up to 50, so
-- one call needed ~40 s and the `mail_gateway` login's 15 s statement_timeout (0643) cancelled it
-- every time. Nothing was stored, no mailbox ever saved a cursor, and every minute's cycle re-read the
-- same first page and failed again ("Unexpected" in the gateway's log; the call never appears in
-- pg_stat_statements, which counts only statements that finish).
--
-- WHAT. Four expression indexes on the normalisation `mailgw_norm_token` applies, and the lookup asks each
-- index for the message's tokens (at most 50) instead.
--
-- The indexes spell the normalisation out in built-ins rather than calling `mailgw_norm_token`. Postgres
-- evaluates an index expression as whoever writes the row, and that function is executable by the
-- `mail_gateway` login alone (0643), so indexing the function made every office user's load insert fail.
-- The rls matrix caught it: "manager may create a load (dispatch write policy)". Same matches: the token
-- side is `mailgw_norm_token`'s output, never null and always 4–64 characters, so equality with the bare
-- normalised value implies the length rule too. Same answer: a load still counts only when the org owns it and it was updated
-- in the last 45 days, and `v_hits` is still the set of tokens that matched such a load. The rest of
-- the body is 0738's, unchanged.
--
-- The indexes are small (13k loads and their stops) and built inside this migration's transaction, so
-- writers to `loads` / `load_stops` wait for well under a second, once.

create index if not exists idx_loads_org_norm_ref on public.loads (org_id, (upper(regexp_replace(coalesce(ref, ''), '[^A-Za-z0-9]', '', 'g'))));
create index if not exists idx_loads_org_norm_pickup on public.loads (org_id, (upper(regexp_replace(coalesce(pickup_number, ''), '[^A-Za-z0-9]', '', 'g'))));
create index if not exists idx_loads_org_norm_consignee on public.loads (org_id, (upper(regexp_replace(coalesce(consignee_ref, ''), '[^A-Za-z0-9]', '', 'g'))));
create index if not exists idx_load_stops_org_norm_po on public.load_stops (org_id, (upper(regexp_replace(coalesce(po_number, ''), '[^A-Za-z0-9]', '', 'g'))));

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
    -- 0748: four index lookups instead of a walk over every load of the last 45 days (see the header).
    select coalesce(array_agg(distinct m.load_id), '{}'), coalesce(array_agg(distinct m.tok), '{}')
      into v_loads, v_hits
      from (
        select l.id, upper(regexp_replace(coalesce(l.ref, ''), '[^A-Za-z0-9]', '', 'g')) from public.loads l
         where l.org_id = v_org and upper(regexp_replace(coalesce(l.ref, ''), '[^A-Za-z0-9]', '', 'g')) = any (v_tokens)
           and l.updated_at > now() - interval '45 days'
        union all
        select l.id, upper(regexp_replace(coalesce(l.pickup_number, ''), '[^A-Za-z0-9]', '', 'g')) from public.loads l
         where l.org_id = v_org and upper(regexp_replace(coalesce(l.pickup_number, ''), '[^A-Za-z0-9]', '', 'g')) = any (v_tokens)
           and l.updated_at > now() - interval '45 days'
        union all
        select l.id, upper(regexp_replace(coalesce(l.consignee_ref, ''), '[^A-Za-z0-9]', '', 'g')) from public.loads l
         where l.org_id = v_org and upper(regexp_replace(coalesce(l.consignee_ref, ''), '[^A-Za-z0-9]', '', 'g')) = any (v_tokens)
           and l.updated_at > now() - interval '45 days'
        union all
        select l.id, upper(regexp_replace(coalesce(s.po_number, ''), '[^A-Za-z0-9]', '', 'g')) from public.load_stops s
          join public.loads l on l.id = s.load_id and l.org_id = s.org_id
         where s.org_id = v_org and upper(regexp_replace(coalesce(s.po_number, ''), '[^A-Za-z0-9]', '', 'g')) = any (v_tokens)
           and l.updated_at > now() - interval '45 days'
      ) m(load_id, tok)
     where cardinality(v_tokens) > 0;

    insert into public.broker_mail_messages
      (org_id, owner_user_id, mailbox, internet_message_id, conversation_id, from_address, from_domain,
       received_at, subject, addressed_directly, was_candidate, body_was_read, matched_refs, match_state, load_id, ask_kinds)
    values
      (v_org, v_owner, v_mailbox, e->>'internet_message_id', nullif(e->>'conversation_id', ''), v_from, v_domain,
       (e->>'received_at')::timestamptz, left(nullif(e->>'subject', ''), 255),
       coalesce((e->>'addressed_directly')::boolean, false), coalesce((e->>'was_candidate')::boolean, false),
       coalesce((e->>'body_was_read')::boolean, false), v_hits,
       case when cardinality(v_tokens) = 0 then 'not_tried'
            when cardinality(v_loads) = 0 then 'none'
            when cardinality(v_loads) = 1 then 'one' else 'several' end,
       case when cardinality(v_loads) = 1 then v_loads[1] end,
       v_asks)
    on conflict (org_id, mailbox, internet_message_id) do nothing;
    get diagnostics v_ins = row_count;
    v_new := v_new + v_ins;
  end loop;
  return v_new;
end $function$;
