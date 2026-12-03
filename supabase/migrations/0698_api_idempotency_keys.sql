-- Silvicom 360 — 0698 the `/v1` idempotency store (API-4i, part 1 of 2)
-- (docs/plans/architecture/INTEGRATION-API-PLAN.md D-API7, D-API13: "on /v1, Idempotency-Key is
--  required for POST"; the replay store: same key + same body → the first answer, 24 h)
--
-- THE GAP. An outside system that sends a write and loses the answer (a timeout, a dropped
-- connection, its own crash) cannot know whether the write happened. If it retries, a load is created
-- twice or a card is locked twice. Every serious API answers this the same way: the client names the
-- attempt with an `Idempotency-Key` header, and the server answers a repeat of that key with the
-- FIRST answer instead of doing the work again. `/v1` has no writes yet; this store must exist before
-- the first one does (API-5w), so a partner never learns a write API without it.
--
-- THE SHAPE. One row per (org, caller, key):
-- · `principal_kind` + `principal_id`: the API token's id for a token, the user's id for a session. Two
--   tokens of one partner are two callers — a key is the CALLER's name for an attempt, not the org's.
-- · `request_hash`: SHA-256 of method + path + body, computed by the API. A key reused for a DIFFERENT
--   request is the caller's bug, and answering it with the first request's result would hide that bug
--   behind a wrong success; the API answers it 422 instead.
-- · `response_status` / `response_body` stay null while the first attempt is still running. A repeat
--   arriving then is answered 409 "in progress" — never run a second time alongside the first.
--
-- THREE FUNCTIONS, AND THE TABLE IS WRITTEN ONLY THROUGH THEM. "Is this key new?" and "it is mine now"
-- must be ONE step, or two retries arriving together both see "new" and both run the write. `claim`
-- does it with `insert … on conflict do nothing`: exactly one caller inserts; every other caller reads
-- the row the winner wrote.
-- · `api_idempotency_claim` → `claimed` | `replay` (with the stored answer) | `in_progress` | `mismatch`.
--   A row older than 24 hours is deleted first, so the key may be used again (the promised window).
--   A row still in progress after 5 minutes is taken over: no request runs that long, so its first
--   attempt died (a crash or a deploy) and the retry must be allowed to run.
-- · `api_idempotency_complete` stores the answer. The API calls it only for an answer below 500: a
--   server failure is not an answer worth replaying, and a retry should get a fresh attempt.
-- · `api_idempotency_release` deletes an unfinished row (the 5xx case), so that retry can claim it at once.
--
-- RETENTION. Kept 2 days (dataRetentionPolicy.ts, the same merge): one day of promise plus one of slack
-- for the daily run. `claim` ignores anything older than 24 h by itself, so retention is housekeeping.
--
-- ⚠ DEPLOY WINDOW: a new table and new functions, read by nothing until API-4i part 2 (a later merge).
-- Exempt from the column-then-reader rule.
--
-- REJECTED:
-- · Keeping replies in process memory. Two API services run this image, and a retry may land on either.
-- · A unique index alone, with the API catching 23505: it cannot tell "the same request, still running"
--   from "the same key, a different request" without a second read that races the first.
-- · `org_id` only, no principal: two partners of one carrier choosing the same key ("1", "retry-1")
--   would be answered with each other's results.
--
-- Rollback: drop the three functions and the table.

create table if not exists public.api_idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  principal_kind text not null check (principal_kind in ('api_key', 'session')),
  principal_id uuid not null,
  idempotency_key text not null check (length(idempotency_key) between 1 and 255),
  request_method text not null check (request_method in ('POST', 'PUT', 'PATCH', 'DELETE')),
  request_path text not null check (length(request_path) between 1 and 2048),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  response_status integer check (response_status between 100 and 499),
  response_body jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint api_idempotency_keys_answer_whole check ((completed_at is null) = (response_status is null)),
  constraint api_idempotency_keys_one_per_caller unique (org_id, principal_kind, principal_id, idempotency_key)
);

-- The retention run deletes by (org_id, created_at).
create index if not exists idx_api_idempotency_keys_org_created on public.api_idempotency_keys (org_id, created_at);

alter table public.api_idempotency_keys enable row level security;
-- No policies: deny-all to clients. Only the API (service role) reads or writes it, through the functions below.

create or replace function public.api_idempotency_claim(
  p_org_id uuid,
  p_principal_kind text,
  p_principal_id uuid,
  p_key text,
  p_method text,
  p_path text,
  p_hash text
) returns table (outcome text, response_status integer, response_body jsonb)
language plpgsql
set search_path = public
as $$
declare
  r public.api_idempotency_keys%rowtype;
begin
  -- The 24-hour promise: an older row no longer binds the key.
  delete from public.api_idempotency_keys k
   where k.org_id = p_org_id and k.principal_kind = p_principal_kind and k.principal_id = p_principal_id
     and k.idempotency_key = p_key and k.created_at < now() - interval '24 hours';

  insert into public.api_idempotency_keys (org_id, principal_kind, principal_id, idempotency_key, request_method, request_path, request_hash)
  values (p_org_id, p_principal_kind, p_principal_id, p_key, p_method, p_path, p_hash)
  on conflict on constraint api_idempotency_keys_one_per_caller do nothing;
  if found then
    return query select 'claimed'::text, null::integer, null::jsonb;
    return;
  end if;

  select * into r from public.api_idempotency_keys k
   where k.org_id = p_org_id and k.principal_kind = p_principal_kind and k.principal_id = p_principal_id
     and k.idempotency_key = p_key
   for update;

  if r.request_hash <> p_hash or r.request_method <> p_method or r.request_path <> p_path then
    return query select 'mismatch'::text, null::integer, null::jsonb;
  elsif r.completed_at is not null then
    return query select 'replay'::text, r.response_status, r.response_body;
  elsif r.created_at < now() - interval '5 minutes' then
    -- The first attempt died before answering: the retry takes the key over.
    update public.api_idempotency_keys k set created_at = now() where k.id = r.id;
    return query select 'claimed'::text, null::integer, null::jsonb;
  else
    return query select 'in_progress'::text, null::integer, null::jsonb;
  end if;
end;
$$;

create or replace function public.api_idempotency_complete(
  p_org_id uuid,
  p_principal_kind text,
  p_principal_id uuid,
  p_key text,
  p_status integer,
  p_body jsonb
) returns void
language sql
set search_path = public
as $$
  update public.api_idempotency_keys k
     set response_status = p_status, response_body = p_body, completed_at = now()
   where k.org_id = p_org_id and k.principal_kind = p_principal_kind and k.principal_id = p_principal_id
     and k.idempotency_key = p_key and k.completed_at is null;
$$;

create or replace function public.api_idempotency_release(
  p_org_id uuid,
  p_principal_kind text,
  p_principal_id uuid,
  p_key text
) returns void
language sql
set search_path = public
as $$
  delete from public.api_idempotency_keys k
   where k.org_id = p_org_id and k.principal_kind = p_principal_kind and k.principal_id = p_principal_id
     and k.idempotency_key = p_key and k.completed_at is null;
$$;

-- Service role only (0412 already closes new functions to clients; stated so a changed default cannot open them).
revoke all on function public.api_idempotency_claim(uuid, text, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.api_idempotency_complete(uuid, text, uuid, text, integer, jsonb) from public, anon, authenticated;
revoke all on function public.api_idempotency_release(uuid, text, uuid, text) from public, anon, authenticated;
-- …and granted to the service role by name, which is the API's role, so the grant does not rest on Supabase's
-- default privileges (`revoke … from public` would otherwise be the only statement about it).
grant execute on function public.api_idempotency_claim(uuid, text, uuid, text, text, text, text) to service_role;
grant execute on function public.api_idempotency_complete(uuid, text, uuid, text, integer, jsonb) to service_role;
grant execute on function public.api_idempotency_release(uuid, text, uuid, text) to service_role;
