-- Read-only. Every member of the real fleet's org with an email on our mail domain, and whether
-- that member is already linked to a McLeod dispatcher login. For matching the nine unlinked logins.
select coalesce(nullif(p.full_name, ''), '') as name, lower(u.email) as email, m.role,
       m.suspended_at is not null as suspended,
       (select string_agg(t.external_id, ', ') from public.tms_dispatchers t
         where t.org_id = m.org_id and t.user_id = m.user_id) as linked_mcleod_logins
from public.memberships m
join auth.users u on u.id = m.user_id
left join public.user_profiles p on p.user_id = m.user_id
where m.org_id = '86d6b3ea-4361-4f71-877f-e8373615769b'
  and split_part(lower(u.email), '@', 2) = 'silvicominc.com'
order by name, email;
