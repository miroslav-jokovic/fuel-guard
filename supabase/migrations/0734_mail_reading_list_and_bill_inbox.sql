-- RW-M1 (REPAIR-WORKER-PLAN D-RW22, D-RW23, D-RW29 A4 / Q-RW14 (a)): one editable list of the mailboxes the mail gateway reads, each with
-- what it is read for, and a short-lived inbox through which a repair bill's bytes leave the gateway.
--
-- ── 1. WHY ONE LIST WITH PURPOSES (D-RW22, Q-RW11 (b)) ────────────────────────────────────────────
-- Until now the gateway read exactly one kind of mailbox: a McLeod dispatcher's, derived every cycle by D-BMR5
-- (0643, rewritten as the roster in 0649). The repair-bills worker needs a second kind — maintenance's mailbox,
-- first `thomas@…` (D-RW21) — and the owner ruled (2026-12-07) that every feature reading mail uses ONE list an
-- admin can edit, never a second list per feature. So:
--   · dispatchers stay DERIVED, purpose `broker_mail` (a new dispatcher is read without anyone remembering to add
--     them — a typed copy would go stale the day one is hired);
--   · an admin ADDS any other mailbox with its purposes (`mail_gateway_list`, kind `added`);
--   · an admin REMOVES any mailbox, derived or added (kind `removed`), which generalises 0643's user-keyed
--     `excluded_user_ids` to an address-keyed rule that also covers mailboxes no dispatcher owns.
-- A mailbox is listed when it is derived or added, is not removed, and its domain is one of the gateway's own
-- `mail_domains` (Q-BMR10, applied to added rows too, so emptying it still reads nobody). The derived list and an
-- added row on the same address merge: purposes are the union, the dispatcher stays the owner.
-- The list only ever NARROWS what Microsoft allows: the gateway's badge reaches only IT's mail group (D-BMR14), so
-- an address added here and not by IT is shown "Not connected" by the probe that already exists.
--
-- ── 2. WHY PURPOSES ARE STORED ON mail_gateway_mailboxes ──────────────────────────────────────────
-- Every door function asks "may this mailbox be used for THIS?". `mailgw_begin_cycle` already copies the list into
-- `mail_gateway_mailboxes` each run (0643); it now copies the purposes too, so the door functions read one column
-- instead of re-deriving the list per call. `mailgw_record_messages` now refuses a mailbox without `broker_mail`
-- (maintenance's mail never becomes a broker-mail row), and `mailgw_record_attachment` refuses one without
-- `repair_bills` (a dispatcher's attachments are never read — D-BMR4 still holds for them, D-RW23).
-- An added `broker_mail` mailbox must name an owner who is an active member: broker_mail_messages.owner_user_id is
-- NOT NULL and the page shows each person their own mail (Q-BM9). An owner who leaves or is suspended takes the
-- `broker_mail` purpose off that row (fails closed); `repair_bills` needs no owner.
--
-- ── 3. WHY THE LIST IS WRITTEN ONLY BY TWO FUNCTIONS, AND AUDITED IN THE DATABASE ─────────────────
-- `mail_gateway_set_mailbox` and `mail_gateway_remove_mailbox` are the admin's door (the API calls them after its
-- own admin check, RW-M2). No role holds INSERT/UPDATE/DELETE on the list or its events, not even service_role, so
-- "every change is an audited row" is a property of the database, not of a code path. Each change writes one
-- `mail_gateway_list_events` row with its person, in the same transaction; events are append-only.
--
-- ── 4. WHY A BYTEA INBOX (Q-RW14 (a), D-RW29 A4) ──────────────────────────────────────────────────
-- The gateway holds only a Postgres login (0643: `mail_gateway`, 15 s statement_timeout, 3 connections) and no
-- storage key, on purpose (D-BMR15). So a bill leaves it as bytes through `mailgw_record_attachment` into
-- `mail_attachment_inbox`; an API worker (RW-M2) moves each row into document intake (`intakeStoredBytes`) and
-- purges it. The cap is 25 MB = INTAKE_LIMITS.maxBytes (documentReadingContract.ts), the size intake itself
-- refuses above, and graphFolder.ts's MAX_PDF_BYTES. The content types are FORMAT_MIMES (documentFormats.ts):
-- PDF or an image intake can read; intake still decides the format from the bytes (D-DR13). The SHA-256 is
-- computed HERE, from the bytes, never taken from the gateway. The same (org, internet message id, SHA-256)
-- twice is a no-op. The inbox is not the dedupe ledger: a row is purged once moved, so a re-read after a crash
-- can land it again — lane B's `repair_bill_mails` (RW-B3, keyed on internetMessageId + SHA-256) settles it once.
-- Whether a 25 MB call fits the role's 15 s statement_timeout is RW-M2's proof (D-RW29 A4); if it does not,
-- that one function gets its own timeout in a later migration.
--
-- ── 5. OLD CODE MEETS THIS SAFELY ─────────────────────────────────────────────────────────────────
-- New tables, a new column with a default that is true of every existing row (every row today is a derived
-- dispatcher, so `{broker_mail}`), new functions, and three bodies replaced with the same signatures:
--   · `mailgw_mailbox_roster`: the same rows; `left_out` now also means "removed by address" (no row is removed
--     until RW-M2's screen exists);
--   · `mailgw_begin_cycle`: the same keys; each mailbox gains `purposes`, which today's gateway's non-strict schema
--     drops. For derived dispatchers nothing else changes. An ADDED mailbox is different for today's gateway: one
--     without `broker_mail` has a null owner, which its schema (`mailGatewayCycleStartSchema`) refuses, and one with
--     it would be read for envelopes like a dispatcher's. RW-M2 changes that schema and the gateway together. No
--     mailbox can be added before RW-M2 (the API that calls `mail_gateway_set_mailbox` is RW-M2's), and the gateway
--     has never run in production (D-RW29 A3) — so this window holds no row.
--   · `mailgw_record_messages`: 0656's body plus the purpose check.
-- `excluded_user_ids` and `broker_mail_set_left_out` (0649) are unchanged and still honoured, because the
-- owner-run `infra/mail-gateway/db-login.sh seed` writes that column. RW-M2 moves Settings to the address-keyed
-- removal; folding the column into removal rows and dropping it follows once seed no longer writes it.
-- Stated limit: `mailgw_claim_drafts` (0656) still checks only that a mailbox is listed, not that it keeps
-- `broker_mail`. A draft exists only for a broker-mail row, so this matters only if an admin takes `broker_mail` off
-- an ADDED mailbox while a draft for it is queued; RW-M2 re-checks the purpose there.
--
-- raw-access-waiver: `mailgw_mailbox_list` reads mcleod's raw `tms_dispatchers` only through 0649's roster, one
-- statement, read-only (D-BMR5: the list must live in the database so the gateway cannot widen it).
-- cross-module-waiver: the functions READ org's `memberships`/`organizations` and auth.users, and (0656's body)
-- loads' `loads`/`load_stops`; they WRITE only broker-mail's own tables.
--
-- Rollback: restore 0643's `mailgw_begin_cycle`, 0649's `mailgw_mailbox_roster`, 0656's `mailgw_record_messages`;
-- `drop function mailgw_record_attachment, mail_gateway_set_mailbox, mail_gateway_remove_mailbox, mailgw_mailbox_list;
-- drop table mail_attachment_inbox, mail_gateway_list_events, mail_gateway_list;
-- alter table mail_gateway_mailboxes drop column purposes;`.

-- ── 1. the admin's list ──────────────────────────────────────────────────────────────────────────
create table if not exists public.mail_gateway_list (
  org_id          uuid not null references public.organizations(id) on delete cascade,
  mailbox         text not null check (mailbox = lower(mailbox) and mailbox ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(mailbox) <= 320),
  kind            text not null check (kind in ('added', 'removed')),
  purposes        text[] not null default '{}' check (purposes <@ array['broker_mail', 'repair_bills']::text[]),
  -- The person whose mail this is. Required for `broker_mail` (the page shows each person their own mail).
  owner_user_id   uuid references auth.users(id) on delete set null,
  updated_by      uuid not null references auth.users(id),
  updated_at      timestamptz not null default now(),
  primary key (org_id, mailbox),
  check ((kind = 'added') = (cardinality(purposes) > 0)),
  check (kind = 'added' or owner_user_id is null)
);
alter table public.mail_gateway_list enable row level security;
comment on table public.mail_gateway_list is
  '0734 RW-M1 (REPAIR-WORKER-PLAN D-RW22): the admin''s edits to the mail gateway''s list — mailboxes ADDED with their purposes (broker_mail, repair_bills) and mailboxes REMOVED (derived or added). Dispatchers are derived, not stored here. Written only by mail_gateway_set_mailbox / mail_gateway_remove_mailbox; no role may write it directly. Service-role only.';

create table if not exists public.mail_gateway_list_events (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations(id) on delete cascade,
  mailbox         text not null check (mailbox = lower(mailbox) and length(mailbox) <= 320),
  action          text not null check (action in ('added', 'changed', 'removed', 'restored')),
  purposes        text[] not null default '{}' check (purposes <@ array['broker_mail', 'repair_bills']::text[]),
  owner_user_id   uuid references auth.users(id) on delete set null,
  actor_user_id   uuid not null references auth.users(id),
  at              timestamptz not null default now()
);
alter table public.mail_gateway_list_events enable row level security;
create index if not exists mail_gateway_list_events_org_idx on public.mail_gateway_list_events (org_id, at desc);
comment on table public.mail_gateway_list_events is
  '0734 RW-M1 (D-RW22): append-only record of every change to the mail gateway''s list — who added, changed, removed or restored which mailbox, with which purposes. Written only by the two list functions. Service-role only.';

create or replace function public.guard_mail_gateway_list_events_append_only()
returns trigger language plpgsql as $$
begin
  raise exception 'mail_gateway_list_events is append-only: a correction is a new event' using errcode = '42501';
end $$;
drop trigger if exists trg_mail_gateway_list_events_append_only on public.mail_gateway_list_events;
create trigger trg_mail_gateway_list_events_append_only before update on public.mail_gateway_list_events
  for each row execute function public.guard_mail_gateway_list_events_append_only();

-- ── 2. what each listed mailbox is read for ─────────────────────────────────────────────────────
alter table public.mail_gateway_mailboxes
  add column if not exists purposes text[] not null default '{broker_mail}'
  check (purposes <@ array['broker_mail', 'repair_bills']::text[]);

-- ── 3. the bill inbox ───────────────────────────────────────────────────────────────────────────
create table if not exists public.mail_attachment_inbox (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.organizations(id) on delete cascade,
  mailbox               text not null check (mailbox = lower(mailbox) and length(mailbox) <= 320),
  internet_message_id   text not null check (length(internet_message_id) between 1 and 998),
  received_at           timestamptz not null,
  file_name             text check (length(file_name) <= 255),
  content_type          text not null check (content_type in (
                          'application/pdf',
                          'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/jfif', 'image/png', 'image/webp',
                          'image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence',
                          'image/avif', 'image/tiff', 'image/tif', 'image/gif')),
  size_bytes            integer not null check (size_bytes between 1 and 26214400),
  sha256                text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes                 bytea not null,
  recorded_at           timestamptz not null default now(),
  unique (org_id, internet_message_id, sha256),
  check (octet_length(bytes) = size_bytes)
);
alter table public.mail_attachment_inbox enable row level security;
create index if not exists mail_attachment_inbox_recorded_idx on public.mail_attachment_inbox (org_id, recorded_at);
comment on table public.mail_attachment_inbox is
  '0734 RW-M1 (REPAIR-WORKER-PLAN Q-RW14 (a)): a repair bill''s PDF or image, on its way from the mail gateway to document intake. Written only by mailgw_record_attachment for a repair_bills mailbox; the API''s mover (RW-M2) hands each row to intake and deletes it. Max 25 MB. Service-role only.';

-- ── 4. the list, in one function ────────────────────────────────────────────────────────────────
-- Dispatcher mailboxes now honour an address-keyed removal too: `left_out` covers both kinds of "on purpose".
create or replace function public.mailgw_mailbox_roster(p_org uuid)
returns table (user_id uuid, mcleod_logins text[], email text, reason text)
language sql stable security definer set search_path = ''
as $$
  with d as (
    select t.user_id, t.external_id
      from public.tms_dispatchers t
     where t.org_id = p_org and t.is_active and not t.is_system
  ),
  c as (
    select mail_domains, excluded_user_ids from public.mail_gateway_config where org_id = p_org
  )
  select d.user_id,
         array_agg(d.external_id order by d.external_id),
         lower(u.email)::text,
         case
           when m.user_id is null then 'not_member'
           when m.suspended_at is not null then 'suspended'
           when u.email is null then 'no_email'
           when not exists (select 1 from c, unnest(c.mail_domains) x
                             where lower(x) = split_part(lower(u.email), '@', 2)) then 'other_domain'
           when exists (select 1 from c where d.user_id = any (c.excluded_user_ids))
             or exists (select 1 from public.mail_gateway_list l
                         where l.org_id = p_org and l.kind = 'removed' and l.mailbox = lower(u.email)) then 'left_out'
         end
    from d
    join auth.users u on u.id = d.user_id
    left join public.memberships m on m.user_id = d.user_id and m.org_id = p_org
   where d.user_id is not null
   group by d.user_id, u.email, m.user_id, m.suspended_at
  union all
  select null::uuid, array[d.external_id], null::text, 'not_linked'
    from d
   where d.user_id is null;
$$;

-- Every mailbox the gateway reads, with its owner (null for an added mailbox with no broker_mail) and purposes.
create or replace function public.mailgw_mailbox_list(p_org uuid)
returns table (mailbox text, owner_user_id uuid, purposes text[], derived boolean)
language sql stable security definer set search_path = ''
as $$
  with c as (
    select array(select lower(x) from unnest(mail_domains) x) as domains from public.mail_gateway_config where org_id = p_org
  ),
  derived as (
    select d.mailbox, d.owner_user_id, array['broker_mail']::text[] as purposes
      from public.mailgw_derived_mailboxes(p_org) d
  ),
  added as (
    select l.mailbox,
           case when owner_ok then l.owner_user_id end as owner_user_id,
           array(select p from unnest(l.purposes) p where p <> 'broker_mail' or owner_ok order by p) as purposes
      from public.mail_gateway_list l
      cross join c
      cross join lateral (select exists (select 1 from public.memberships m
                                          where m.org_id = p_org and m.user_id = l.owner_user_id and m.suspended_at is null) as owner_ok) o
     where l.org_id = p_org and l.kind = 'added'
       and split_part(l.mailbox, '@', 2) = any (c.domains)
  )
  select coalesce(d.mailbox, a.mailbox),
         coalesce(d.owner_user_id, a.owner_user_id),
         array(select distinct p from unnest(coalesce(d.purposes, '{}') || coalesce(a.purposes, '{}')) p order by p),
         d.mailbox is not null
    from derived d
    full join added a on a.mailbox = d.mailbox
   where d.mailbox is not null or cardinality(a.purposes) > 0
   order by 1;
$$;

-- ── 5. the cycle hands out the list with purposes ───────────────────────────────────────────────
-- 0643's body, reading mailgw_mailbox_list once instead of the derived list three times.
create or replace function public.mailgw_begin_cycle(p_commit text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c public.mail_gateway_config := public.mailgw_config();
  v_cycle uuid := gen_random_uuid();
  v_taken int;
  v_list jsonb;
begin
  if not c.enabled then
    return jsonb_build_object('cycle_id', null, 'enabled', false, 'body_reading', c.body_reading,
      'mail_domains', '[]'::jsonb, 'mailboxes', '[]'::jsonb, 'cursors', '[]'::jsonb,
      'probe_unlinked', '[]'::jsonb, 'known_sender_domains', '[]'::jsonb, 'canary_due', false);
  end if;
  update public.mail_gateway_config
     set lease_cycle_id = v_cycle, lease_until = now() + interval '55 seconds'
   where org_id = c.org_id and (lease_until is null or lease_until < now());
  get diagnostics v_taken = row_count;
  if v_taken = 0 then
    return jsonb_build_object('cycle_id', null, 'enabled', true, 'body_reading', c.body_reading,
      'mail_domains', '[]'::jsonb, 'mailboxes', '[]'::jsonb, 'cursors', '[]'::jsonb,
      'probe_unlinked', '[]'::jsonb, 'known_sender_domains', '[]'::jsonb, 'canary_due', false);
  end if;

  insert into public.mail_gateway_cycles (id, org_id, commit)
  values (v_cycle, c.org_id, case when p_commit ~ '^[0-9a-f]{7,40}$' then p_commit end);

  select coalesce(jsonb_agg(jsonb_build_object('mailbox', l.mailbox, 'owner_user_id', l.owner_user_id, 'purposes', to_jsonb(l.purposes))
                            order by l.mailbox), '[]'::jsonb)
    into v_list
    from public.mailgw_mailbox_list(c.org_id) l;

  -- Listed now → linked (owner and purposes refreshed, unlink cleared); held before but not now → unlinked once.
  insert into public.mail_gateway_mailboxes as mb (org_id, mailbox, owner_user_id, purposes)
  select c.org_id, x.mailbox, x.owner_user_id, array(select jsonb_array_elements_text(x.purposes))
    from jsonb_to_recordset(v_list) as x(mailbox text, owner_user_id uuid, purposes jsonb)
  on conflict (org_id, mailbox) do update
     set owner_user_id = excluded.owner_user_id, purposes = excluded.purposes, unlinked_at = null,
         state = case when mb.state = 'still_connected_after_unlink' then 'connected' else mb.state end;
  update public.mail_gateway_mailboxes mb
     set unlinked_at = now()
   where mb.org_id = c.org_id and mb.unlinked_at is null
     and mb.mailbox not in (select x->>'mailbox' from jsonb_array_elements(v_list) x);

  return jsonb_build_object(
    'cycle_id', v_cycle,
    'enabled', true,
    'body_reading', c.body_reading,
    'mail_domains', to_jsonb(c.mail_domains),
    'mailboxes', v_list,
    'cursors', coalesce((select jsonb_agg(jsonb_build_object('mailbox', k.mailbox, 'folder_id', k.folder_id,
                                   'folder_role', k.folder_role, 'delta_link', k.delta_link))
                           from public.mail_gateway_cursors k
                           join public.mail_gateway_mailboxes mb on mb.org_id = k.org_id and mb.mailbox = k.mailbox
                          where k.org_id = c.org_id and mb.unlinked_at is null), '[]'::jsonb),
    'probe_unlinked', coalesce((select jsonb_agg(mb.mailbox order by mb.mailbox)
                                  from public.mail_gateway_mailboxes mb
                                 where mb.org_id = c.org_id and mb.unlinked_at > now() - interval '30 days'
                                   and (mb.last_probe_at is null or mb.last_probe_at < now() - interval '1 day')), '[]'::jsonb),
    'known_sender_domains', coalesce((select jsonb_agg(distinct m.from_domain)
                                        from public.broker_mail_messages m
                                       where m.org_id = c.org_id and m.match_state = 'one' and m.from_domain is not null
                                         and m.received_at > now() - interval '45 days'), '[]'::jsonb),
    'canary_due', c.canary_checked_at is null or c.canary_checked_at < now() - interval '1 day');
end $$;

-- ── 6. broker-mail rows only from broker_mail mailboxes ─────────────────────────────────────────
-- 0656's body; the one change is the purpose in the owner lookup.
create or replace function public.mailgw_record_messages(p_cycle uuid, p_envelopes jsonb)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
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
    select coalesce(array_agg(distinct l.id), '{}'), coalesce(array_agg(distinct r.tok), '{}')
      into v_loads, v_hits
      from public.loads l
      join lateral (
        select public.mailgw_norm_token(l.ref) union all select public.mailgw_norm_token(l.pickup_number)
        union all select public.mailgw_norm_token(l.consignee_ref)
        union all select public.mailgw_norm_token(s.po_number) from public.load_stops s where s.load_id = l.id and s.org_id = l.org_id
      ) r(tok) on r.tok = any (v_tokens)
     where l.org_id = v_org and l.updated_at > now() - interval '45 days' and cardinality(v_tokens) > 0;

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
end $$;

-- ── 7. the bill door: one attachment of one message of a repair_bills mailbox ───────────────────
-- Returns the SHA-256 it computed and whether the row is new. Refuses (42501) a mailbox that is not listed for
-- repair_bills, and (23514, the table's CHECKs) a content type that is not PDF or an image intake reads, empty
-- bytes, or more than 25 MB.
create or replace function public.mailgw_record_attachment(
  p_cycle uuid, p_mailbox text, p_internet_message_id text, p_received_at timestamptz,
  p_file_name text, p_content_type text, p_bytes bytea)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_org uuid := public.mailgw_require_lease(p_cycle);
  v_mailbox text := lower(p_mailbox);
  v_type text := lower(btrim(split_part(coalesce(p_content_type, ''), ';', 1)));
  v_size int := coalesce(octet_length(p_bytes), 0);
  v_sha text;
  v_ins int;
begin
  if not exists (select 1 from public.mail_gateway_mailboxes mb
                  where mb.org_id = v_org and mb.mailbox = v_mailbox and mb.unlinked_at is null
                    and 'repair_bills' = any (mb.purposes)) then
    raise exception 'mail gateway: mailbox is not read for repair bills' using errcode = '42501';
  end if;
  -- The content types and the 25 MB cap are the table's CHECKs, stated once there: a refusal is 23514.
  v_sha := encode(sha256(coalesce(p_bytes, ''::bytea)), 'hex');
  insert into public.mail_attachment_inbox
    (org_id, mailbox, internet_message_id, received_at, file_name, content_type, size_bytes, sha256, bytes)
  values
    (v_org, v_mailbox, p_internet_message_id, p_received_at, left(nullif(p_file_name, ''), 255), v_type, v_size, v_sha, p_bytes)
  on conflict (org_id, internet_message_id, sha256) do nothing;
  get diagnostics v_ins = row_count;
  return jsonb_build_object('sha256', v_sha, 'stored', v_ins = 1);
end $$;

-- ── 8. the admin's door ─────────────────────────────────────────────────────────────────────────
-- Add a mailbox, or change an added one's purposes or owner. Refuses (P0002) without the org's config row,
-- (22023) an actor who is not a member, an address that is not one, a domain outside mail_domains, purposes
-- that are empty or unknown, and broker_mail without an active member as owner. Returns the row.
create or replace function public.mail_gateway_set_mailbox(
  p_org uuid, p_actor uuid, p_mailbox text, p_purposes text[], p_owner uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c public.mail_gateway_config;
  v_mailbox text := lower(btrim(coalesce(p_mailbox, '')));
  v_purposes text[] := array(select distinct p from unnest(coalesce(p_purposes, '{}')) p order by p);
  v_prev public.mail_gateway_list;
  v_row public.mail_gateway_list;
begin
  select * into c from public.mail_gateway_config where org_id = p_org;
  if not found then raise exception 'mail reading: no mail gateway config for this org' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_actor) then
    raise exception 'mail reading: % is not a member of this org', p_actor using errcode = '22023';
  end if;
  if v_mailbox !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_mailbox) > 320 then
    raise exception 'mail reading: % is not an email address', v_mailbox using errcode = '22023';
  end if;
  if not split_part(v_mailbox, '@', 2) = any (select lower(d) from unnest(c.mail_domains) d) then
    raise exception 'mail reading: % is outside our mail domains', v_mailbox using errcode = '22023';
  end if;
  if cardinality(v_purposes) = 0 or not v_purposes <@ array['broker_mail', 'repair_bills']::text[] then
    raise exception 'mail reading: purposes must be broker_mail and/or repair_bills' using errcode = '22023';
  end if;
  if p_owner is not null and not exists (select 1 from public.memberships where org_id = p_org and user_id = p_owner and suspended_at is null) then
    raise exception 'mail reading: the owner % is not an active member of this org', p_owner using errcode = '22023';
  end if;
  if 'broker_mail' = any (v_purposes) and p_owner is null then
    raise exception 'mail reading: a broker_mail mailbox needs its owner' using errcode = '22023';
  end if;

  select * into v_prev from public.mail_gateway_list where org_id = p_org and mailbox = v_mailbox for update;
  if found and v_prev.kind = 'added' and v_prev.purposes = v_purposes and v_prev.owner_user_id is not distinct from p_owner then
    return to_jsonb(v_prev);
  end if;
  insert into public.mail_gateway_list as l (org_id, mailbox, kind, purposes, owner_user_id, updated_by, updated_at)
  values (p_org, v_mailbox, 'added', v_purposes, p_owner, p_actor, now())
  on conflict (org_id, mailbox) do update
     set kind = 'added', purposes = excluded.purposes, owner_user_id = excluded.owner_user_id,
         updated_by = excluded.updated_by, updated_at = now()
  returning * into v_row;
  insert into public.mail_gateway_list_events (org_id, mailbox, action, purposes, owner_user_id, actor_user_id)
  values (p_org, v_mailbox, case when v_prev.kind = 'added' then 'changed' else 'added' end, v_purposes, p_owner, p_actor);
  return to_jsonb(v_row);
end $$;

-- Remove any mailbox, derived or added (p_removed true), or take a removal back (false: the row goes, so a derived
-- mailbox is read again and an added one is no longer added). A no-op writes no event. Refusals as above.
create or replace function public.mail_gateway_remove_mailbox(p_org uuid, p_actor uuid, p_mailbox text, p_removed boolean)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_mailbox text := lower(btrim(coalesce(p_mailbox, '')));
  v_prev public.mail_gateway_list;
begin
  if not exists (select 1 from public.mail_gateway_config where org_id = p_org) then
    raise exception 'mail reading: no mail gateway config for this org' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_actor) then
    raise exception 'mail reading: % is not a member of this org', p_actor using errcode = '22023';
  end if;
  if v_mailbox !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_mailbox) > 320 then
    raise exception 'mail reading: % is not an email address', v_mailbox using errcode = '22023';
  end if;
  select * into v_prev from public.mail_gateway_list where org_id = p_org and mailbox = v_mailbox for update;
  if p_removed then
    if found and v_prev.kind = 'removed' then return; end if;
    insert into public.mail_gateway_list as l (org_id, mailbox, kind, purposes, owner_user_id, updated_by, updated_at)
    values (p_org, v_mailbox, 'removed', '{}', null, p_actor, now())
    on conflict (org_id, mailbox) do update
       set kind = 'removed', purposes = '{}', owner_user_id = null, updated_by = excluded.updated_by, updated_at = now();
    insert into public.mail_gateway_list_events (org_id, mailbox, action, actor_user_id)
    values (p_org, v_mailbox, 'removed', p_actor);
  else
    if not found or v_prev.kind <> 'removed' then return; end if;
    delete from public.mail_gateway_list where org_id = p_org and mailbox = v_mailbox;
    insert into public.mail_gateway_list_events (org_id, mailbox, action, actor_user_id)
    values (p_org, v_mailbox, 'restored', p_actor);
  end if;
end $$;

-- ── 9. grants ───────────────────────────────────────────────────────────────────────────────────
-- Nobody writes the list or its events except the two functions above (their owner); the inbox is written only by
-- the gateway's door, and read and purged by the API.
revoke insert, update, delete, truncate on public.mail_gateway_list from public, anon, authenticated, service_role;
revoke insert, update, delete, truncate on public.mail_gateway_list_events from public, anon, authenticated, service_role;
revoke insert, update, truncate on public.mail_attachment_inbox from public, anon, authenticated, service_role;

revoke all on function public.mailgw_mailbox_list(uuid) from public, anon, authenticated, service_role;
revoke all on function public.mailgw_record_attachment(uuid, text, text, timestamptz, text, text, bytea) from public, anon, authenticated, service_role;
revoke all on function public.mail_gateway_set_mailbox(uuid, uuid, text, text[], uuid) from public, anon, authenticated, service_role;
revoke all on function public.mail_gateway_remove_mailbox(uuid, uuid, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.guard_mail_gateway_list_events_append_only() from public, anon, authenticated, service_role;
grant execute on function public.mailgw_record_attachment(uuid, text, text, timestamptz, text, text, bytea) to mail_gateway;
-- The admin's list on Settings (RW-M2) shows the same list the gateway reads, through this one helper.
grant execute on function public.mailgw_mailbox_list(uuid) to service_role;
grant execute on function public.mail_gateway_set_mailbox(uuid, uuid, text, text[], uuid) to service_role;
grant execute on function public.mail_gateway_remove_mailbox(uuid, uuid, text, boolean) to service_role;

comment on function public.mailgw_record_attachment(uuid, text, text, timestamptz, text, text, bytea) is
  '0734 RW-M1 (Q-RW14 (a)): one PDF or image attachment of a repair_bills mailbox''s message into mail_attachment_inbox; SHA-256 computed here; the same (message, SHA-256) twice is a no-op. Executable only by mail_gateway.';
comment on function public.mailgw_mailbox_list(uuid) is
  '0734 RW-M1 (D-RW22): every mailbox the mail gateway reads — derived dispatchers (broker_mail) and admin-added mailboxes, minus removed ones — with owner and purposes. service_role (Settings) and the door functions.';
comment on function public.mail_gateway_set_mailbox(uuid, uuid, text, text[], uuid) is
  '0734 RW-M1 (D-RW22): the admin adds a mailbox to the mail gateway''s list, or changes an added one; audited in mail_gateway_list_events. service_role only, after the API''s admin check.';
comment on function public.mail_gateway_remove_mailbox(uuid, uuid, text, boolean) is
  '0734 RW-M1 (D-RW22): the admin removes any mailbox from the list, or takes the removal back; audited in mail_gateway_list_events. service_role only, after the API''s admin check.';
