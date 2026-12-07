# RW-M1 — the mail gateway's one list with purposes, and the repair-bill inbox · 2026-12-07

Lane M (Chat 2), REPAIR-WORKER-PLAN §4c D-RW22/D-RW23, §4d D-RW29 A4 / Q-RW14 (a), D-RW30's RW-M1 row.
Migration **0738** (number assigned by MAIN; reserved as 0734, renumbered by MAIN on 2026-12-07 after 0735 merged first). Migration-only PR; nothing reads the new objects from app code yet.

## What was built

`supabase/migrations/0738_mail_reading_list_and_bill_inbox.sql`:

- **`mail_gateway_list`** — the admin's edits: mailboxes `added` with purposes (`broker_mail`, `repair_bills`) and
  mailboxes `removed` (derived or added). Dispatchers stay derived (Q-RW11 (b)); they are not copied here.
- **`mail_gateway_list_events`** — append-only audit, one row per change with its person (`added`, `changed`,
  `removed`, `restored`). A no-op writes nothing.
- **Admin door:** `mail_gateway_set_mailbox(org, actor, mailbox, purposes, owner)` and
  `mail_gateway_remove_mailbox(org, actor, mailbox, removed)`, service_role only; each writes its audit event in the
  same statement. Table grants stay the platform's (0413, `client-table-privileges.test.mjs`): RLS with no policy
  refuses every client, and no API `.from()` writes either table (`lint:table-writers` would name one).
- **`mailgw_mailbox_list(org)`** — the one list: derived dispatchers (`broker_mail`) ∪ added rows, minus removals,
  inside `mail_domains`; same address merges (union of purposes, the dispatcher stays the owner). An added
  `broker_mail` mailbox needs an active member as owner; if the owner leaves or is suspended, that row loses
  `broker_mail` and keeps `repair_bills`.
- **`mail_gateway_mailboxes.purposes`** (default `{broker_mail}`, true of every existing row) — refreshed by
  `mailgw_begin_cycle` each run, so door functions check a column instead of re-deriving the list.
- **`mailgw_begin_cycle`** returns each mailbox with `purposes`. **`mailgw_record_messages`** (0656's body) now
  refuses a mailbox without `broker_mail`. **`mailgw_mailbox_roster`** says `left_out` for an address-keyed removal too.
- **`mail_attachment_inbox`** (bytea) + **`mailgw_record_attachment`**, executable by `mail_gateway` only; refuses a
  mailbox without `repair_bills` (42501); the table's CHECKs refuse any type but PDF/image and anything empty or over
  25 MB (23514). SHA-256 is computed by the database. Unique `(org, internet_message_id, sha256)`; a repeat is a no-op.

Also in the PR, because gates require them: `scripts/table-modules.json` (owner + lifecycle), `supabase/schema.generated.sql` (regenerated),
`supabase/tests/rls.test.mjs` (two seeds), `docs/ARCHITECTURE.md` (broker-mail had no row; now it does, with all
twelve tables), and `supabase/tests/mail-gateway-door.test.mjs` (the door is now nine functions; the mailbox shape
gained `purposes`).

## Proven by

- `supabase/tests/mail-reading-list.test.mjs` — 66 cases, all pass locally, among them
  "an added mailbox appears in the cycle's list with its purpose and no owner",
  "a removed derived mailbox is not in the cycle's list (its added purpose went with it)",
  "a browser role can neither write the list nor its events (RLS, no policy)",
  "a dispatcher's (broker_mail) mailbox is refused an attachment (42501, D-RW23)",
  "a repair_bills mailbox can never become broker-mail rows (record_messages refuses, 42501)",
  "the same SHA-256 of the same message again is a no-op",
  "one byte over 25 MB is refused (23514)".
- `supabase/tests/mail-gateway-door.test.mjs` — 130 pass (three cases updated: the ninth door function, and the mailbox shape's `purposes`).
- `supabase/tests/rls.test.mjs` — 1036 pass; "tenant isolation: mail_attachment_inbox leaks nothing to another org"
  and the same for `mail_gateway_list` / `mail_gateway_list_events` (the seeder pins the new tables).

## Facts verified, with their source

| Fact | Source |
|---|---|
| Intake refuses above 25 MB = 26,214,400 bytes | `packages/shared/src/documentReadingContract.ts:186` `INTAKE_LIMITS.maxBytes`; matrix compares the CHECK with it |
| The file types intake reads (15 MIME labels: PDF + 7 image formats) | `packages/shared/src/documentFormats.ts:24` `FORMAT_MIMES`; matrix compares the CHECK with it |
| Intake decides the format from the bytes, not the label | `apps/api/src/modules/document-reading/intake/intake.ts:149,161` (D-DR13) |
| `intakeStoredBytes(admin, env, orgId, {bytes, profile, requestedBy})` dedupes on SHA-256 per org | `apps/api/src/modules/document-reading/intake/storedBytes.ts:27-52` |
| graphFolder's PDF cap is the same 25 MB | `apps/api/src/lib/graphFolder.ts:39` |
| The gateway's role: 15 s statement_timeout, connection limit 3 | `supabase/migrations/0643_mail_gateway_door.sql:67-68` |
| `mailgw_record_messages`'s current body (copied, plus one condition) | `supabase/migrations/0656_broker_mail_drafts.sql:140-205` |
| `mailgw_begin_cycle`'s current body (copied, list read once) | `0643_mail_gateway_door.sql:231-291`, not redefined since (grep of 0644–0733) |
| The gateway parses begin_cycle with a non-strict `z.object`; `owner_user_id` is `recordId()` (non-null) | `packages/shared/src/brokerMailContract.ts:111-127` |
| The gateway reads every mailbox in `mailboxes` for broker mail | `apps/mail-gateway/src/runCycle.ts:61,72-84` |
| `excluded_user_ids` is written by the owner-run seed | `infra/mail-gateway/db-login.sh:155-160` |
| The API calls `broker_mail_set_left_out` and reads `mailgw_mailbox_roster` | `apps/api/src/modules/broker-mail/brokerMailAdmin.ts:124`, `brokerMailList.ts:64` |
| `sha256(bytea)` exists in the database and agrees with Node's | Postgres ≥ 11 built-in; production is 17.11 (BROKER-MAIL-READER-PLAN P0 log); matrix compares with `node:crypto` |
| The gateway has never run in production (0 config rows, 0 cycles) | MAIN's pre-build audit, D-RW29 A3 (production, read-only, 2026-12-07) |

## Choices made at build

- **First `ci:local` found two things, both fixed before push:** (1) shared contract constants naming `purposes`
  were a reader of the new column in the same merge (`lint:migration-ordering`), so the contract's words move to
  RW-M2 with their first reader and this matrix states them once; (2) revoking table privileges broke the 0413
  rule that client roles keep exactly the four RLS-governed privileges and service_role all eight, so the
  "audited by construction" claim rests on the door functions + RLS + `lint:table-writers`, not on grants.

- **`excluded_user_ids` is not folded yet.** The address-keyed removal is the general rule, but the owner-run
  `db-login.sh seed` still writes the column and the API's "Leave out" still calls `broker_mail_set_left_out`. Both
  keep working; the roster honours both. RW-M2 moves Settings to `mail_gateway_remove_mailbox`; the fold (array →
  removal rows) and the column drop follow once `seed` writes rows. `infra/mail-gateway/` is not lane M's file:
  RW-M2 asks MAIN for it.
- **The cycle schema is not changed here.** `mailGatewayCycleStartSchema` gains `purposes` and a nullable owner in
  RW-M2, together with the gateway that reads them. Until then no row can be added (the API caller is RW-M2's), so
  today's gateway never sees an owner-less mailbox.
- **Removal replaces an addition.** Removing an address that was added drops its purposes; taking the removal back
  deletes the row, so a derived mailbox is read again as `broker_mail` only and an added one must be added again.
- **The inbox has no retention rule** (manifest says why): RW-M2's mover deletes each row once intake has it; a
  timed purge would hide a stuck mover by losing the bill.
- **Stated limit:** `mailgw_claim_drafts` (0656) checks only that a mailbox is listed, not that it keeps
  `broker_mail`. It matters only if an admin takes `broker_mail` off an ADDED mailbox while a draft is queued.
  RW-M2 adds the purpose check there.

## For other lanes

- **Lane B (RW-B3):** the inbox row is `(org_id, mailbox, internet_message_id, received_at, file_name, content_type,
  size_bytes, sha256, bytes)`. RW-M2's mover hands these to `intakeStoredBytes` and then calls lane B's bill-run
  opener; the signature is agreed via the owner → MAIN and written in RW-M2's log. The inbox is not a dedupe
  ledger: a re-read after a crash can land a purged bill again, which `repair_bill_mails` settles once.

## Blockers

None for RW-M1. RW-M2's live read stays BLOCKED on RB7 (IT's P0); it builds against the Graph fake.
