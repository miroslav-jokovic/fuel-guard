-- RW-B5a (REPAIR-WORKER-PLAN; lane B audit finding B#2, MAIN ruling 2026-12-09, migration 0761 reserved for lane B): a
-- mailed file that document intake REFUSES is recorded in the bills ledger and goes to a person, instead of being
-- retried in the mail inbox for ever.
--
-- ── WHAT IS THE GAP ──────────────────────────────────────────────────────────────────────────────────
-- 0743 made `document_source_id` NOT NULL: a ledger row exists only once intake has written the file's source. When
-- intake refuses the file (too small, over the page cap, not a PDF or image, an encrypted PDF — `INTAKE_REFUSALS`),
-- it writes NO source (`runIntake` returns `refused` and the job ends `done`). The opener then answers
-- `intake_pending` on every pass, the mover keeps the inbox row and re-runs intake every two minutes, and the log
-- filters that word out. The mover takes the 20 oldest rows, so 20 refused files (a signature logo in every mail)
-- stop every bill behind them. Measured on the RW-B0 corpus: 3 of 304 bills would be refused (RW-B1 log).
--
-- ── WHAT ─────────────────────────────────────────────────────────────────────────────────────────────
-- `intake_refusal` — intake's refusal code (`INTAKE_REFUSALS` keys), set at insert and never changed — and a row
-- carries EITHER a document source OR a refusal, never both, never neither. Such a row starts `received` like any
-- other: the `repair_bills` worker's run sees the refusal, opens the case (in `on`; Shadow only records it, D-RW62)
-- and settles it `handed_off` with reason `intake_refused` from its own record — the one path every hand-off takes,
-- so Shadow writes nothing here either. A refused row may only end `handed_off` for that reason (or be a
-- `duplicate` of an earlier one).
--
-- ⚖ This is MAIN's ruling ("document_source_id null only when handed_off + intake_refused") with one step added: the
-- row is `received` (or `failed`) until its run hands it off, because a row inserted already settled would never be
-- swept and no person would hear of it. The CHECKs below bind the null source to the refusal at every state.
--
-- `record_refused_repair_bill_mail` is the opener's second write, the refused twin of 0743's
-- `record_repair_bill_mail`: the same idempotency on (org, message, SHA-256) and the same advisory lock on
-- (org, SHA-256), so the same logo in fifty mails is one row for a person and forty-nine `duplicate`s.
--
-- ⚠ DEPLOY WINDOW: a column, a dropped NOT NULL, two CHECKs every existing row satisfies (each has a source and no
-- refusal), a replaced guard and a new function. Nothing reads or writes `intake_refusal` in this merge; the
-- opener and the worker follow in a later one, after this is on staging (lint:migration-ordering).
--
-- Error codes (0743's, plus none new): RB002 settled · RB003 a column naming the file cannot change (now including
-- `intake_refusal`) · RB004 duplicate only at insert.
--
-- Rollback (only while no refused row exists): `drop function public.record_refused_repair_bill_mail(uuid, text, text,
-- timestamptz, text, text, text); alter table public.repair_bill_mails drop constraint
-- repair_bill_mails_source_or_refusal, drop constraint repair_bill_mails_refused_outcome, drop column intake_refusal,
-- alter column document_source_id set not null;` and 0743's guard function.

alter table public.repair_bill_mails
  add column if not exists intake_refusal text check (intake_refusal is null or intake_refusal ~ '^[a-z_]{1,60}$');

alter table public.repair_bill_mails alter column document_source_id drop not null;

alter table public.repair_bill_mails drop constraint if exists repair_bill_mails_source_or_refusal;
alter table public.repair_bill_mails add constraint repair_bill_mails_source_or_refusal
  check ((document_source_id is null) = (intake_refusal is not null));

alter table public.repair_bill_mails drop constraint if exists repair_bill_mails_refused_outcome;
alter table public.repair_bill_mails add constraint repair_bill_mails_refused_outcome
  check (
    intake_refusal is null
    or state in ('received', 'failed', 'duplicate')
    or (state = 'handed_off' and hand_off_reason = 'intake_refused')
  );

comment on column public.repair_bill_mails.intake_refusal is
  '0761 (lane B audit B#2): document intake''s refusal code for a file it would not read (INTAKE_REFUSALS keys); set exactly when document_source_id is null, at insert, never changed. The row ends handed_off with reason intake_refused (or is a duplicate).';

-- ── the guard: 0743's, with the refusal among the columns that name the file ────────────────────────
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
     or new.intake_refusal is distinct from old.intake_refusal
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

revoke all on function public.guard_repair_bill_mails() from public, anon, authenticated;

-- ── the opener's write for a refused file: 0743's record function without a source ───────────────────
create or replace function public.record_refused_repair_bill_mail(
  p_org uuid,
  p_mailbox text,
  p_internet_message_id text,
  p_received_at timestamptz,
  p_file_name text,
  p_file_sha256 text,
  p_intake_refusal text
)
returns table (id uuid, state text, duplicate_of uuid, created boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.repair_bill_mails%rowtype;
  v_first uuid;
begin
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
    org_id, mailbox, internet_message_id, received_at, file_name, file_sha256, document_source_id, intake_refusal,
    state, duplicate_of, settled_at
  ) values (
    p_org, lower(p_mailbox), p_internet_message_id, p_received_at, p_file_name, p_file_sha256, null, p_intake_refusal,
    case when v_first is null then 'received' else 'duplicate' end,
    v_first,
    case when v_first is null then null else now() end
  )
  returning * into v_row;

  return query select v_row.id, v_row.state, v_row.duplicate_of, true;
end;
$$;

revoke all on function public.record_refused_repair_bill_mail(uuid, text, text, timestamptz, text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_refused_repair_bill_mail(uuid, text, text, timestamptz, text, text, text)
  to service_role;
