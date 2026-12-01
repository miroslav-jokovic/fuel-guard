-- Silvicom 360 — 0683 API keys: a system token's own principal, and a revocation that can come sooner
-- (docs/plans/architecture/INTEGRATION-API-PLAN.md D-API22, API-2b; 2026-12-01)
--
-- THE GAP, measured before issuance was built. D-API1 made a system token's identity a MEMBER: an
-- auth.users row plus a `memberships` row in the org. Every list of PEOPLE is built from memberships:
-- alert and digest recipients (`usersWhoManage`, `usersInRoles`), assignees, pickers and the member
-- directory. Measured on origin/main 2026-12-01: 16 direct `memberships` reads, 8 `org_member_directory`
-- calls, and helpers used in 31 API files. A system member with the admin role would be emailed
-- digests at an address nobody reads and auto-assigned cases nobody works. Excluding it in each of
-- those places is a sweep whose first miss loses real work.
--
-- THE SHAPE (D-API22). A system token's principal is an auth.users row that can never sign in
-- (created banned, no password), recorded here as `system_user_id`, and NO membership. The token row
-- already holds the org and `acts_as_role` — the role it was approved to act as — so the API resolves
-- it without a membership. It appears in no list of people, and `audit_logs.actor_id`,
-- `created_by` and every "who did this" column still point at a real user id whose display name is
-- the partner's. A personal token is unchanged: it belongs to a member and dies with the membership.
--
-- · `system_user_id` is set when the token is issued and never re-pointed (AK001, extended below);
--   only the cascade of its user's deletion may clear it, as 0680 lets `membership_id` clear.
-- · A personal token never carries one (CHECK). A system token issued before this migration
--   could carry a membership instead; none was issued (issuance ships after this), and the API still
--   accepts that shape, so the CHECK does not demand one.
--
-- AND: REVOCATION MAY BE SCHEDULED, AND BROUGHT FORWARD. "Replace" (D-API20) issues a new token and
-- keeps the old one working for a grace period the admin chooses (0, 24 h or 7 days). The old token's
-- `revoked_at` is set to that moment in the FUTURE; the API treats a token as revoked from
-- `revoked_at` on. 0680's guard froze `revoked_at` once set, which would leave a token in its grace
-- period impossible to stop at once if it turned out to have leaked. So the guard now lets
-- `revoked_at` move EARLIER (never later, never back to null — an un-revoke stays impossible).
--
-- ⚠ DEPLOY WINDOW: a column added to `api_keys`, read and written only by API-2b's issuance code, which
-- ships in the merge after this one (lint:migration-ordering). The guard change only widens what an
-- UPDATE may do. Old code neither reads the column nor moves `revoked_at`.
--
-- Rollback: drop the column and its constraint; restore 0680's api_keys_guard.

alter table public.api_keys
  add column if not exists system_user_id uuid references auth.users(id) on delete set null;

alter table public.api_keys drop constraint if exists api_keys_personal_has_no_system_user;
alter table public.api_keys add constraint api_keys_personal_has_no_system_user
  check (kind = 'system' or system_user_id is null);

comment on column public.api_keys.system_user_id is
  'INTEGRATION-API D-API22 (0683): a system token''s principal — an auth user that cannot sign in and has no membership, so it appears in no list of people. Set once.';

create or replace function public.api_keys_guard() returns trigger
language plpgsql as $$
begin
  if new.id is distinct from old.id
     or new.org_id is distinct from old.org_id
     or new.kind is distinct from old.kind
     or new.acts_as_role is distinct from old.acts_as_role
     or new.replaces_key_id is distinct from old.replaces_key_id and new.replaces_key_id is not null
     or new.environment is distinct from old.environment
     or new.key_hash is distinct from old.key_hash
     or new.key_prefix is distinct from old.key_prefix
     or new.expires_at is distinct from old.expires_at
     or new.created_at is distinct from old.created_at
     or new.created_by is distinct from old.created_by and new.created_by is not null
     or new.system_user_id is distinct from old.system_user_id and new.system_user_id is not null then
    raise exception 'an API key''s identity cannot change: issue a new key' using errcode = 'AK001';
  end if;
  if new.membership_id is distinct from old.membership_id and new.membership_id is not null then
    raise exception 'an API key cannot move to another member: issue a new key' using errcode = 'AK001';
  end if;
  -- 0683: a scheduled revocation may be brought forward, never pushed back or undone.
  if old.revoked_at is not null and (new.revoked_at is null or new.revoked_at > old.revoked_at) then
    raise exception 'a revoked API key stays revoked: issue a new key' using errcode = 'AK001';
  end if;
  return new;
end;
$$;

revoke all on function public.api_keys_guard() from public, anon, authenticated;
