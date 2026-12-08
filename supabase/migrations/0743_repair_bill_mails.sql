-- RW-B3a (REPAIR-WORKER-PLAN D-RW23, D-RW35, D-RW37): the record of every repair bill file that reached 360 by
-- mail, and what the bills worker made of it.
--
-- ── WHAT IS THE GAP ──────────────────────────────────────────────────────────────────────────────────
-- RW-M2's mover (`broker-mail/billInboxMover.ts`) hands each PDF or image of a `repair_bills` mailbox to document
-- intake, then calls lane B's opener with a `BillArrival` and DELETES the inbox row once the opener answers
-- `{ ok: true }`. After that delete, nothing but this table remembers that the file arrived. The mover's own rules
-- (RW-M2 log, "The opener contract") are what this table is built to:
--   1. the opener is idempotent on (orgId, internetMessageId, sha256), because a row whose purge failed is moved
--      again — hence `unique (org_id, internet_message_id, file_sha256)` and `record_repair_bill_mail` returning
--      the existing row with `created = false`;
--   2. `{ ok: true }` means the bill is durably the worker's — the row this function commits IS that durability.
--
-- ── WHY ITS OWN TABLE (0644's reasoning, applied again) ─────────────────────────────────────────────
-- `pilot_bill_mails` (0644) is the pattern: one work record per mail, keyed on its Message-ID (which survives a
-- move between folders, unlike Graph's id), with the file's SHA-256 so the same bytes forwarded by two people
-- settle as `duplicate` without becoming two bills. Two differences, both from the inbox it reads:
--   • one email can carry several bills (0738's inbox is unique per message × SHA-256), so the key is the pair,
--     not the Message-ID alone;
--   • the outcomes are the bills worker's (RW-B4), not a fuel statement's.
-- One table with Pilot's and the shop's meanings would have every reader filtering on a `kind`.
--
-- ── STATES ───────────────────────────────────────────────────────────────────────────────────────────
--   received    — recorded, the worker has not settled it (yet); `run_id` names its run once opened
--   failed      — the worker's run failed (a read, a database error); `error` says why; tried again
--   duplicate   — the same bytes were already recorded from another mail (`duplicate_of`); written ONLY at insert
--   drafted     — the worker drafted a 360 work order from it (`repair_work_order_id`, D-RW24)
--   attached    — the worker attached it to an approved 360 work order at or below its estimate (Q-RW13)
--   handed_off  — a person must place it (`hand_off_reason`): nothing open (D-RW37), a credit (Q-RW9), any
--                 non-exact match (RW-B2's ladder reasons)
-- `duplicate`, `drafted`, `attached` and `handed_off` are FINAL: the trigger refuses any later update, so an
-- outcome once settled is never rewritten (a corrected bill arrives as new bytes, a new row). Only `received` and
-- `failed` move, and the columns that say WHICH file this is (org, mailbox, message, SHA-256, document source,
-- `duplicate_of`, `first_seen_at`) never change.
--
-- ── FACTS THIS STANDS ON (origin/main, 2026-12-08) ──────────────────────────────────────────────────
--   • `document_sources` (0448) is append-only evidence, `RETENTION_FORBIDDEN`, and nothing deletes from it
--     (`scripts/table-modules.json` "document_sources"; no `.delete()` on it in apps/) — so the foreign key below
--     never blocks a purge. D-RW35's `readBillBytes(orgId, documentSourceId)` reads the bytes back through it.
--   • `ops_playbook_runs` (0691) is keyed with its partition column, so `run_id` has no foreign key, as 0737's
--     `drafted_by_run` has none for the same reason. Only the service role writes this table.
--   • `repair_work_orders` (0737) is a plain table: `repair_work_order_id` has a real foreign key.
--   • 0738's inbox caps a file at 25 MB and takes PDF + images; this table keeps no bytes, only the source id.
--
-- ⚠ DEPLOY WINDOW: a new table and a new function; nothing reads or writes them in this merge. RW-B3's opener
-- follows in a later one, after this migration is on staging. No client policies: deny-all to browsers on purpose;
-- the API reads and writes with the service role, and every call names the org.
--
-- Error codes: RB001 the document source is not this org's · RB002 a settled outcome cannot change · RB003 a
-- column naming the file cannot change · RB004 `duplicate` is written only at insert.
--
-- Rollback: `drop function public.record_repair_bill_mail(uuid, text, text, timestamptz, text, text, uuid);
-- drop table public.repair_bill_mails;`

create table if not exists public.repair_bill_mails (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.organizations(id) on delete cascade,
  mailbox               text not null check (mailbox = lower(mailbox) and length(mailbox) between 3 and 320),
  internet_message_id   text not null check (length(internet_message_id) between 1 and 998),
  received_at           timestamptz not null,
  file_name             text check (file_name is null or length(file_name) between 1 and 255),
  file_sha256           text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  document_source_id    uuid not null references public.document_sources(id),
  state                 text not null default 'received'
                          check (state in ('received', 'failed', 'duplicate', 'drafted', 'attached', 'handed_off')),
  duplicate_of          uuid references public.repair_bill_mails(id),
  run_id                uuid,
  repair_work_order_id  uuid references public.repair_work_orders(id),
  hand_off_reason       text check (hand_off_reason is null or length(btrim(hand_off_reason)) between 1 and 200),
  error                 text check (error is null or length(error) between 1 and 2000),
  attempts              integer not null default 0 check (attempts >= 0),
  first_seen_at         timestamptz not null default now(),
  last_tried_at         timestamptz,
  settled_at            timestamptz,
  unique (org_id, internet_message_id, file_sha256),
  constraint repair_bill_mails_duplicate_whole check ((state = 'duplicate') = (duplicate_of is not null)),
  constraint repair_bill_mails_not_own_duplicate check (duplicate_of is null or duplicate_of <> id),
  constraint repair_bill_mails_work_order_when_placed check (
    (state in ('drafted', 'attached')) = (repair_work_order_id is not null)
  ),
  constraint repair_bill_mails_reason_when_handed_off check ((state = 'handed_off') = (hand_off_reason is not null)),
  constraint repair_bill_mails_error_when_failed check (state <> 'failed' or error is not null),
  constraint repair_bill_mails_settled_when_final check (
    (state in ('duplicate', 'drafted', 'attached', 'handed_off')) = (settled_at is not null)
  )
);

-- The duplicate lookup (same bytes, any mail of the org) and the worker's sweep of what is still open.
create index if not exists repair_bill_mails_org_sha on public.repair_bill_mails (org_id, file_sha256, first_seen_at);
create index if not exists repair_bill_mails_org_open on public.repair_bill_mails (org_id, first_seen_at)
  where state in ('received', 'failed');

comment on table public.repair_bill_mails is
  '0743 RW-B3a (REPAIR-WORKER-PLAN D-RW23/D-RW35): each repair bill file that arrived by mail (one row per message × SHA-256), its document source, and what the bills worker made of it. A settled outcome is final. Service-role only.';

alter table public.repair_bill_mails enable row level security;

-- ── the guard: identity never changes, a settled outcome is final ───────────────────────────────────
create or replace function public.guard_repair_bill_mails()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.state in ('duplicate', 'drafted', 'attached', 'handed_off') then
    raise exception 'repair_bill_mails %: outcome % is settled and final', old.id, old.state using errcode = 'RB002';
  end if;
  if new.org_id is distinct from old.org_id
     or new.mailbox is distinct from old.mailbox
     or new.internet_message_id is distinct from old.internet_message_id
     or new.received_at is distinct from old.received_at
     or new.file_sha256 is distinct from old.file_sha256
     or new.document_source_id is distinct from old.document_source_id
     or new.duplicate_of is distinct from old.duplicate_of
     or new.first_seen_at is distinct from old.first_seen_at then
    raise exception 'repair_bill_mails %: the columns naming the file cannot change', old.id using errcode = 'RB003';
  end if;
  if new.state = 'duplicate' then
    raise exception 'repair_bill_mails %: duplicate is decided at insert, never later', old.id using errcode = 'RB004';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_repair_bill_mails_guard on public.repair_bill_mails;
create trigger trg_repair_bill_mails_guard before update on public.repair_bill_mails
  for each row execute function public.guard_repair_bill_mails();

-- ── the opener's one write: record a file, idempotently, deciding `duplicate` atomically ────────────
-- Returns the row for (org, message, SHA-256): the existing one (`created = false`) when the mover delivers the
-- same file again, else a new one — `duplicate` (pointing at the first row with these bytes) when another mail
-- already brought them, `received` otherwise. A transaction-scoped advisory lock on (org, SHA-256) makes two
-- arrivals of the same bytes decide in turn, so exactly one of them is `received`.
create or replace function public.record_repair_bill_mail(
  p_org uuid,
  p_mailbox text,
  p_internet_message_id text,
  p_received_at timestamptz,
  p_file_name text,
  p_file_sha256 text,
  p_document_source_id uuid
)
returns table (id uuid, state text, duplicate_of uuid, created boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.repair_bill_mails%rowtype;
  v_first uuid;
begin
  if not exists (select 1 from public.document_sources s where s.id = p_document_source_id and s.org_id = p_org) then
    raise exception 'not_found: document source % is not in organization %', p_document_source_id, p_org
      using errcode = 'RB001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('repair_bill_mails:' || p_org::text || ':' || p_file_sha256, 0));

  select * into v_row from public.repair_bill_mails m
   where m.org_id = p_org and m.internet_message_id = p_internet_message_id and m.file_sha256 = p_file_sha256;
  if found then
    return query select v_row.id, v_row.state, v_row.duplicate_of, false;
    return;
  end if;

  select m.id into v_first from public.repair_bill_mails m
   where m.org_id = p_org and m.file_sha256 = p_file_sha256 and m.state <> 'duplicate'
   order by m.first_seen_at, m.id
   limit 1;

  insert into public.repair_bill_mails as m (
    org_id, mailbox, internet_message_id, received_at, file_name, file_sha256, document_source_id,
    state, duplicate_of, settled_at
  ) values (
    p_org, lower(p_mailbox), p_internet_message_id, p_received_at, p_file_name, p_file_sha256, p_document_source_id,
    case when v_first is null then 'received' else 'duplicate' end,
    v_first,
    case when v_first is null then null else now() end
  )
  returning * into v_row;

  return query select v_row.id, v_row.state, v_row.duplicate_of, true;
end;
$$;

revoke all on function public.record_repair_bill_mail(uuid, text, text, timestamptz, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.record_repair_bill_mail(uuid, text, text, timestamptz, text, text, uuid)
  to service_role;
revoke all on function public.guard_repair_bill_mails() from public, anon, authenticated;
