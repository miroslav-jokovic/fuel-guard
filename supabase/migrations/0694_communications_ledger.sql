-- ORC-M1 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC17): the communication ledger — one row per message to or
-- from a person outside the office user's screen, on any channel, and the append-only facts about it.
--
-- ── The gap ─────────────────────────────────────────────────────────────────────────────────────────
-- "What did we tell driver 4411 this week, and did they read it?" is today five queries against five
-- transports, each with its own words for "sent": `sms_outbox` (0376), `idle_texts` (0677),
-- `notification_events` (pruned — 0432 keeps only the dedupe keys), alert deliveries (0598), and Brevo's
-- own log, which we cannot query at all. The orchestrator adds a sixth (Samsara app messages, ORC-M2),
-- and its playbooks must answer "was the driver told, and did it land?" before they escalate (D-ORC22).
-- The transports keep their role; each send ALSO writes one row here through `recordCommunication()`
-- (apps/api/src/modules/messaging/communications.ts), so the history is one query (ORC-M3).
--
-- ── Shape, and what was rejected ───────────────────────────────────────────────────────────────────
-- · Two tables: `communications` (the message, written once) and `communication_events` (queued · sent ·
--   delivered · read · failed · replied · opted_out). Status is NOT a column: it is derived from the
--   events (`communicationStatus`, packages/shared/src/communicationsContract.ts), the D-ORC9 rule for
--   case colour. A stored status is a second truth that drifts from the receipts under it.
-- · Both append-only and in RETENTION_FORBIDDEN (D-ORC17: evidence). The rendered text is what the
--   person was sent; a template edit must never rewrite it.
-- · Rejected: one wide table with `read_at`/`replied_at` columns. Samsara reports `isRead` by polling
--   (D-ORC15), Telnyx by webhook, both retried and out of order — every column would need an UPDATE, and
--   an UPDATE on evidence is what this table exists to refuse.
-- · `driver_id` has a real foreign key (composite, so it stays inside the carrier). Applicants are
--   `drivers` rows, so the applicant purge removes their messages with them (§6 below), and the roster
--   merge moves them to the surviving record (the guard lets `driver_id` change and nothing else;
--   `modules/roster/mergeDriver.ts` lists the move). Rejected: an un-keyed driver id — a purged
--   applicant's phone number and texts would outlive the purge that exists to remove them (Q-AW40).
-- · Vehicle, case, run and action ids are polymorphic or point at partitioned tables (ORC-K2's runs and
--   actions are partitioned by month; a foreign key cannot reach them), so they are plain uuids, like
--   `follow_ups`' subjects.
-- · Events are partitioned by month on `recorded_at` from birth (Q-ORC1: the `ops` exception's
--   condition, applied to this lane's growing table; PH-28). `recorded_at` — not the provider's
--   `occurred_at` — because a late receipt must land in the open month, never in a closed one. Children
--   follow the ONE naming rule (`scripts/lib/partitions.mjs`, 0691's amendment): `_default` plus
--   `_yYYYYmMM` months, created by `communication_events_ensure_partitions()` — this table's own call,
--   as 0691's log asks of every partitioned table — at least one month ahead, run here once and daily by
--   the Samsara messages tier (ORC-M2). `partition_health()` (0691) already pages on a non-empty
--   `_default`, for this table too.
-- · An event's idempotency (`event_key`) is enforced in `record_communication_event`, under an advisory
--   lock per message: a unique index on a partitioned table must include the partition key, which would
--   make `(communication_id, event_key)` unique per month only. The function is the one writer
--   (`scripts/table-writers.json`).
--
-- cross-module-waiver: §6 re-issues recruiting's `purge_applicant` whole (0553's body, two deletes
-- added) — the established cost of a new drivers(id) reference (0535, 0538, 0539, 0545, 0553 did the
-- same). The communications tables themselves are the messaging module's (D-ORC17).
-- raw-access-waiver: `purge_applicant` copied whole from 0553.

-- ── 1. the message ──────────────────────────────────────────────────────────────────────────────────
create table if not exists public.communications (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references public.organizations(id) on delete cascade,
  channel              text not null check (channel in ('samsara_app', 'sms', 'push', 'email', 'call')),
  direction            text not null check (direction in ('outbound', 'inbound')),
  counterpart_kind     text not null check (counterpart_kind in ('driver', 'user', 'alert_contact', 'lead', 'address')),
  counterpart_id       uuid,
  counterpart_address  text check (counterpart_address is null or length(btrim(counterpart_address)) between 1 and 320),
  driver_id            uuid,
  vehicle_id           uuid,
  case_id              uuid,
  run_id               uuid,
  action_id            uuid,
  template_key         text check (template_key is null or length(btrim(template_key)) between 1 and 120),
  template_version     integer check (template_version is null or template_version >= 1),
  subject              text check (subject is null or length(subject) <= 300),
  body                 text not null check (length(body) <= 20000),
  provider             text check (provider is null or length(btrim(provider)) between 1 and 40),
  provider_message_id  text check (provider_message_id is null or length(provider_message_id) <= 200),
  dedup_key            text not null check (dedup_key ~ '^[a-z][a-z0-9_]*:[A-Za-z0-9:._-]{1,200}$'),
  author_kind          text not null check (author_kind in ('user', 'policy', 'system', 'counterpart')),
  author_ref           text check (author_ref is null or length(btrim(author_ref)) between 1 and 120),
  in_reply_to          uuid,
  occurred_at          timestamptz not null default now(),
  created_at           timestamptz not null default now(),
  -- A driver counterpart IS `driver_id` (one column, so the merge moves one column); every other kind
  -- but `address` names its row in `counterpart_id`; `address` names a bare phone or e-mail.
  constraint communications_counterpart check (
    case counterpart_kind
      when 'driver'  then driver_id is not null and counterpart_id is null
      when 'address' then counterpart_id is null and counterpart_address is not null
      else counterpart_id is not null
    end),
  constraint communications_template check (template_version is null or template_key is not null),
  unique (org_id, id),
  unique (org_id, dedup_key),
  foreign key (org_id, driver_id) references public.drivers (org_id, id) on delete restrict,
  foreign key (org_id, in_reply_to) references public.communications (org_id, id) on delete restrict
);
alter table public.communications enable row level security;

create index if not exists ix_communications_driver on public.communications (org_id, driver_id, occurred_at desc) where driver_id is not null;
create index if not exists ix_communications_case on public.communications (org_id, case_id) where case_id is not null;
create index if not exists ix_communications_run on public.communications (org_id, run_id) where run_id is not null;
create index if not exists ix_communications_provider_id on public.communications (org_id, provider, provider_message_id) where provider_message_id is not null;
create index if not exists ix_communications_counterpart on public.communications (org_id, counterpart_kind, counterpart_id) where counterpart_id is not null;

-- ── 2. the facts about it (append-only, partitioned by month) ───────────────────────────────────────
create table if not exists public.communication_events (
  id                uuid not null default gen_random_uuid(),
  org_id            uuid not null,
  communication_id  uuid not null,
  kind              text not null check (kind in ('queued', 'sent', 'delivered', 'read', 'failed', 'replied', 'opted_out')),
  occurred_at       timestamptz not null,
  recorded_at       timestamptz not null default now(),
  event_key         text not null check (length(btrim(event_key)) between 1 and 200),
  provider_status   text check (provider_status is null or length(provider_status) <= 200),
  detail            jsonb,
  primary key (id, recorded_at),
  foreign key (org_id, communication_id) references public.communications (org_id, id) on delete restrict
) partition by range (recorded_at);
alter table public.communication_events enable row level security;
create index if not exists ix_communication_events_message on public.communication_events (communication_id, recorded_at);

-- Creates this table's DEFAULT and the UTC months from p_from's month through p_months_ahead after it.
-- Idempotent; returns what it created. 0691's `ops_ensure_partitions` body for one table: same names, same
-- "at least one month ahead", same refusal when the DEFAULT already holds a month's rows.
create or replace function public.communication_events_ensure_partitions(
  p_from date default (now() at time zone 'utc')::date, p_months_ahead integer default 2)
returns setof text
language plpgsql security definer set search_path = '' as $$
declare
  v_month date;
  v_name text;
begin
  if p_months_ahead < 1 or p_months_ahead > 24 then
    raise exception 'p_months_ahead must be 1..24' using errcode = '22023';
  end if;
  v_name := 'communication_events_default';
  if to_regclass(format('%I.%I', 'public', v_name)) is null then
    execute format('create table %I.%I partition of %I.%I default', 'public', v_name, 'public', 'communication_events');
    execute format('alter table %I.%I enable row level security', 'public', v_name);
    return next v_name;
  end if;
  for i in 0..p_months_ahead loop
    v_month := (date_trunc('month', p_from) + make_interval(months => i))::date;
    v_name := 'communication_events_y' || to_char(v_month, 'YYYY') || 'm' || to_char(v_month, 'MM');
    if to_regclass(format('%I.%I', 'public', v_name)) is null then
      execute format(
        'create table %I.%I partition of %I.%I for values from (%L) to (%L)',
        'public', v_name, 'public', 'communication_events',
        v_month::timestamp at time zone 'utc', (v_month + interval '1 month')::timestamp at time zone 'utc'
      );
      execute format('alter table %I.%I enable row level security', 'public', v_name);
      return next v_name;
    end if;
  end loop;
end;
$$;
revoke all on function public.communication_events_ensure_partitions(date, integer) from public, anon, authenticated;
comment on function public.communication_events_ensure_partitions(date, integer) is
  'ORC-M1: creates communication_events_default and the UTC month partitions from p_from through p_months_ahead (>= 1) after it, named by scripts/lib/partitions.mjs''s rule. Idempotent. Called by 0694 and daily by the Samsara messages tier.';
select public.communication_events_ensure_partitions();

-- ── 3. append-only guards (the roster merge and the applicant purge excepted) ───────────────────────
create or replace function public.guard_communications()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if public.purging_applicant(coalesce(old.driver_id, (
         select lc.driver_id from public.lead_conversions lc
          where old.counterpart_kind = 'lead' and lc.org_id = old.org_id and lc.lead_id = old.counterpart_id
          limit 1))) then
      return old;
    end if;
    raise exception 'communications are never deleted' using errcode = 'CM011';
  end if;
  -- The roster merge moves a message to the surviving driver; nothing else about it ever changes. The
  -- composite foreign key keeps the new driver inside the carrier.
  if (to_jsonb(new) - 'driver_id') is distinct from (to_jsonb(old) - 'driver_id')
     or old.driver_id is null then
    raise exception 'communications are never edited' using errcode = 'CM010';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_communications on public.communications;
create trigger trg_guard_communications before update or delete on public.communications
  for each row execute function public.guard_communications();

create or replace function public.guard_communication_events()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and exists (
       select 1 from public.communications c
        where c.id = old.communication_id
          and public.purging_applicant(coalesce(c.driver_id, (
                select lc.driver_id from public.lead_conversions lc
                 where c.counterpart_kind = 'lead' and lc.org_id = c.org_id and lc.lead_id = c.counterpart_id
                 limit 1)))) then
    return old;
  end if;
  raise exception 'communication events are never edited or deleted' using errcode = 'CM012';
end;
$$;
drop trigger if exists trg_guard_communication_events on public.communication_events;
create trigger trg_guard_communication_events before update or delete on public.communication_events
  for each row execute function public.guard_communication_events();

-- ── 4. the writers ──────────────────────────────────────────────────────────────────────────────────
-- One message and its first fact in one transaction, idempotent on (org, dedup_key): a retried send
-- returns the first row's id and writes nothing. A link to another carrier's message is refused.
create or replace function public.record_communication(
  p_org uuid, p_channel text, p_direction text, p_counterpart_kind text, p_counterpart_id uuid,
  p_counterpart_address text, p_driver_id uuid, p_vehicle_id uuid, p_case_id uuid, p_run_id uuid,
  p_action_id uuid, p_template_key text, p_template_version integer, p_subject text, p_body text,
  p_provider text, p_provider_message_id text, p_dedup_key text, p_author_kind text, p_author_ref text,
  p_first_event text, p_occurred_at timestamptz, p_in_reply_to uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_at timestamptz := coalesce(p_occurred_at, now());
begin
  if p_direction = 'outbound' and p_first_event = 'replied' then
    raise exception 'an outbound message cannot be born replied' using errcode = 'CM021';
  end if;
  insert into public.communications (
    org_id, channel, direction, counterpart_kind, counterpart_id, counterpart_address, driver_id,
    vehicle_id, case_id, run_id, action_id, template_key, template_version, subject, body, provider,
    provider_message_id, dedup_key, author_kind, author_ref, in_reply_to, occurred_at)
  values (
    p_org, p_channel, p_direction, p_counterpart_kind, p_counterpart_id, p_counterpart_address, p_driver_id,
    p_vehicle_id, p_case_id, p_run_id, p_action_id, p_template_key, p_template_version, p_subject, p_body,
    p_provider, p_provider_message_id, p_dedup_key, p_author_kind, p_author_ref, p_in_reply_to, v_at)
  on conflict (org_id, dedup_key) do nothing
  returning id into v_id;

  if v_id is null then
    select c.id into v_id from public.communications c where c.org_id = p_org and c.dedup_key = p_dedup_key;
    return v_id;
  end if;

  insert into public.communication_events (org_id, communication_id, kind, occurred_at, event_key)
  values (p_org, v_id, p_first_event, v_at, 'first:' || p_first_event);
  return v_id;
end;
$$;

-- One later fact, recorded once per (message, event_key). Returns null for a repeat — the Samsara
-- poller sees the same `isRead` every two minutes and must not write it every two minutes. The lock is
-- per message and transaction-local; the unique index this would otherwise be cannot span partitions.
create or replace function public.record_communication_event(
  p_org uuid, p_communication uuid, p_kind text, p_occurred_at timestamptz, p_event_key text,
  p_provider_status text, p_detail jsonb)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from public.communications c where c.id = p_communication and c.org_id = p_org) then
    raise exception 'communication % not found in org %', p_communication, p_org using errcode = 'CM020';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_communication::text, 7317));
  if exists (select 1 from public.communication_events e
              where e.communication_id = p_communication and e.event_key = p_event_key) then
    return null;
  end if;
  insert into public.communication_events (org_id, communication_id, kind, occurred_at, event_key, provider_status, detail)
  values (p_org, p_communication, p_kind, coalesce(p_occurred_at, now()), p_event_key, p_provider_status, p_detail)
  returning id into v_id;
  return v_id;
end;
$$;

-- ── 5. comments, grants ─────────────────────────────────────────────────────────────────────────────
comment on table public.communications is
  'ORC-M1, D-ORC17: one row per message to or from a person outside the office screen, any channel. Append-only (CM010/CM011) except the roster merge''s driver_id and purge_applicant; RETENTION_FORBIDDEN. Status is derived from communication_events, never stored. Written only by record_communication(). Service-role only.';
comment on table public.communication_events is
  'ORC-M1, D-ORC17: append-only facts about a communication (queued, sent, delivered, read, failed, replied, opted_out). Partitioned by month on recorded_at; RETENTION_FORBIDDEN. Written only by record_communication_event(), which records each (communication, event_key) once. Service-role only.';
comment on function public.record_communication(uuid, text, text, text, uuid, text, uuid, uuid, uuid, uuid, uuid, text, integer, text, text, text, text, text, text, text, text, timestamptz, uuid) is
  'ORC-M1: writes a communication and its first event in one transaction; idempotent on (org_id, dedup_key) — a repeat returns the first id and writes nothing.';
comment on function public.record_communication_event(uuid, uuid, text, timestamptz, text, text, jsonb) is
  'ORC-M1: records one fact about a communication once per (communication, event_key); null for a repeat. CM020 when the message is not this org''s.';

revoke all on function public.guard_communications() from public, anon, authenticated;
revoke all on function public.guard_communication_events() from public, anon, authenticated;
revoke all on function public.record_communication(uuid, text, text, text, uuid, text, uuid, uuid, uuid, uuid, uuid, text, integer, text, text, text, text, text, text, text, text, timestamptz, uuid) from public, anon, authenticated;
revoke all on function public.record_communication_event(uuid, uuid, text, timestamptz, text, text, jsonb) from public, anon, authenticated;

-- ── 6. the applicant purge removes their messages ───────────────────────────────────────────────────
-- 0553's body with `communications` added to PA011's owned list, and the applicant's messages deleted
-- with them: the events first (on delete restrict to their message), then the messages — both those
-- that name the applicant and those that name a lead the applicant came from (a lead counterpart has no
-- foreign key; its messages would otherwise outlive the lead the purge removes).
create or replace function public.purge_applicant(p_org uuid, p_driver uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- The tables this function deletes from BY `driver_id`. Every other table referencing drivers(id)
  -- must be empty for this driver, or the purge refuses (PA011). `sms_suppressions` is here only so
  -- that its SET NULL is allowed to happen: the row is kept (see the header).
  v_owned constant text[] := array[
    'application_invitations', 'driver_applications', 'driver_authorizations', 'esign_consents',
    'application_drafts', 'application_captures', 'driver_employment_history', 'employer_inquiries',
    'psp_requests', 'qualification_records', 'applicant_dispositions', 'sms_consents', 'sms_outbox',
    'sms_suppressions', 'applicant_notes', 'driver_employment_gaps', 'orientation_video_attestations',
    'orientation_video_opens', 'hiring_carrier_step_records', 'lead_conversions', 'communications'];
  v_driver record;
  v_invitations uuid[];
  v_leads uuid[];
  v_fk record;
  v_found boolean;
  v_counts jsonb := '{}'::jsonb;
  v_storage jsonb;
  v_n bigint;
begin
  if p_org is null or p_driver is null or p_actor is null then
    raise exception 'purge_applicant: org, driver and actor are all required' using errcode = 'PA020';
  end if;

  -- Admin only (the ruling). The api checks it first; this is the same fact read again at the one
  -- place an irreversible act happens, because the service role bypasses everything else.
  if not exists (select 1 from public.memberships m
                  where m.org_id = p_org and m.user_id = p_actor and m.role = 'admin') then
    raise exception 'purge_applicant_not_admin: only an admin of the carrier may delete an applicant'
      using errcode = 'PA030';
  end if;

  -- Locked, so a hire racing this purge waits for it and then finds no row, rather than the purge
  -- deleting somebody hired a millisecond earlier.
  select d.id, d.status, d.hire_date, d.termination_date, d.user_id, d.mcleod_driver_id,
         d.samsara_driver_id, d.efs_driver_id, d.photo_path, d.created_at
    into v_driver
    from public.drivers d
   where d.id = p_driver and d.org_id = p_org
     for update;
  if not found then
    -- Cross-org lands here too, deliberately in the same words: another carrier's driver id is
    -- indistinguishable from no driver at all.
    raise exception 'purge_applicant_not_found: driver % not found in org %', p_driver, p_org
      using errcode = 'PA020';
  end if;

  if v_driver.status <> 'applicant'
     or v_driver.hire_date is not null
     or v_driver.termination_date is not null
     or exists (select 1 from public.audit_logs a
                 where a.org_id = p_org
                   and a.created_at >= v_driver.created_at
                   and a.action = 'compliance.applicant_hired'
                   and a.entity_id = p_driver)
  then
    raise exception 'purge_applicant_was_hired: driver % was hired; a qualification file is kept for the length of employment plus three years (§391.51)', p_driver
      using errcode = 'PA010';
  end if;

  if v_driver.user_id is not null or v_driver.mcleod_driver_id is not null
     or v_driver.samsara_driver_id is not null or v_driver.efs_driver_id is not null then
    raise exception 'purge_applicant_linked: driver % has a driver-app account or a McLeod, Samsara or EFS id', p_driver
      using errcode = 'PA012';
  end if;

  for v_fk in
    -- By name and schema, not `regclass::text`: under this function's empty search_path that text is
    -- schema-qualified and would never equal a name in v_owned.
    select n.nspname as nsp, r.relname as tbl, a.attname as col
      from pg_catalog.pg_constraint c
      join pg_catalog.pg_class r on r.oid = c.conrelid
      join pg_catalog.pg_namespace n on n.oid = r.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
     where c.contype = 'f' and c.confrelid = 'public.drivers'::regclass
     order by 2, 3
  loop
    continue when v_fk.nsp = 'public' and v_fk.tbl = any (v_owned);
    execute format('select exists (select 1 from %I.%I where %I = $1)', v_fk.nsp, v_fk.tbl, v_fk.col)
      into v_found using p_driver;
    if v_found then
      raise exception 'purge_applicant_has_records: driver % has rows in %.%.%, which an applicant''s purge does not own', p_driver, v_fk.nsp, v_fk.tbl, v_fk.col
        using errcode = 'PA011';
    end if;
  end loop;
  if exists (select 1 from public.dq_exports x where x.org_id = p_org and p_driver = any (x.driver_ids)) then
    raise exception 'purge_applicant_has_records: driver % is named in a DQ export', p_driver
      using errcode = 'PA011';
  end if;

  select coalesce(array_agg(i.id), '{}') into v_invitations
    from public.application_invitations i
   where i.driver_id = p_driver and i.org_id = p_org;

  -- Read before the rows go: the paths are the only way P2 can find the objects afterwards.
  select jsonb_build_object(
    'documents', coalesce((select jsonb_agg(x.storage_path order by x.storage_path) from public.documents x
                            where x.org_id = p_org and x.subject_type = 'driver' and x.subject_id = p_driver
                              and x.storage_path is not null), '[]'::jsonb),
    'application_captures', coalesce((select jsonb_agg(x.storage_path order by x.storage_path) from public.application_captures x
                            where x.driver_id = p_driver and x.storage_path is not null), '[]'::jsonb),
    'signature_adoptions', coalesce((select jsonb_agg(x.storage_path order by x.storage_path) from public.signature_adoptions x
                            where x.invitation_id = any (v_invitations) and x.storage_path is not null), '[]'::jsonb),
    'drivers', case when v_driver.photo_path is null then '[]'::jsonb else jsonb_build_array(v_driver.photo_path) end)
    into v_storage;

  perform set_config('fuelguard.purging_applicant', p_driver::text, true);

  -- Children of the invitations first, the RESTRICT edges' order: whatever points at an adoption or
  -- an inquiry goes before it.
  -- 0387: the countersignature points at the application and a document, so it goes before both.
  delete from public.application_packet_countersignatures where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('application_packet_countersignatures', v_n);
  delete from public.employer_verification_calls where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('employer_verification_calls', v_n);
  delete from public.handbook_marks where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('handbook_marks', v_n);
  delete from public.application_packet_marks where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('application_packet_marks', v_n);
  -- `revokes` (a self-reference, RESTRICT) needs no ordering: a revocation and the authorization it
  -- revokes go in this one statement, and RESTRICT is checked at the statement's end.
  delete from public.driver_authorizations where driver_id = p_driver or invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('driver_authorizations', v_n);
  delete from public.signature_adoptions where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('signature_adoptions', v_n);
  delete from public.driver_applications where driver_id = p_driver or invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('driver_applications', v_n);
  delete from public.esign_consents where driver_id = p_driver or invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('esign_consents', v_n);
  delete from public.application_edits where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('application_edits', v_n);
  delete from public.application_intake_licences where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('application_intake_licences', v_n);
  delete from public.application_intakes where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('application_intakes', v_n);
  delete from public.drug_test_appointments where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('drug_test_appointments', v_n);
  delete from public.applicant_travel where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('applicant_travel', v_n);
  delete from public.application_screen_events where invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('application_screen_events', v_n);
  delete from public.application_drafts where driver_id = p_driver or invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('application_drafts', v_n);
  delete from public.application_captures where driver_id = p_driver or invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('application_captures', v_n);
  delete from public.sms_outbox where driver_id = p_driver or invitation_id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('sms_outbox', v_n);

  -- The recruiting record held by the driver.
  delete from public.employer_inquiries where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('employer_inquiries', v_n);
  delete from public.driver_employment_history where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('driver_employment_history', v_n);
  delete from public.psp_requests where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('psp_requests', v_n);
  delete from public.qualification_records where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('qualification_records', v_n);
  delete from public.applicant_dispositions where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('applicant_dispositions', v_n);
  delete from public.sms_consents where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('sms_consents', v_n);
  -- 0535: the office's notes go with the applicant — a purge that left them would leave the person.
  delete from public.applicant_notes where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('applicant_notes', v_n);
  -- 0538: the gaps the office recorded go with the applicant, for the same reason.
  delete from public.driver_employment_gaps where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('driver_employment_gaps', v_n);
  -- 0539: the applicant's "I watched these" and the links they opened go with the applicant. Before
  -- `application_invitations` below: both point at an invitation, on delete restrict.
  delete from public.orientation_video_attestations where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('orientation_video_attestations', v_n);
  delete from public.orientation_video_opens where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('orientation_video_opens', v_n);
  -- 0545: what the office recorded on the carrier's own steps goes with the applicant. Before `documents`
  -- (a document step's record points at the filed paper) and the invitations, both on delete restrict.
  delete from public.hiring_carrier_step_records where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('hiring_carrier_step_records', v_n);

  -- 0553: the lead(s) this applicant came from go with them whole. Contacts first (their guard opens
  -- only while the conversion that names this applicant still exists), then the conversion, then the
  -- verdicts (deleted here rather than by cascade, so the count is reported) and the lead.
  select coalesce(array_agg(c.lead_id), '{}') into v_leads
    from public.lead_conversions c
   where c.driver_id = p_driver and c.org_id = p_org;
  -- ORC-M1: the applicant's messages, and the messages to the lead(s) they came from (no foreign key on a
  -- lead counterpart). Before `lead_conversions`: the guards find a lead's applicant through it. Events
  -- first, on delete restrict to their message; a reply and the message it answers go in one statement.
  delete from public.communication_events e
   using public.communications c
   where e.communication_id = c.id and c.org_id = p_org
     and (c.driver_id = p_driver or (c.counterpart_kind = 'lead' and c.counterpart_id = any (v_leads)));
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('communication_events', v_n);
  delete from public.communications c
   where c.org_id = p_org
     and (c.driver_id = p_driver or (c.counterpart_kind = 'lead' and c.counterpart_id = any (v_leads)));
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('communications', v_n);
  delete from public.recruiting_contacts where org_id = p_org and lead_id = any (v_leads);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('recruiting_contacts', v_n);
  delete from public.lead_conversions where driver_id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('lead_conversions', v_n);
  delete from public.lead_match_verdicts where org_id = p_org and lead_id = any (v_leads);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('lead_match_verdicts', v_n);
  delete from public.recruiting_leads where org_id = p_org and id = any (v_leads);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('recruiting_leads', v_n);

  -- Polymorphic references (no FK): after every row that points at a document.
  delete from public.certifications where org_id = p_org and subject_type = 'driver' and subject_id = p_driver;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('certifications', v_n);
  -- `derived_from` is the same: a thumbnail and its original go in one statement.
  delete from public.documents where org_id = p_org and subject_type = 'driver' and subject_id = p_driver;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('documents', v_n);

  delete from public.application_invitations where id = any (v_invitations);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('application_invitations', v_n);

  delete from public.drivers where id = p_driver and org_id = p_org;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('drivers', v_n);

  perform set_config('fuelguard.purging_applicant', '', true);

  return jsonb_build_object('counts', v_counts, 'storage', v_storage);
end;
$$;

comment on function public.purge_applicant(uuid, uuid, uuid) is
  'Q-AW40: deletes an applicant who was never hired, and every row their application wrote, as one audited service-role act (the api writes driver.purged). Refuses PA010 ever hired (status, hire/termination date, or a compliance.applicant_hired audit row), PA011 rows in any drivers-referencing table it does not own or a DQ export naming them, PA012 a driver-app account or McLeod/Samsara/EFS id, PA020 not in this org, PA030 actor not an admin. Opens the seven delete guards for THIS driver only, through fuelguard.purging_applicant (transaction-local); 0387 added application_packet_countersignatures; 0535 applicant_notes; 0538 driver_employment_gaps; 0539 orientation_video_attestations and orientation_video_opens; 0545 hiring_carrier_step_records; 0553 lead_conversions, and the converted lead whole (recruiting_contacts, lead_match_verdicts, recruiting_leads); ORC-M1 communications and communication_events, the applicant''s and their leads''. Returns {counts, storage}: the Storage paths the api must remove.';
