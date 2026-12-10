-- RW-B (REPAIR-WORKER-PLAN; lane B audit finding B#3, MAIN ruling 2026-12-10 Q1, migration 0770 reserved for lane B):
-- a bill the worker hands to a person names the Follow-ups case it went to, so the desk can list every bill on that
-- case — one line per bill, with its reason, file, invoice and amount — instead of one detail the next bill overwrites.
--
-- ── WHAT IS THE GAP ──────────────────────────────────────────────────────────────────────────────────
-- A `repair_bills` hand-off opens (or joins) a Follow-ups case through `followups.open_case`. `follow_ups` (0653/0695)
-- has no detail column, and a second bill on the same subject that day JOINS the same case (D-ORC8, audit finding
-- #7), so a detail written onto the case would be overwritten by the next bill. The reason, the file and the
-- document source are already on this ledger, and the invoice and amount on the bill's read — what is missing is
-- only which case each row went to.
--
-- ── WHAT ─────────────────────────────────────────────────────────────────────────────────────────────
-- `follow_up_id` — the case the row's hand-off went to — on the ledger, the lane's own table. `open_case`'s contract
-- stays as it is (MAIN 12-10: this replaces B#3's `detail` field). The worker writes it in the same update that settles
-- the row `handed_off`, from the case id its own succeeded `open_case` action returned (`{ caseId }`); 0743's guard
-- already makes a settled row final, so the case a bill went to never changes afterwards.
--   - Only a `handed_off` row names a case (CHECK). It may be null there: rows settled before this, and a hand-off
--     whose action recorded no case id, still settle.
--   - The case must be this row's organization's (trigger, RB005) — the API reads with the service role, which
--     bypasses RLS, so the database refuses a cross-org link rather than trusting every writer to filter.
--   - Plain reference, as 0681's `breakdowns.follow_up_id`: nothing deletes a Follow-ups case, and an organization's
--     deletion cascades both tables.
--   - The desk's read is "every row of this org naming this case": the partial index below.
--
-- The trigger is separate from 0743/0761's guard on purpose: replacing the guard here would restate 0761's column
-- list and tie the two migrations together for no gain.
--
-- ⚠ DEPLOY WINDOW: a nullable column, a CHECK every existing row satisfies (none names a case), an index and a new
-- trigger. Nothing reads or writes `follow_up_id` in this merge; the worker's write and the desk's read follow in a
-- later one, after this is on staging (lint:migration-ordering).
--
-- Error codes (0743's and 0761's, plus): RB005 the case is not this org's.
--
-- Rollback (only while no row names a case): `drop trigger trg_repair_bill_mails_follow_up on
-- public.repair_bill_mails; drop function public.guard_repair_bill_mails_follow_up(); drop index
-- public.repair_bill_mails_follow_up_idx; alter table public.repair_bill_mails drop column follow_up_id;`

alter table public.repair_bill_mails
  add column if not exists follow_up_id uuid references public.follow_ups(id);

alter table public.repair_bill_mails drop constraint if exists repair_bill_mails_follow_up_when_handed_off;
alter table public.repair_bill_mails add constraint repair_bill_mails_follow_up_when_handed_off
  check (follow_up_id is null or state = 'handed_off');

comment on column public.repair_bill_mails.follow_up_id is
  '0770 (lane B audit B#3): the Follow-ups case this row''s hand-off went to, from the open_case action''s caseId; written with the handed_off settle, final after it, null otherwise. The desk lists every row naming a case.';

create index if not exists repair_bill_mails_follow_up_idx
  on public.repair_bill_mails (org_id, follow_up_id) where follow_up_id is not null;

-- ── the case must be this organization's ──────────────────────────────────────────────────────────────
create or replace function public.guard_repair_bill_mails_follow_up()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.follow_up_id is not null
     and (tg_op = 'INSERT' or new.follow_up_id is distinct from old.follow_up_id)
     and not exists (select 1 from public.follow_ups f where f.id = new.follow_up_id and f.org_id = new.org_id) then
    raise exception 'repair_bill_mails %: follow-up % is not this organization''s', new.id, new.follow_up_id
      using errcode = 'RB005';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_repair_bill_mails_follow_up() from public, anon, authenticated;

drop trigger if exists trg_repair_bill_mails_follow_up on public.repair_bill_mails;
create trigger trg_repair_bill_mails_follow_up before insert or update of follow_up_id on public.repair_bill_mails
  for each row execute function public.guard_repair_bill_mails_follow_up();
