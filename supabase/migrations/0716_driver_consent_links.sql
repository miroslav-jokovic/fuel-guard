-- Silvicom 360 — 0716 ORC-CN1: the signed consent form's links — one private link per driver, signed once — and
-- the one function that signs it, writing the driver's answers into 0713's evidence in the same transaction
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC56, D-ORC80, D-ORC81, D-ORC93; step ORC-CN1).
--
-- ── WHAT GAP ─────────────────────────────────────────────────────────────────────────────────────────
-- The owner ruled consent comes by a signed web form sent to every driver (D-ORC80), built on the applicant
-- signing pattern: token link → public page → append-only evidence. 0713 holds the evidence
-- (`driver_contact_consents`, method `web_form`, with the signer's IP and browser); nothing yet holds the link
-- the office hands a driver, nor who signed it and when.
--
-- ── THE SHAPE ────────────────────────────────────────────────────────────────────────────────────────
-- One row per link the office makes. The token is the credential (144 random bits, the training and applicant
-- links' rule); only its sha256 is kept, so the link exists in what was handed to the driver and nowhere else.
--   · `phone`: the number the form asks about, fixed when the link is made. The form shows it ("texts to the
--     number ending 0101"), and the grants it writes name it — consent is to be reached AT a number.
--   · `opened_at`, `signed_at` + `signed_name`, `revoked_at`: each set ONCE, never changed or cleared. A link is
--     signed or revoked, never both. Making a new link revokes the driver's open ones, so a driver holds at most
--     one live link (the partial unique index).
--   · What the driver agreed to is NOT copied here: it is the `driver_contact_consents` rows whose `source_ref`
--     is `driver_consent_link:<id>` — one per ticked box, texts and calls apart (D-ORC72e). A copy would be a
--     second answer to the same question.
--
-- ── SIGNING IS ONE TRANSACTION (sign_driver_consent_link) ────────────────────────────────────────────
-- The link is locked, checked (unknown, revoked, already signed, expired — each its own code), stamped, and its
-- grants written, together: a signature without its grants would be a form that says "signed" and grants
-- nothing, and two taps racing would otherwise write the grants twice. Service role only.
--
-- ⚠ SIGNING DOES NOT LET ANYBODY TEXT THE DRIVER. The verified 877 filing names the spoken script only; a form
-- grant is used for texts only from the number whose filing names the form (D-ORC93: the third number, CN2).
-- Which number a consent came through is the line's next step, not this migration's — the form only records.
--
-- ── RETENTION ────────────────────────────────────────────────────────────────────────────────────────
-- The signature is evidence (who signed, when): in RETENTION_FORBIDDEN beside 0713. The roster merge may move
-- `driver_id` and nothing else (DL010); every delete is refused (DL011). The composite FK is `on delete
-- restrict`, so `purge_applicant`'s generic check refuses (PA011) rather than lose a signed link.
--
-- ⚠ DEPLOY WINDOW: both tables' first readers are this PR's code, and the table and function are NEW — exempt
-- from the column-then-reader rule. The API reaches the function only on a signing, which old code never does.
--
-- Rollback: drop function public.sign_driver_consent_link(text, text, inet, text, jsonb, text);
-- drop table public.driver_consent_links; drop function public.guard_driver_consent_links(). The grants it wrote stay in
-- 0713's table (its `source_ref` is text, not a foreign key), naming a link id that no longer resolves.

create table if not exists public.driver_consent_links (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations(id) on delete cascade,
  driver_id    uuid not null,
  phone        text not null check (phone ~ '^\+1[2-9][0-9]{9}$'),
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  -- The office member who made it. No foreign key, as 0713's `recorded_by`: the id is the record.
  created_by   uuid not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  opened_at    timestamptz,
  signed_at    timestamptz,
  signed_name  text check (signed_name is null or length(btrim(signed_name)) between 2 and 200),
  revoked_at   timestamptz,
  constraint driver_consent_links_expiry check (expires_at > created_at),
  constraint driver_consent_links_signature check ((signed_at is null) = (signed_name is null)),
  constraint driver_consent_links_signed_or_revoked check (signed_at is null or revoked_at is null),
  foreign key (org_id, driver_id) references public.drivers (org_id, id) on delete restrict
);
alter table public.driver_consent_links enable row level security;
-- No client policies: deny-all for anon and authenticated. The API reads with the service role, org-filtered.

create index if not exists ix_driver_consent_links_driver
  on public.driver_consent_links (org_id, driver_id, created_at desc);
-- At most one live link per driver: making a new one revokes the open ones first (the API does, in that order).
create unique index if not exists ux_driver_consent_links_open
  on public.driver_consent_links (org_id, driver_id) where signed_at is null and revoked_at is null;

comment on table public.driver_consent_links is
  'ORC-CN1 (D-ORC80): the signed consent form''s private links, one live per driver; only the token''s sha256 is kept. Opened, signed (with the typed name) or revoked once, never changed. The answers are driver_contact_consents rows with source_ref driver_consent_link:<id>. Retention-forbidden.';

create or replace function public.guard_driver_consent_links()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  changed text[];
begin
  if tg_op = 'DELETE' then
    raise exception 'driver consent links are never deleted' using errcode = 'DL011';
  end if;
  select coalesce(array_agg(n.key), '{}') into changed
    from jsonb_each(to_jsonb(new)) n
   where n.value is distinct from (to_jsonb(old) -> n.key);
  -- The roster merge's move, alone.
  if changed = array['driver_id'] then
    return new;
  end if;
  -- Otherwise only the once-set stamps, each from empty.
  if exists (select 1 from unnest(changed) k
              where k not in ('opened_at', 'signed_at', 'signed_name', 'revoked_at')
                 or (to_jsonb(old) ->> k) is not null) then
    raise exception 'a driver consent link is stamped once and never changed' using errcode = 'DL010';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_driver_consent_links on public.driver_consent_links;
create trigger trg_guard_driver_consent_links
  before update or delete on public.driver_consent_links
  for each row execute function public.guard_driver_consent_links();
revoke all on function public.guard_driver_consent_links() from public, anon, authenticated;

-- Sign a link: one transaction for the stamp and the grants. `p_grants` is `[{channel, words}]`, one per ticked
-- box (texts, calls; at least one, each once). Refusals: DL020 unknown link, DL021 revoked, DL022 already signed,
-- DL023 expired, DL024 the answers are not one or two distinct channels.
create or replace function public.sign_driver_consent_link(
  p_token_hash  text,
  p_signed_name text,
  p_ip          inet,
  p_user_agent  text,
  p_grants      jsonb,
  p_version     text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.driver_consent_links;
  g jsonb;
begin
  select * into l from public.driver_consent_links where token_hash = p_token_hash for update;
  if not found then raise exception 'no such consent link' using errcode = 'DL020'; end if;
  if l.revoked_at is not null then raise exception 'this consent link was replaced' using errcode = 'DL021'; end if;
  if l.signed_at is not null then raise exception 'this consent link is already signed' using errcode = 'DL022'; end if;
  if l.expires_at <= now() then raise exception 'this consent link has expired' using errcode = 'DL023'; end if;
  if jsonb_typeof(p_grants) is distinct from 'array'
     or jsonb_array_length(p_grants) not between 1 and 2
     or (select count(distinct x ->> 'channel') from jsonb_array_elements(p_grants) x) <> jsonb_array_length(p_grants)
     or exists (select 1 from jsonb_array_elements(p_grants) x where x ->> 'channel' not in ('texts', 'calls')) then
    raise exception 'answers must be texts, calls, or both, each once' using errcode = 'DL024';
  end if;

  update public.driver_consent_links set signed_at = now(), signed_name = btrim(p_signed_name) where id = l.id;
  for g in select * from jsonb_array_elements(p_grants) loop
    insert into public.driver_contact_consents
      (org_id, driver_id, phone, channel, state, method, words, words_version, ip, user_agent, source_ref)
    values
      (l.org_id, l.driver_id, l.phone, g ->> 'channel', 'granted', 'web_form', g ->> 'words', p_version,
       p_ip, p_user_agent, 'driver_consent_link:' || l.id);
  end loop;
  return jsonb_build_object('org_id', l.org_id, 'driver_id', l.driver_id, 'link_id', l.id);
end;
$$;
revoke all on function public.sign_driver_consent_link(text, text, inet, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.sign_driver_consent_link(text, text, inet, text, jsonb, text) to service_role;
