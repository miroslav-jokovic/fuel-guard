-- Silvicom 360 — two-step sign-in, revision 3: the emailed code belongs to the SIGN-IN, and a sign-in lasts a
-- week (INSTALLED-APP-PLAN Q-IA22, the owner's ruling of 2026-12-07).
--
-- ── WHAT THE OWNER SAW ───────────────────────────────────────────────────────────────────────────────────────
-- "Sometimes I am logging in without code and then after some time I am getting logged out and I need to put the
-- code." Both halves were revision 2 (0662) working as written:
--   · the week belonged to the DEVICE (`two_step_devices.verified_at`), across sign-outs — so a password sign-in on
--     a browser that had given a code in the last seven days was let straight in, with no code;
--   · the week ran on its own clock, unrelated to the session — so on the seventh day after the code, in the
--     middle of a session, every request was refused 403 `second_factor_required` and the app jumped to the code
--     page. Signed in with no code on Monday, asked for one on Thursday: from the chair that reads as random.
--   · and Supabase's 12-hour inactivity timeout (Q-IA2, set 2026-11-16) ended sessions on a third clock.
--
-- ── THE RULE NOW (Q-IA22) ───────────────────────────────────────────────────────────────────────────────────
-- "Once logged in this should be valid for 1 week, and every week the user should log in again with credentials
-- and code." So, for every role that is asked for codes (the API's `twoStepRequired`, passed in as before):
--   1. a code counts only for the SESSION it was entered in — a new password sign-in owes a new code, whatever the
--      browser did last week. `two_step_code_verify` (0662) already records the session that gave the code
--      (`two_step_devices.last_session_id`); the gate now reports `two_step_at` only when that session is this one;
--   2. a sign-in lasts `p_two_step_days` (the API's TWO_STEP_DAYS, 7) counted from the code — or from the session's
--      start when no code was ever given — and then the gate ENDS the session: it deletes the `auth.sessions` row
--      (cascading its refresh tokens, exactly as `revoke_user_sessions`, 0363, does) and answers `session_alive`
--      false. The API answers that 401 `access_changed`, the web's refresh fails because the session is gone, and
--      the person lands on the sign-in page: password, then code. Never a code page in the middle of the week.
-- Ending the session here rather than only refusing it is what makes rule 2 a sign-out: a refusal alone would
-- leave a refresh token that still works, and the web would refresh into the same refusal.
--
-- The 12-hour inactivity timeout is Supabase's dashboard setting, not schema; Q-IA22 moves it to 168 hours so it
-- never cuts a week short (owner's action, recorded in the plan). Roles not asked for codes (drivers) are untouched
-- here: no session age limit, no code.
--
-- ── DEPLOY WINDOW ───────────────────────────────────────────────────────────────────────────────────────────
-- Same signature and same result columns as 0662, so old code reading the new function works: it sees
-- `two_step_at` null for a session that has not given its code and asks for one (rule 1), and `session_alive`
-- false for an ended one (rule 2) — both answers it already handles. New code on the old function gets 0662's
-- device week for those minutes. On release every session older than a week (counted from its code, or its start)
-- is ended at its next request: one more sign-in for those people, once.

create or replace function member_access_gate(
  p_org uuid, p_user uuid, p_session uuid, p_device_key text, p_limit integer, p_idle_hours integer,
  p_two_step_days integer, p_two_step_required boolean
)
returns table (
  role user_role,
  suspended_at timestamptz,
  session_alive boolean,
  two_step_at timestamptz,
  device_admitted boolean,
  devices_in_use integer
)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_alive     boolean;
  v_started   timestamptz;
  v_ip        inet;
  v_ua        text;
  v_key       text;
  v_step_key  text := public.two_step_device_key(p_device_key, p_session);
  v_step_at   timestamptz;
  v_device    uuid;
  v_seen      timestamptz;
  v_in_use    integer;
  v_ok        boolean := null;
  v_required  boolean := coalesce(p_two_step_required, true);
  v_idle      interval := make_interval(hours => greatest(coalesce(p_idle_hours, 12), 1));
  v_week      interval := make_interval(days => greatest(coalesce(p_two_step_days, 7), 1));
begin
  if not exists (select 1 from public.memberships mb where mb.org_id = p_org and mb.user_id = p_user) then
    return;
  end if;

  if p_session is not null then
    select true, s.created_at, s.ip, s.user_agent into v_alive, v_started, v_ip, v_ua
      from auth.sessions s
     where s.id = p_session and s.user_id = p_user and (s.not_after is null or s.not_after > now());
    v_alive := coalesce(v_alive, false);
  end if;

  -- Rule 1: the code counts for the session that gave it, and no other.
  if v_step_key is not null and p_session is not null then
    select t.verified_at into v_step_at
      from public.two_step_devices t
     where t.org_id = p_org and t.user_id = p_user and t.device_key = v_step_key
       and t.last_session_id = p_session;
  end if;

  -- Rule 2: a sign-in lasts the week, from its code (or its start, when it never gave one); then it is ended.
  if v_alive and v_required and coalesce(v_step_at, v_started) <= now() - v_week then
    delete from auth.sessions s where s.id = p_session and s.user_id = p_user;
    v_alive := false;
    v_step_at := null;
  end if;

  -- 0620's device places, decided only once the second step is satisfied or not owed (0662 header §5).
  if v_alive and (not v_required or v_step_at > now() - v_week) then
    perform pg_advisory_xact_lock(hashtext('member_devices:' || p_user::text));

    select d.id, d.last_seen_at into v_device, v_seen
      from public.member_devices d
     where d.org_id = p_org and d.user_id = p_user and d.last_session_id = p_session;

    if v_device is null then
      v_key := case when p_device_key ~ '^[A-Za-z0-9_-]{16,64}$' then 'app:' || p_device_key
                    else 'session:' || p_session::text end;
      select d.id, d.last_seen_at into v_device, v_seen
        from public.member_devices d
       where d.org_id = p_org and d.user_id = p_user and d.device_key = v_key;
    end if;

    select count(*)::int into v_in_use
      from public.member_devices d
      join auth.sessions s on s.id = d.last_session_id and s.user_id = p_user
     where d.org_id = p_org and d.user_id = p_user
       and (v_device is null or d.id <> v_device)
       and (s.not_after is null or s.not_after > now())
       and d.last_seen_at > now() - v_idle;

    if v_device is not null and v_seen > now() - v_idle and exists (
         select 1 from public.member_devices d where d.id = v_device and d.last_session_id = p_session) then
      v_ok := true;
    elsif p_limit is null or v_in_use < p_limit then
      v_ok := true;
    else
      v_ok := false;
    end if;

    if v_ok then
      if v_device is null then
        insert into public.member_devices (org_id, user_id, device_key, user_agent, last_session_id)
        values (p_org, p_user, v_key, v_ua, p_session)
        returning id into v_device;
      elsif v_seen < now() - interval '5 minutes'
            or not exists (select 1 from public.member_devices d where d.id = v_device and d.last_session_id = p_session) then
        update public.member_devices d
           set last_seen_at = now(), last_session_id = p_session, user_agent = coalesce(v_ua, d.user_agent)
         where d.id = v_device;
      end if;

      if v_ip is not null then
        insert into public.member_device_addresses (org_id, device_id, ip)
        values (p_org, v_device, v_ip)
        on conflict (device_id, ip) do update
          set last_seen_at = now()
          where public.member_device_addresses.last_seen_at < now() - interval '5 minutes';
      end if;
      v_in_use := v_in_use + 1;
    end if;
  end if;

  return query
    select mb.role, mb.suspended_at, v_alive, v_step_at, v_ok, v_in_use
      from public.memberships mb
     where mb.org_id = p_org and mb.user_id = p_user;
end;
$$;

revoke all on function member_access_gate(uuid, uuid, uuid, text, integer, integer, integer, boolean) from public, anon, authenticated;
grant execute on function member_access_gate(uuid, uuid, uuid, text, integer, integer, integer, boolean) to service_role;
comment on function member_access_gate(uuid, uuid, uuid, text, integer, integer, integer, boolean) is
  'requireAuth''s one read (Q-IA22, 0732): membership, session, when THIS SESSION gave its emailed code, and 0620''s device places. A sign-in asked for codes lasts p_two_step_days from its code (or start) and is then ended here.';
comment on table two_step_devices is
  'The last emailed sign-in code a device gave, and the session it gave it for (Q-IA22, 0732): it satisfies that session only, for the API''s TWO_STEP_DAYS.';
