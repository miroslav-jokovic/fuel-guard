-- D-BMR16 (BROKER-MAIL-READER-PLAN.md, owner rulings 2026-12-08): while the gateway signs in with the EFS
-- registration's secret, the OWNER's own list of approved mailboxes is the outer limit of what it reads, and the
-- secret sign-in has a date after which the gateway switches itself off.
--
-- ── 1. WHY AN OWNER-KEPT LIST — A LABELLED WORKAROUND ───────────────────────────────────────────────
-- The design (D-BMR14) has two limits on whose mail is read: Microsoft's (badge 2 reaches only IT's dispatch
-- group in Exchange) and ours (the derived list, 0643/0649, plus the admin's additions, 0738). Ours is allowed to
-- be generous because Microsoft's is narrow, and the daily canary proves Microsoft's is still narrow.
-- Measured 2026-12-07: nobody available holds an Exchange-admin role until about 2026-12-28, badge 2 opens no
-- mailbox, and the EFS registration's Entra consent opens EVERY mailbox in the company. The owner ruled the gateway
-- signs in with the EFS secret meanwhile. That deletes Microsoft's limit, and the canary with it (a canary that
-- existed would open and switch the gateway off — correctly). What is left would let four ordinary acts widen
-- reading to a non-dispatcher (security review 2026-12-08): an admin adding a mailbox (0738), a wrong manual
-- McLeod link, an automatic McLeod link by e-mail local part (mcleod/dispatchLinks.ts planAutoLinks), or a code
-- change. So the dispatch group moves, for the duration, to the one place none of those reach:
-- `mail_gateway_config.approved_mailboxes`, written only by the owner's `infra/mail-gateway/db-login.sh approve`
-- (as the postgres user; no API code and no door function writes it — `lint:table-writers` would name a writer).
--   · null  = not in force: Microsoft's scope is the limit (the design; nothing changes for anyone);
--   · a list = a mailbox is read only if it is on it — a derived dispatcher off it gets roster reason
--     `not_approved` (shown on Settings › Mail reading, so a new dispatcher or a wrong link is SEEN, not read),
--     and an admin-added mailbox off it is not listed at all.
-- It is a hand-kept copy of a fact Exchange should hold (CLAUDE.md "No workarounds"): what removes it is IT
-- scoping badge 2 to the dispatch group, after which the owner runs `db-login.sh <env> approve-off`.
--
-- ── 2. WHY THE SECRET SIGN-IN HAS A DATE, AND WHY THE DATABASE ENFORCES IT ─────────────────────────
-- `secret_sign_in_until` is the owner's date for the workaround (ruled 2027-01-15). A workaround without an end
-- becomes the design. At or after it, `mailgw_begin_cycle` switches the gateway OFF with a stated reason and
-- returns no cycle, whatever the gateway's own code believes. The gateway, signing in with a secret, also refuses
-- any cycle whose start does not carry a future date (lambda.ts/runCycle.ts), so either side missing the other
-- fails closed. A date may only be set while the approved list is in force (CHECK), so the secret can never be
-- live with the list off.
--
-- While the list is in force the daily unlink probe is not handed out either (§4): under the EFS grant it can only
-- say "still connected", so it would be a Graph call on a mailbox nobody approved, proving nothing.
--
-- Old code meets this safely: two nullable columns (null = today's behaviour), three bodies replaced with the same
-- signatures. `mailgw_begin_cycle` gains one key, `secret_sign_in_until`, which today's gateway schema drops. The
-- roster gains one reason word; the API and page that read it ship in the same PR, and nothing returns it until
-- the owner sets a list, which needs this PR's script.
--
-- raw-access-waiver: `mailgw_mailbox_roster` reads mcleod's raw `tms_dispatchers`, as 0649/0738 did, one
-- statement, read-only (D-BMR5).
-- cross-module-waiver: the functions READ org's `memberships` and auth.users; they WRITE only broker-mail's own
-- tables.
--
-- Rollback: restore 0738's bodies of `mailgw_mailbox_roster`, `mailgw_mailbox_list` and `mailgw_begin_cycle`, then
-- `alter table mail_gateway_config drop column secret_sign_in_until, drop column approved_mailboxes;`.

-- ── 1. the two owner facts ──────────────────────────────────────────────────────────────────────
alter table public.mail_gateway_config
  add column if not exists approved_mailboxes text[]
    check (approved_mailboxes is null
           or (approved_mailboxes::text = lower(approved_mailboxes::text) and cardinality(approved_mailboxes) <= 100)),
  add column if not exists secret_sign_in_until timestamptz;
alter table public.mail_gateway_config drop constraint if exists mail_gateway_config_secret_needs_approval;
alter table public.mail_gateway_config add constraint mail_gateway_config_secret_needs_approval
  check (secret_sign_in_until is null or approved_mailboxes is not null);
comment on column public.mail_gateway_config.approved_mailboxes is
  '0741 D-BMR16 WORKAROUND: the owner''s list of mailboxes the gateway may read while Exchange does not scope it. null = not in force. Written only by infra/mail-gateway/db-login.sh (owner-run).';
comment on column public.mail_gateway_config.secret_sign_in_until is
  '0741 D-BMR16 WORKAROUND: the end of the EFS-secret sign-in. At or after it mailgw_begin_cycle switches the gateway off. Needs approved_mailboxes.';

-- ── 2. the roster says `not_approved` ───────────────────────────────────────────────────────────
-- 0738's body; the one change is the last reason. It is last so a mailbox left out on purpose still says so.
create or replace function public.mailgw_mailbox_roster(p_org uuid)
returns table (user_id uuid, mcleod_logins text[], email text, reason text)
language sql stable security definer set search_path = ''
as $$
  with d as (
    select t.user_id, t.external_id
      from public.tms_dispatchers t
     where t.org_id = p_org and t.is_active and not t.is_system
  ),
  c as (
    select mail_domains, excluded_user_ids, approved_mailboxes from public.mail_gateway_config where org_id = p_org
  )
  select d.user_id,
         array_agg(d.external_id order by d.external_id),
         lower(u.email)::text,
         case
           when m.user_id is null then 'not_member'
           when m.suspended_at is not null then 'suspended'
           when u.email is null then 'no_email'
           when not exists (select 1 from c, unnest(c.mail_domains) x
                             where lower(x) = split_part(lower(u.email), '@', 2)) then 'other_domain'
           when exists (select 1 from c where d.user_id = any (c.excluded_user_ids))
             or exists (select 1 from public.mail_gateway_list l
                         where l.org_id = p_org and l.kind = 'removed' and l.mailbox = lower(u.email)) then 'left_out'
           when exists (select 1 from c where c.approved_mailboxes is not null
                                          and not (lower(u.email) = any (c.approved_mailboxes))) then 'not_approved'
         end
    from d
    join auth.users u on u.id = d.user_id
    left join public.memberships m on m.user_id = d.user_id and m.org_id = p_org
   where d.user_id is not null
   group by d.user_id, u.email, m.user_id, m.suspended_at
  union all
  select null::uuid, array[d.external_id], null::text, 'not_linked'
    from d
   where d.user_id is null;
$$;

-- ── 3. an added mailbox off the approved list is not listed ─────────────────────────────────────
-- 0738's body; the one change is the approval clause on `added`. Derived rows are already filtered by the roster.
create or replace function public.mailgw_mailbox_list(p_org uuid)
returns table (mailbox text, owner_user_id uuid, purposes text[], derived boolean)
language sql stable security definer set search_path = ''
as $$
  with c as (
    select array(select lower(x) from unnest(mail_domains) x) as domains, approved_mailboxes
      from public.mail_gateway_config where org_id = p_org
  ),
  derived as (
    select d.mailbox, d.owner_user_id, array['broker_mail']::text[] as purposes
      from public.mailgw_derived_mailboxes(p_org) d
  ),
  added as (
    select l.mailbox,
           case when owner_ok then l.owner_user_id end as owner_user_id,
           array(select p from unnest(l.purposes) p where p <> 'broker_mail' or owner_ok order by p) as purposes
      from public.mail_gateway_list l
      cross join c
      cross join lateral (select exists (select 1 from public.memberships m
                                          where m.org_id = p_org and m.user_id = l.owner_user_id and m.suspended_at is null) as owner_ok) o
     where l.org_id = p_org and l.kind = 'added'
       and split_part(l.mailbox, '@', 2) = any (c.domains)
       and (c.approved_mailboxes is null or l.mailbox = any (c.approved_mailboxes))
  )
  select coalesce(d.mailbox, a.mailbox),
         coalesce(d.owner_user_id, a.owner_user_id),
         array(select distinct p from unnest(coalesce(d.purposes, '{}') || coalesce(a.purposes, '{}')) p order by p),
         d.mailbox is not null
    from derived d
    full join added a on a.mailbox = d.mailbox
   where d.mailbox is not null or cardinality(a.purposes) > 0
   order by 1;
$$;

-- ── 4. the cycle: the date is enforced, and handed to the gateway ───────────────────────────────
-- 0738's body; the changes are the expiry block and the `secret_sign_in_until` key on every answer.
create or replace function public.mailgw_begin_cycle(p_commit text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c public.mail_gateway_config := public.mailgw_config();
  v_cycle uuid := gen_random_uuid();
  v_taken int;
  v_list jsonb;
  v_idle jsonb;
begin
  v_idle := jsonb_build_object('cycle_id', null, 'enabled', c.enabled, 'body_reading', c.body_reading,
    'mail_domains', '[]'::jsonb, 'mailboxes', '[]'::jsonb, 'cursors', '[]'::jsonb,
    'probe_unlinked', '[]'::jsonb, 'known_sender_domains', '[]'::jsonb, 'canary_due', false,
    'secret_sign_in_until', c.secret_sign_in_until);
  if not c.enabled then return v_idle; end if;
  -- D-BMR16: the workaround's date has passed — off, with the reason the owner reads in `db-login.sh check`.
  if c.secret_sign_in_until is not null and c.secret_sign_in_until <= now() then
    update public.mail_gateway_config
       set enabled = false, disabled_reason = 'D-BMR16: the secret sign-in''s end date passed', updated_at = now()
     where org_id = c.org_id;
    return v_idle || jsonb_build_object('enabled', false);
  end if;
  update public.mail_gateway_config
     set lease_cycle_id = v_cycle, lease_until = now() + interval '55 seconds'
   where org_id = c.org_id and (lease_until is null or lease_until < now());
  get diagnostics v_taken = row_count;
  if v_taken = 0 then return v_idle; end if;

  insert into public.mail_gateway_cycles (id, org_id, commit)
  values (v_cycle, c.org_id, case when p_commit ~ '^[0-9a-f]{7,40}$' then p_commit end);

  select coalesce(jsonb_agg(jsonb_build_object('mailbox', l.mailbox, 'owner_user_id', l.owner_user_id, 'purposes', to_jsonb(l.purposes))
                            order by l.mailbox), '[]'::jsonb)
    into v_list
    from public.mailgw_mailbox_list(c.org_id) l;

  -- Listed now → linked (owner and purposes refreshed, unlink cleared); held before but not now → unlinked once.
  insert into public.mail_gateway_mailboxes as mb (org_id, mailbox, owner_user_id, purposes)
  select c.org_id, x.mailbox, x.owner_user_id, array(select jsonb_array_elements_text(x.purposes))
    from jsonb_to_recordset(v_list) as x(mailbox text, owner_user_id uuid, purposes jsonb)
  on conflict (org_id, mailbox) do update
     set owner_user_id = excluded.owner_user_id, purposes = excluded.purposes, unlinked_at = null,
         state = case when mb.state = 'still_connected_after_unlink' then 'connected' else mb.state end;
  update public.mail_gateway_mailboxes mb
     set unlinked_at = now()
   where mb.org_id = c.org_id and mb.unlinked_at is null
     and mb.mailbox not in (select x->>'mailbox' from jsonb_array_elements(v_list) x);

  return jsonb_build_object(
    'cycle_id', v_cycle,
    'enabled', true,
    'body_reading', c.body_reading,
    'mail_domains', to_jsonb(c.mail_domains),
    'mailboxes', v_list,
    'cursors', coalesce((select jsonb_agg(jsonb_build_object('mailbox', k.mailbox, 'folder_id', k.folder_id,
                                   'folder_role', k.folder_role, 'delta_link', k.delta_link))
                           from public.mail_gateway_cursors k
                           join public.mail_gateway_mailboxes mb on mb.org_id = k.org_id and mb.mailbox = k.mailbox
                          where k.org_id = c.org_id and mb.unlinked_at is null), '[]'::jsonb),
    -- While the approved list is in force, no unlinked mailbox is probed: the probe asks Microsoft whether a
    -- mailbox left the dispatch group, which under the EFS grant is always "no" — so it would only be a call
    -- on a mailbox nobody approved.
    'probe_unlinked', coalesce((select jsonb_agg(mb.mailbox order by mb.mailbox)
                                  from public.mail_gateway_mailboxes mb
                                 where c.approved_mailboxes is null
                                   and mb.org_id = c.org_id and mb.unlinked_at > now() - interval '30 days'
                                   and (mb.last_probe_at is null or mb.last_probe_at < now() - interval '1 day')), '[]'::jsonb),
    'known_sender_domains', coalesce((select jsonb_agg(distinct m.from_domain)
                                        from public.broker_mail_messages m
                                       where m.org_id = c.org_id and m.match_state = 'one' and m.from_domain is not null
                                         and m.received_at > now() - interval '45 days'), '[]'::jsonb),
    'canary_due', c.canary_checked_at is null or c.canary_checked_at < now() - interval '1 day',
    'secret_sign_in_until', c.secret_sign_in_until);
end $$;
