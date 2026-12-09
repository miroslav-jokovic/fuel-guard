# RW-M3 / RW-M3b — the draft door asks for broker mail, and the admin drops only an addition · 2026-12-08

Lane M (Chat 2). REPAIR-WORKER-PLAN §4e's 0745 reservation (D-RW43's line), D-RW45 (read 0741 first), D-RW46
(migrations merge in ascending order). RW-M3 = migration 0745, PR 3164, merged by MAIN as bfba01629, on staging (run
48188466971). RW-M3b = this PR, no migration, approved by MAIN 2026-12-08.

## What was built

**0745, `mailgw_claim_drafts` (0656's body + one test on its two mailbox joins).**
- It hands out drafts to create, and asks for drafts to be removed, only for a linked mailbox whose
  `mail_gateway_mailboxes.purposes` contains `broker_mail`.
- Before 0745 the door asked only `unlinked_at is null`. Since 0738 a mailbox can stay linked and lose broker mail:
  - its added owner is suspended (0738 keeps `repair_bills`, drops `broker_mail`);
  - the admin changes its purposes.

  RW-M2's gateway already refused such a draft (`runDrafts` gets the broker-mail set). The database now holds the
  rule as well, so it no longer rests on one line of gateway code.
- A draft the door no longer hands out keeps its state. 0656's 30-minute rule expires it and clears its text.

**0745, `mail_gateway_drop_addition(p_org, p_actor, p_mailbox) → boolean`, service_role only.**
- It deletes the list row only when the row is an addition.
- It writes one `removed` event carrying the purposes and owner that went.
- A `removed` row is left alone, so it can never take a removal back. No row is a no-op. Both answer false.
- Its refusals are 0738's: P0002 when the org has no config, 22023 for a non-member actor or a non-address.
- 0738's two-word door is kept, because RW-M2's API still called it during the deploy window.

**RW-M3b, the API (`broker-mail/mailReadingList.ts` `removeListedMailbox`).** It makes one call to
`mail_gateway_drop_addition`, replacing RW-M2's `removed` → `restored` pair. That pair had three faults:
- it wrote two audit rows;
- it skipped the mailbox for a minute between the two calls;
- since 0741 it had to ask the roster whether the address was a dispatcher's.

It still reads the row first, for the Settings audit's "before" and the 404. A `false` from the door (another admin
dropped it in between) is the same 404 and writes no audit row.

## Facts verified, with their source

- **0656** `mailgw_claim_drafts`: the picked and the remove sub-selects join `mail_gateway_mailboxes … and
  mb.unlinked_at is null`, with no purpose test (`0656_broker_mail_drafts.sql:228–255`).
- **0738** copies purposes onto `mail_gateway_mailboxes` every cycle (`mailgw_begin_cycle`). Its `added` CTE drops
  `broker_mail` when the owner is not an active member. The matrix proves it: "an added mailbox whose owner is
  suspended loses broker_mail and keeps repair_bills (fails closed)".
- **0738** `mail_gateway_remove_mailbox`: `p_removed=true` upserts kind `removed`, and `false` deletes only a
  `removed` row (`0738_…:446–478`).
- **0741** leaves out of `mailgw_mailbox_list` both an added mailbox off the owner's approved list and a
  `not_approved` dispatcher. Such a mailbox is unlinked, so 0745's purpose test never meets it.
- **The deploy window:** in a release, new schema serves old code (CLAUDE.md, `MIGRATION-DISCIPLINE.md`). So 0738's
  door stays, and the new door's first caller (RW-M3b) merged only after 0745 was on staging.

## Proven by

`supabase/tests/mail-gateway-drafts-purpose.test.mjs` (29 cases), including:
- "the draft for a mailbox no longer read for broker_mail is not handed out, and stays queued with its text";
- "…and it expires the old way after 30 minutes, its text cleared";
- "one in a mailbox no longer read for broker_mail is not: 360 does not write there";
- "Ann is still read for broker mail — derived, the addition gone, no removal row";
- "the drop door never takes a removal back: false, the removed row stays, no event";
- "0738's two-word door still works for today's API (deploy window)".

Run without 0745, the matrix fails the four claim cases. The old body hands out the suspended owner's draft and asks
to remove the other one.

`apps/api/src/modules/broker-mail/routes.test.ts`:
- "removes an added mailbox with ONE call to 0745's drop door — a dispatcher's own address included, no
  removed→restored pair";
- "a mailbox not on the list, or one another admin dropped first (the door answers false), is 404 with no audit row".

## Still open (not this step)

- **PARKED (MAIN):** folding `excluded_user_ids` into `removed` rows (`infra/mail-gateway/db-login.sh`) waits until
  the gateway runs (RB7).
- After RW-M3b nothing in the API calls 0738's `mail_gateway_remove_mailbox`. Dispatchers are still left out through
  `broker_mail_set_left_out` (`excluded_user_ids`). The door stays as the natural home of the parked fold
  ("remove a derived dispatcher" as a `removed` row). Dropping it is that fold's decision, not this step's.
