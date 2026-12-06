-- STAGING ONLY (project dssmxlddtyimrwwuqwqq). D-BMR13: staging's gateway reads two test mailboxes, and
-- it finds them the way production finds a dispatcher's, through a linked McLeod login. No override list.
-- Untracked on purpose: it names the test mailboxes. Never run it on production.
--
-- STEP 0 (in the staging web app, before this file). The mailboxes must exist first, which happens after Simo's script.
--   Settings › Users › Invite, twice, role Dispatcher:
--     mailgw-test-1@silvicominc.com
--     mailgw-test-2@silvicominc.com
--   Open each invite in the test mailbox and set a password, so each one is a real member.
--
-- STEP 1: paste this whole file into the staging dashboard's SQL editor and run it. It is safe to run twice.
-- It links one made-up McLeod login per test user. MAILGWT1 and MAILGWT2 are names no real McLeod
-- login has, and staging runs no McLeod sync that could take them back.

do $$
declare
  r record;
  n int := 0;
begin
  for r in
    select m.org_id, u.id as user_id, lower(u.email) as email,
           case lower(u.email) when 'mailgw-test-1@silvicominc.com' then 'MAILGWT1' else 'MAILGWT2' end as login
      from auth.users u
      join public.memberships m on m.user_id = u.id and m.suspended_at is null
     where lower(u.email) in ('mailgw-test-1@silvicominc.com', 'mailgw-test-2@silvicominc.com')
  loop
    insert into public.tms_dispatchers (org_id, provider, external_id, display_name, user_id, is_system, is_active)
    values (r.org_id, 'mcleod', r.login, 'Mail gateway test ' || right(r.login, 1), r.user_id, false, true)
    on conflict (org_id, provider, external_id)
      do update set user_id = excluded.user_id, is_active = true, is_system = false, updated_at = now();
    n := n + 1;
    raise notice 'linked % to % (org %)', r.login, r.email, r.org_id;
  end loop;
  if n <> 2 then
    raise exception 'expected 2 test members, found % — finish STEP 0 (both invites accepted, not suspended) first', n;
  end if;
end $$;

-- STEP 2: check. After `db-login.sh staging seed` (MAILGW_MAIL_DOMAINS=silvicominc.com), exactly the two test
-- mailboxes must show reason = null. Every real McLeod login on staging should show a reason.
-- (Before the seed, every row shows other_domain. That is correct: no mail domain is set yet, so nothing is read.)
select r.mcleod_logins, r.email, r.reason
  from public.tms_dispatchers t
  cross join lateral public.mailgw_mailbox_roster(t.org_id) r
 where t.external_id = 'MAILGWT1'
 order by r.reason nulls first, r.email;
