-- Silvicom 360 — 0717: a driver text's ledger row is written BEFORE the text goes, and Telnyx's id is set on it
-- once afterwards; and a consent's `driver_id` moves only inside the roster merge
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC14, D-ORC72b; coordinator audit 2026-12-04, B3).
--
-- ── WHAT GAP (B3, "double text") ─────────────────────────────────────────────────────────────────────
-- `textDriver` looked for its `driver_sms:<messageId>` ledger row, then called Telnyx, then wrote the row —
-- non-strict, after the answer. Two runs of the same action at once (a retried worker, two consumers) both
-- found no row and both texted the driver. `messageDriver` already does it the safe way round: the row first,
-- strict, then the send. A text cannot do that today for one reason: `communications` is never edited (CM010),
-- so a row written before Telnyx answers can never learn Telnyx's message id — and the delivery receipt
-- (`recordDriverSmsReceipt`) finds its row by that id.
--
-- ── THE CHANGE ───────────────────────────────────────────────────────────────────────────────────────
-- `provider_message_id` may be set ONCE, from null, and nothing else with it. Everything else about a message
-- stays unchangeable; a set id is never changed or cleared. Who claims the send is decided by the ledger's own
-- once-per-key event (`record_communication_event` with key `send:attempt`, already locked per message), so no
-- new function is needed: the caller whose attempt event is written sends; any other caller answers `replayed`.
--
-- ── AND (audit SHOULD-FIX): 0713's consents move only inside the merge ─────────────────────────────
-- 0713 let ANY update that changes only `driver_id` through, so a stray service-role UPDATE could move a person's
-- consent to another driver. The move is now allowed only when `merge_driver_v2` is on the call stack. Why the
-- stack and not 0264's `fuelguard.merging_driver` flag: the merge sets that flag only around its final driver
-- delete, AFTER the moves (0264 lines 166–172), so a flag check refuses the merge itself. Reading the stack
-- (`GET DIAGNOSTICS … PG_CONTEXT`) needs no change to the merge, and no caller can fake it short of being the merge.
--
-- ⚠ DEPLOY WINDOW: both are function bodies (create or replace). Old code never sets a provider id after insert
-- and never moves a consent outside the merge, so it is unaffected in either order.
--
-- Rollback: restore 0694's `guard_communications` and 0713's `guard_driver_contact_consents` bodies.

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
  -- The provider's id, learned after the row was written before the send (B3): set once, from empty, alone.
  if old.provider_message_id is null and new.provider_message_id is not null
     and (to_jsonb(new) - 'provider_message_id') = (to_jsonb(old) - 'provider_message_id') then
    return new;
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

create or replace function public.guard_driver_contact_consents()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  stack text;
begin
  if tg_op = 'DELETE' then
    raise exception 'driver contact consents are never deleted' using errcode = 'DC011';
  end if;
  get diagnostics stack = pg_context;
  if (to_jsonb(new) - 'driver_id') is distinct from (to_jsonb(old) - 'driver_id')
     or stack not like '%function merge_driver_v2(%' then
    raise exception 'driver contact consents are never edited' using errcode = 'DC010';
  end if;
  return new;
end;
$$;
