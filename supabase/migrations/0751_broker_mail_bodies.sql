-- Broker mail keeps the email's TEXT, for mail about our loads only, for 7 days
-- (BROKER-MAIL-WORKER-PLAN BMW-3, D-BMW4; owner ruling R3 2026-12-09: "texts of emails need to be shown on the page").
--
-- WHAT CHANGES. Until now no body was ever stored (D-BMR7). A body was read only for a "candidate" and only to
-- find tokens (D-BMR6). The owner reviewed the live page on 2026-12-09 and ruled that the text is shown.
-- From this migration:
--   · the gateway reads every external message's text while `body_reading` is on;
--   · the gateway sends only the sender's own words (`ownWords`: quoted history cut, at most 20,000
--     characters, BROKER_MAIL_BODY_MAX);
--   · this function keeps the text only when the message's kind is `load`.
-- So a dispatcher's personal mail, Samsara alerts, offers and auto-replies are read into memory and never
-- stored (audit A3).
--
-- WHY A TABLE OF ITS OWN. `broker_mail_bodies` is kept 7 days, and its envelope row 14 (D-BMW8). The two
-- windows prune separately. A body goes with its envelope if the envelope goes first (`on delete cascade`).
-- It is named "bodies" and not "texts" because broker mail's "texts" are already the SMS alerts
-- (`brokerMailTexts.ts`, 0651).
--
-- WHO READS IT. Nobody yet: RLS on and no policy, so every client role reads nothing (the rls matrix). The page reads it through the API in a later merge,
-- with the service role, filtered to the caller's own mailbox, or to every mailbox for holders of
-- `dispatch.broker_mail_all` (D-BMW4).
--
-- WHEN THE FIRST TEXT ARRIVES. When the owner turns `body_reading` on
-- (`infra/mail-gateway/db-login.sh production body on`), after the release that carries this migration and the
-- gateway change. Until then the envelope carries no text, and nothing is written here.

-- An `id` of its own, not the message id as the key: the nightly prune deletes by `id` (dataRetention.ts).
create table if not exists public.broker_mail_bodies (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid not null unique references public.broker_mail_messages(id) on delete cascade,
  org_id      uuid not null references public.organizations(id) on delete cascade,
  body        text not null check (length(body) between 1 and 20000),
  stored_at   timestamptz not null default now()
);
alter table public.broker_mail_bodies enable row level security;
create index if not exists idx_broker_mail_bodies_org_stored on public.broker_mail_bodies (org_id, stored_at);
comment on table public.broker_mail_bodies is
  '0751 (BROKER-MAIL-WORKER-PLAN D-BMW4): the sender''s own words of an external email about one of our loads (quoted history cut, <= 20,000 chars). Kept 7 days. Written only by mailgw_record_messages. Service-role only; the API filters to the caller''s mailbox.';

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
  v_id uuid; v_kind text; v_body text;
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
    -- 0750: the broker's own number first (BROKER-MAIL-WORKER-PLAN D-BMW3), in `mailgw_match_loads`.
    select m.loads, m.hits into v_loads, v_hits from public.mailgw_match_loads(v_org, v_tokens) m;

    v_kind := public.broker_mail_kind(v_domain, left(nullif(e->>'subject', ''), 255), cardinality(v_loads) > 0);
    v_id := null;
    insert into public.broker_mail_messages
      (org_id, owner_user_id, mailbox, internet_message_id, conversation_id, from_address, from_domain,
       received_at, subject, addressed_directly, was_candidate, body_was_read, matched_refs, match_state, load_id, ask_kinds, message_kind)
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
       v_kind)
    on conflict (org_id, mailbox, internet_message_id) do nothing
    returning id into v_id;
    get diagnostics v_ins = row_count;
    v_new := v_new + v_ins;
    -- 0751 (D-BMW4): the text is kept only for a new row about one of our loads. A replayed envelope (the
    -- conflict above) writes nothing, so the text a row first got is the one it keeps.
    v_body := left(nullif(btrim(e->>'body_text'), ''), 20000);
    if v_id is not null and v_kind = 'load' and v_body is not null then
      insert into public.broker_mail_bodies (message_id, org_id, body) values (v_id, v_org, v_body);
    end if;
  end loop;
  return v_new;
end $function$;
