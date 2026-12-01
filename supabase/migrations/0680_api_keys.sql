-- Silvicom 360 — 0680 API keys (API-1)
-- (docs/plans/architecture/INTEGRATION-API-PLAN.md D-API1, D-API4, D-API5, D-API6, D-API16;
--  owner rulings 2026-12-01: Q-API1–7 "as recommended", "accessible from anyone we approve")
--
-- THE GAP. The API accepts exactly one credential: a Supabase user JWT (middleware/auth.ts). No
-- machine — our own parallel system, or an outside company Silvicom approves — can call it.
-- The one-off machine tokens that exist (`org_integrations.ingest_token_hash` for the TMS agent,
-- print-station tokens) each open one door, each with its own table.
--
-- THE SHAPE. An API client is a MEMBER (D-API1): a key belongs to a membership. A personal key acts
-- as an approved person. A system key acts as a "system" member, backed by an auth.users row that
-- cannot sign in. Its access is therefore the membership's role — every requireSection /
-- requireSurface / org-override check applies unchanged — optionally narrowed by `section_ceiling`,
-- and never widened by it (D-API4).
--
-- · Only the SHA-256 of the key is stored, plus a 14-character visible prefix (`s360_live_AbCd`),
--   the same show-once pattern as lib/ingestToken.ts. A database read never yields a usable key.
-- · `environment` (live | test) is part of the key text (D-API6). A staging key is never mistaken
--   for a production one, and the prefix is checked against the column so the two cannot disagree.
-- · `expires_at` is required and at most a year out (Q-API5 (a): never "never"). A renewed key is a
--   NEW key, so expiry is immutable.
-- · `may_step_up` (D-API5): a key is refused on step-up routes unless an admin, under step-up, set
--   this.
-- · `membership_id` is `on delete set null`: removing the member kills the key (auth requires a
--   membership) without erasing the record of which key existed and what it was allowed.
--
-- IDENTITY IS IMMUTABLE, REVOCATION IS FINAL (trigger, AK001). After insert these never change:
-- id, org, kind, environment, hash, prefix, expiry, created_at/by. `revoked_at`, once set, is never
-- cleared or moved — an "un-revoke" would resurrect a credential that may have leaked; issue a new
-- key instead. What may change: name, ceiling, IP allowlist, step-up flag, rate limit, last-used, the
-- revocation itself, and membership_id → null (the cascade). DELETE is not refused: an org's own
-- deletion cascades here, and the API never deletes a key (it revokes), which the route tests pin
-- in API-2b.
--
-- REJECTED:
-- · Keys as rows in `org_integrations` beside the ingest token. That table is one row per org per
--   integration; keys are many per org, each with its own owner, ceiling and lifetime.
-- · A `user_id` column beside `membership_id`. The principal is derived from the membership — a
--   second copy is exactly the restated fact CLAUDE.md forbids, and it would go stale on a re-role.
-- · Storing the ceiling as columns per section. `AppSection` grows (12 today); a jsonb object
--   validated by the shared Zod contract follows it without a migration.
--
-- ALSO: `api_access` joins the `org_modules` key list (D-API4: Silvicom turns API access on per
-- org; absent = off, the entitlement table's own default). Only the constraint changes; no org is
-- given it.
--
-- ⚠ DEPLOY WINDOW: a new table, read by nothing until API-2a (a later merge); a constraint WIDENED
-- (old code never writes the new value). Exempt from the column-then-reader rule.
--
-- Rollback: drop table api_keys and its function; restore 0549's org_modules_key_check list.

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  membership_id uuid references public.memberships(id) on delete set null,
  kind text not null check (kind in ('personal', 'system')),
  name text not null check (length(btrim(name)) between 1 and 80),
  environment text not null check (environment in ('live', 'test')),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  key_prefix text not null check (key_prefix ~ '^s360_(live|test)_[A-Za-z0-9_-]{4}$'),
  -- Partial<Record<AppSection, SectionAccess>>; the shape is the shared contract's (API-2a).
  section_ceiling jsonb not null default '{}'::jsonb check (jsonb_typeof(section_ceiling) = 'object'),
  -- Empty = any address. Otherwise the caller's address must fall inside one of these.
  ip_allowlist cidr[] not null default '{}',
  may_step_up boolean not null default false,
  rate_limit_per_minute integer not null default 300 check (rate_limit_per_minute between 1 and 6000),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  last_used_at timestamptz,
  last_used_ip inet,
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null,
  revoked_reason text check (revoked_reason is null or length(revoked_reason) <= 300),
  constraint api_keys_hash_unique unique (key_hash),
  constraint api_keys_prefix_matches_environment check (key_prefix like 's360_' || environment || '_%'),
  constraint api_keys_expiry_within_a_year
    check (expires_at > created_at and expires_at <= created_at + interval '366 days'),
  constraint api_keys_revoker_needs_revocation check (revoked_by is null or revoked_at is not null)
);

create index if not exists idx_api_keys_org on public.api_keys (org_id, created_at desc);
create index if not exists idx_api_keys_membership on public.api_keys (membership_id) where membership_id is not null;

alter table public.api_keys enable row level security;
comment on table public.api_keys is
  'INTEGRATION-API D-API1/D-API6 (0680): API keys — SHA-256 only, one membership each, access = the membership''s role narrowed by section_ceiling. Revocation is final. Service-role only (RLS, no policies).';

create or replace function public.api_keys_guard() returns trigger
language plpgsql as $$
begin
  if new.id is distinct from old.id
     or new.org_id is distinct from old.org_id
     or new.kind is distinct from old.kind
     or new.environment is distinct from old.environment
     or new.key_hash is distinct from old.key_hash
     or new.key_prefix is distinct from old.key_prefix
     or new.expires_at is distinct from old.expires_at
     or new.created_at is distinct from old.created_at
     or new.created_by is distinct from old.created_by and new.created_by is not null then
    raise exception 'an API key''s identity cannot change: issue a new key' using errcode = 'AK001';
  end if;
  if new.membership_id is distinct from old.membership_id and new.membership_id is not null then
    raise exception 'an API key cannot move to another member: issue a new key' using errcode = 'AK001';
  end if;
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'a revoked API key stays revoked: issue a new key' using errcode = 'AK001';
  end if;
  return new;
end;
$$;

drop trigger if exists api_keys_guard on public.api_keys;
create trigger api_keys_guard before update on public.api_keys
  for each row execute function public.api_keys_guard();

-- A trigger function, not callable on its own; stated anyway (supabase/CLAUDE.md, 0412).
revoke all on function public.api_keys_guard() from public, anon, authenticated;

-- D-API4: the platform switch. 0549's list plus `api_access`.
alter table public.org_modules drop constraint if exists org_modules_key_check;
alter table public.org_modules add constraint org_modules_key_check check (module_key = any (array[
  'hazmatguard', 'training', 'messages', 'notifications', 'dispatch', 'navigation', 'chat_ai', 'api_access'
]));
