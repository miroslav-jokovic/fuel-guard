-- RW-M audit fixes (REPAIR-WORKER-PLAN; lane M audit 2026-12-09 #2, #5, and fix (1)'s follow-up; MAIN's "RED
-- answers" Q1–Q3): a repair bill that cannot be read is given up on where a person can see it, never retried for
-- ever and never lost; a file the gateway can never store stops blocking its mailbox; and a dispatcher's own
-- mailbox can never be read for repair bills.
--
-- ── 1. A BILL ROW THAT KEEPS FAILING (audit #2, Q1) ─────────────────────────────────────────────────────────
-- The mover (`billInboxMover.ts`) takes the oldest rows of `mail_attachment_inbox` every two minutes. A row that
-- fails every time — bytes that do not match their size, a SHA-256 that differs, a refusal from the opener — used
-- to stay at the front for ever, and twenty of them blocked every newer bill. Now:
--   · `attempts` and `last_error` count and name each failure, and the mover takes the rows with the FEWEST
--     attempts first, then the oldest, so a failing row sinks behind new bills instead of standing in front;
--   · after N = 10 failures (about twenty minutes at the two-minute tick) `given_up_at` is set and the mover stops
--     taking the row. Settings › Mail reading lists it as "a bill that could not be read" with its mailbox,
--     received time, file name and reason in words (the reader ships in a later merge, lint:migration-ordering);
--   · nothing goes to Follow-ups: a row that never got through intake has no unit and no bill to act on yet
--     (lane B's `repair_bill` subject needs a `repair_bill_mails` id, which such a row does not have);
--   · the row is kept until step (4)'s audited 30-day purge — never deleted as a side effect.
-- One door counts a failure, `mail_attachment_inbox_note_failure`, so "N" is stated once, here, and a failure and
-- its count are one statement. Service-role only, and it names the org (the service role bypasses RLS).
--
-- ── 2. A FILE THE GATEWAY CAN NEVER STORE (fix (1)'s follow-up, Q2) ─────────────────────────────────────────
-- Since fix (1) (PR 3226), a bill whose store times out ends its page WITHOUT saving the cursor, so the page is
-- read again next minute: nothing is lost. But a file that ALWAYS times out would be read again every minute for
-- ever, and the mailbox's later mail would wait behind it — a livelock, not a loss. So the gateway reports each
-- timeout through `mailgw_note_attachment_skip`, which counts it in `mail_attachment_timeouts`. On the THIRD
-- timeout of the same attachment the door answers `skip: true`: the gateway passes that file and the page moves
-- on. The skipped file shows on Mail reading in the same "could not be read" list as §1. Graph's attachment id is
-- the key (the bytes never arrived, so there is no SHA-256). Granted to `mail_gateway` only; it refuses a mailbox
-- not read for repair bills exactly as `mailgw_record_attachment` does. `mailgw_attachment_stored` (skip
-- re-downloading files already stored) is NOT here: built only if a measured slow page needs it (MAIN, Q2).
--
-- ── 3. A DISPATCHER'S OWN ADDRESS IS NEVER READ FOR BILLS (audit #5, Q3) ────────────────────────────────────
-- D-BMR4 promises dispatchers that their attachments are never read, and 0738's comment says so — but the admin's
-- door let `repair_bills` be added on a dispatcher's own address (the 0738 matrix pinned it as allowed). Now
-- `mail_gateway_set_mailbox` refuses (22023) `repair_bills` on any address `mailgw_mailbox_roster` derives —
-- every active dispatcher, whatever reason they are or are not read for broker mail. Maintenance's mailbox is
-- never a dispatcher's, so nothing the plan needs is refused.
-- A row already carrying it is stripped by this migration (MAIN measured production read-only on 2026-12-09:
-- 0 such rows, so this is defence, not a repair). Each strip writes one `changed` event whose purposes are what
-- remains (`{}` when the added row is deleted because nothing remained — the address is then the dispatcher's
-- derived row again, read for broker mail only). The actor is NULL: no person did it, the migration did, and an
-- invented actor would be a false record. So `mail_gateway_list_events.actor_user_id` becomes nullable; the two
-- doors still require and write a member, so a NULL can only come from this migration.
--
-- ── 4. OLD CODE MEETS THIS SAFELY (docs/MIGRATION-DISCIPLINE.md §the-deploy-window) ─────────────────────────
--   · three new inbox columns with defaults true of every existing row; today's mover neither reads nor writes
--     them, so it behaves exactly as before until the code that uses them ships (next merge);
--   · a new table and two new functions that no deployed code calls;
--   · `mail_gateway_set_mailbox`: same signature, one more refusal; the API already turns a 22023 into the
--     door's own message on the page;
--   · `actor_user_id` loses NOT NULL; nothing reads it today (the list's events are written, not shown).

-- ── 1. inbox attempts ───────────────────────────────────────────────────────────────────────────────────────
alter table public.mail_attachment_inbox
  add column if not exists attempts    integer not null default 0 check (attempts >= 0),
  add column if not exists last_error  text check (length(last_error) <= 500),
  add column if not exists given_up_at timestamptz;
comment on column public.mail_attachment_inbox.attempts is
  '0770 (lane M audit #2): failed moves of this row. The mover takes the fewest attempts first, then the oldest. Written only by mail_attachment_inbox_note_failure.';
comment on column public.mail_attachment_inbox.last_error is
  '0770: the last failure''s reason, as the mover wrote it (≤ 500 characters). Shown on Settings › Mail reading for a row given up on.';
comment on column public.mail_attachment_inbox.given_up_at is
  '0770: set at the 10th failure; the mover no longer takes the row, and Mail reading lists it as a bill that could not be read. Kept until the audited 30-day purge.';
-- The mover's own order, over the rows it still takes.
create index if not exists mail_attachment_inbox_queue_idx
  on public.mail_attachment_inbox (org_id, attempts, recorded_at) where given_up_at is null;

create or replace function public.mail_attachment_inbox_note_failure(p_org uuid, p_id uuid, p_error text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  -- N (MAIN, "RED answers" Q1): ten failures, about twenty minutes at the mover's two-minute tick.
  c_give_up_after constant int := 10;
  v public.mail_attachment_inbox;
begin
  update public.mail_attachment_inbox
     set attempts = attempts + 1,
         last_error = left(coalesce(nullif(btrim(p_error), ''), 'unknown'), 500),
         given_up_at = case when given_up_at is null and attempts + 1 >= c_give_up_after then now() else given_up_at end
   where org_id = p_org and id = p_id
  returning * into v;
  if not found then return null; end if;
  return jsonb_build_object('attempts', v.attempts, 'given_up', v.given_up_at is not null);
end $$;
comment on function public.mail_attachment_inbox_note_failure(uuid, uuid, text) is
  '0770 (lane M audit #2): count one failed move of an inbox row, with its reason; the 10th sets given_up_at. Null when the row is not this org''s or is gone. Service role only.';

-- ── 2. gateway timeouts and the skip ────────────────────────────────────────────────────────────────────────
create table if not exists public.mail_attachment_timeouts (
  org_id               uuid not null references public.organizations(id) on delete cascade,
  mailbox              text not null check (mailbox = lower(mailbox) and length(mailbox) <= 320),
  internet_message_id  text not null check (length(internet_message_id) between 1 and 998),
  attachment_id        text not null check (length(attachment_id) between 1 and 1024),
  received_at          timestamptz not null,
  file_name            text check (length(file_name) <= 255),
  timeouts             integer not null default 1 check (timeouts >= 1),
  first_at             timestamptz not null default now(),
  last_at              timestamptz not null default now(),
  skipped_at           timestamptz,
  primary key (org_id, mailbox, internet_message_id, attachment_id)
);
alter table public.mail_attachment_timeouts enable row level security;
comment on table public.mail_attachment_timeouts is
  '0770 (lane M, MAIN Q2): repair-bill attachments whose store timed out at the mail gateway, counted per Graph attachment id. At the 3rd timeout skipped_at is set and the gateway passes the file, so its page moves on; Mail reading lists it as a bill that could not be read. Written only by mailgw_note_attachment_skip. Service-role reads.';

create or replace function public.mailgw_note_attachment_skip(
  p_cycle uuid, p_mailbox text, p_internet_message_id text, p_attachment_id text,
  p_received_at timestamptz, p_file_name text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  -- MAIN, "RED answers" Q2: skip after three timeouts of the same file.
  c_skip_after constant int := 3;
  v_org uuid := public.mailgw_require_lease(p_cycle);
  v_mailbox text := lower(p_mailbox);
  v public.mail_attachment_timeouts;
begin
  if not exists (select 1 from public.mail_gateway_mailboxes mb
                  where mb.org_id = v_org and mb.mailbox = v_mailbox and mb.unlinked_at is null
                    and 'repair_bills' = any (mb.purposes)) then
    raise exception 'mail gateway: mailbox is not read for repair bills' using errcode = '42501';
  end if;
  insert into public.mail_attachment_timeouts as t
    (org_id, mailbox, internet_message_id, attachment_id, received_at, file_name)
  values (v_org, v_mailbox, p_internet_message_id, p_attachment_id, p_received_at, left(nullif(p_file_name, ''), 255))
  on conflict (org_id, mailbox, internet_message_id, attachment_id) do update
     set timeouts = t.timeouts + 1, last_at = now(),
         skipped_at = case when t.skipped_at is null and t.timeouts + 1 >= c_skip_after then now() else t.skipped_at end
  returning * into v;
  return jsonb_build_object('timeouts', v.timeouts, 'skip', v.skipped_at is not null);
end $$;
comment on function public.mailgw_note_attachment_skip(uuid, text, text, text, timestamptz, text) is
  '0770 (lane M, MAIN Q2): the gateway reports one timed-out store of a repair-bill attachment; answers {timeouts, skip}. skip is true from the 3rd timeout on: pass the file and let the page move on. Executable only by mail_gateway.';

-- ── 3. no repair_bills on a dispatcher's address ───────────────────────────────────────────────────────────
alter table public.mail_gateway_list_events alter column actor_user_id drop not null;
comment on column public.mail_gateway_list_events.actor_user_id is
  '0738: the member who changed the list. NULL only for 0770''s defensive strip of repair_bills from a dispatcher''s address — an act of the migration, not of a person; the two doors always write a member.';

-- 0738's body; the one change is the refusal after the owner checks.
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
  -- 0770 (audit #5, Q3): a dispatcher's attachments are never read (D-BMR4, D-RW23).
  if 'repair_bills' = any (v_purposes)
     and exists (select 1 from public.mailgw_mailbox_roster(p_org) r where r.email = v_mailbox) then
    raise exception 'mail reading: % is a dispatcher''s own mailbox, which is never read for repair bills', v_mailbox using errcode = '22023';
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

-- The defensive strip (§3): every added row carrying repair_bills on an address its org's roster derives.
do $$
declare
  r record;
  v_left text[];
begin
  for r in
    select l.org_id, l.mailbox, l.purposes, l.owner_user_id
      from public.mail_gateway_list l
     where l.kind = 'added' and 'repair_bills' = any (l.purposes)
       and exists (select 1 from public.mailgw_mailbox_roster(l.org_id) ro where ro.email = l.mailbox)
  loop
    v_left := array_remove(r.purposes, 'repair_bills');
    if cardinality(v_left) = 0 then
      delete from public.mail_gateway_list where org_id = r.org_id and mailbox = r.mailbox;
    else
      update public.mail_gateway_list set purposes = v_left, updated_at = now() where org_id = r.org_id and mailbox = r.mailbox;
    end if;
    insert into public.mail_gateway_list_events (org_id, mailbox, action, purposes, owner_user_id, actor_user_id)
    values (r.org_id, r.mailbox, 'changed', v_left, case when cardinality(v_left) = 0 then null else r.owner_user_id end, null);
  end loop;
end $$;

-- ── 4. grants ───────────────────────────────────────────────────────────────────────────────────────────────
-- Table grants are the platform's (0413); RLS with no policy refuses every client. The functions are the doors.
revoke all on function public.mail_attachment_inbox_note_failure(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.mailgw_note_attachment_skip(uuid, text, text, text, timestamptz, text) from public, anon, authenticated, service_role;
grant execute on function public.mail_attachment_inbox_note_failure(uuid, uuid, text) to service_role;
grant execute on function public.mailgw_note_attachment_skip(uuid, text, text, text, timestamptz, text) to mail_gateway;
