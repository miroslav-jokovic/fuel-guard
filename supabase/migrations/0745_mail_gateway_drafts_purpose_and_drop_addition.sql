-- RW-M3 (REPAIR-WORKER-PLAN D-RW22, §4e's 0745 reservation): the draft door re-checks the `broker_mail` purpose
-- itself, and the admin gets a door that deletes only an ADDITION to the mail gateway's list.
--
-- ── 1. WHY `mailgw_claim_drafts` RE-CHECKS THE PURPOSE ──────────────────────────────────────────────
-- A reply draft is written into a dispatcher's own Outlook (0656, D-BMR11). That is broker mail's act and nothing
-- else's. Since 0738 a mailbox the gateway reads can be read for `repair_bills` alone, and a mailbox can LOSE
-- `broker_mail` after a draft was queued, because:
--   · its added owner is suspended (0738 keeps `repair_bills` and drops `broker_mail`; fails closed);
--   · the admin changes its purposes.
-- 0656's body asks only "is the mailbox linked" (`mail_gateway_mailboxes.unlinked_at is null`). So it would hand
-- such a queued draft to the gateway, or ask it to remove an old one. RW-M2's gateway refuses both before any
-- request (`runDrafts` gets the broker-mail set as its allowed set). A rule held only by the caller is held by one
-- line of code, so the door now asks the same question of `mail_gateway_mailboxes.purposes`. 0738 copies purposes
-- into that column every cycle, and the other door functions already read it (`mailgw_record_messages`,
-- `mailgw_record_attachment`).
-- A draft the door no longer hands out is not moved to a new state. The existing 30-minute rule expires it and
-- clears its text, the same end as any draft no run took. A draft already in Outlook stays there, and so does the
-- owner's mailbox: 360 removes a draft only in a mailbox it reads for broker mail.
-- 0656's body is otherwise unchanged; the purpose test is added on the two joins and nowhere else.
--
-- ── 2. WHY A SECOND LIST DOOR ───────────────────────────────────────────────────────────────────────
-- 0738's `mail_gateway_remove_mailbox(…, p_removed)` has two words:
--   · `true` writes a `removed` row, which hides the whole address;
--   · `false` deletes a `removed` row (takes the removal back).
-- Neither word means "take away what the admin ADDED and leave the address as it would be without it". On a
-- dispatcher's own address with `repair_bills` added, `true` would stop their broker mail too. RW-M2's API
-- therefore calls `true` then `false`, which writes "removed" then "restored" to the audit. A cycle that starts
-- between the two calls skips that mailbox for one minute. And since 0741 the API has had to ask the roster, not
-- the list, whether an address is a dispatcher's.
-- `mail_gateway_drop_addition` deletes the row only when it is an addition:
--   · audited once as `removed`, carrying the purposes that went;
--   · a `removed` row is left alone, so this door can never take a removal back;
--   · no row at all is a no-op.
-- It returns whether an addition was dropped, so the API needs no read before it. 0738's door is kept as it was,
-- because today's API calls it, and in a release new schema serves old code for the deploy minutes
-- (MIGRATION-DISCIPLINE §the-deploy-window). Its first caller ships in a later merge (`lint:migration-ordering`).
--
-- Errors (as 0738's doors): P0002 no mail gateway config for the org; 22023 the actor is not a member, or the
-- mailbox is not an email address.
--
-- Old code meets this safely: one body replaced with the same signature and the same answer shape (fewer drafts in
-- it, never more), and one new function nothing calls yet.
--
-- cross-module-waiver: the new door READS org's `memberships` (the actor check, as 0738's doors do); it WRITES only
-- broker-mail's own `mail_gateway_list` and `mail_gateway_list_events`.
--
-- Rollback: restore 0656's body of `mailgw_claim_drafts`, then
-- `drop function public.mail_gateway_drop_addition(uuid, uuid, text);`.

-- ── 1. the draft door asks for broker_mail itself ───────────────────────────────────────────────
create or replace function public.mailgw_claim_drafts(p_cycle uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_org uuid := public.mailgw_require_lease(p_cycle);
  v_create jsonb; v_remove jsonb;
begin
  update public.broker_mail_drafts d
     set state = 'answered_first', draft_text = null, completed_at = now()
    from public.broker_mail_messages m
   where d.org_id = v_org and m.id = d.message_id and m.org_id = v_org
     and d.state in ('queued', 'claimed') and m.thread_state <> 'waiting';
  update public.broker_mail_drafts d
     set state = 'expired', draft_text = null, completed_at = now()
   where d.org_id = v_org and d.state in ('queued', 'claimed') and d.requested_at < now() - interval '30 minutes';

  with picked as (
    select d.id from public.broker_mail_drafts d
      join public.mail_gateway_mailboxes mb on mb.org_id = d.org_id and mb.mailbox = d.mailbox and mb.unlinked_at is null
                                           and 'broker_mail' = any (mb.purposes)
     where d.org_id = v_org
       and (d.state = 'queued' or (d.state = 'claimed' and d.claimed_at < now() - interval '2 minutes'))
     order by d.requested_at
     limit 20
     for update of d skip locked
  ), claimed as (
    update public.broker_mail_drafts d
       set state = 'claimed', claimed_at = now(), claim_cycle_id = p_cycle
      from picked where d.id = picked.id
    returning d.id, d.mailbox, d.message_id, d.draft_text
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'draft_id', c.id, 'mailbox', c.mailbox, 'text', c.draft_text,
           'internet_message_id', m.internet_message_id, 'conversation_id', m.conversation_id)), '[]'::jsonb)
    into v_create
    from claimed c join public.broker_mail_messages m on m.id = c.message_id and m.org_id = v_org;

  select coalesce(jsonb_agg(jsonb_build_object('draft_id', d.id, 'mailbox', d.mailbox, 'graph_draft_id', d.graph_draft_id)), '[]'::jsonb)
    into v_remove
    from (select d.* from public.broker_mail_drafts d
            join public.broker_mail_messages m on m.id = d.message_id and m.org_id = v_org
            join public.mail_gateway_mailboxes mb on mb.org_id = d.org_id and mb.mailbox = d.mailbox and mb.unlinked_at is null
                                                 and 'broker_mail' = any (mb.purposes)
           where d.org_id = v_org and d.state = 'in_outlook'
             and m.thread_state = 'answered_by_owner' and m.answered_at > d.in_outlook_at
           order by d.in_outlook_at limit 20) d;

  return jsonb_build_object('create', v_create, 'remove', v_remove);
end $$;

comment on function public.mailgw_claim_drafts(uuid) is
  '0656 (D-BMR11), 0745 (RW-M3): the gateway''s draft work for one run — drafts to create (text + the email''s ids) and drafts 360 made that the owner answered past (to remove), only for linked mailboxes read for broker_mail. Drops drafts that can no longer be made. Executable only by mail_gateway.';

-- ── 2. the admin drops an addition, and only an addition ────────────────────────────────────────
create or replace function public.mail_gateway_drop_addition(p_org uuid, p_actor uuid, p_mailbox text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_mailbox text := lower(btrim(coalesce(p_mailbox, '')));
  v_prev public.mail_gateway_list;
begin
  if not exists (select 1 from public.mail_gateway_config where org_id = p_org) then
    raise exception 'mail reading: no mail gateway config for this org' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_actor) then
    raise exception 'mail reading: % is not a member of this org', p_actor using errcode = '22023';
  end if;
  if v_mailbox !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_mailbox) > 320 then
    raise exception 'mail reading: % is not an email address', v_mailbox using errcode = '22023';
  end if;
  select * into v_prev from public.mail_gateway_list where org_id = p_org and mailbox = v_mailbox for update;
  if not found or v_prev.kind <> 'added' then return false; end if;
  delete from public.mail_gateway_list where org_id = p_org and mailbox = v_mailbox;
  insert into public.mail_gateway_list_events (org_id, mailbox, action, purposes, owner_user_id, actor_user_id)
  values (p_org, v_mailbox, 'removed', v_prev.purposes, v_prev.owner_user_id, p_actor);
  return true;
end $$;

revoke all on function public.mail_gateway_drop_addition(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.mail_gateway_drop_addition(uuid, uuid, text) to service_role;

comment on function public.mail_gateway_drop_addition(uuid, uuid, text) is
  '0745 RW-M3 (D-RW22): the admin takes away an ADDED mailbox (its purposes and owner) and nothing else — a derived dispatcher on the same address stays read; a removal is never taken back here. Audited once as removed with the purposes that went. Returns whether an addition was dropped. service_role only, after the API''s admin check.';
