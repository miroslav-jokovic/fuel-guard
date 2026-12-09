# RW-M2 — the gateway reads repair bills, the inbox mover, Settings › Mail reading · 2026-12-07

Lane M (Chat 2), REPAIR-WORKER-PLAN §4c D-RW22/D-RW23, §4d D-RW29 A4 / Q-RW14 (a), D-RW30's RW-M2 row.
No migration. Built on 0738 (RW-M1, merged c234a2fb9, on staging 20:36Z per MAIN's queue).

## What was built

**Gateway (`apps/mail-gateway`).**

- **One new Graph shape, `bill_attachments`** (`graphCalls.ts`; the allowlist is now nine shapes). It has two forms:
  - without an attachment id, the message's attachment list with metadata only (`$select=id,name,contentType,size,isInline`, never `contentBytes`);
  - with one, that file's raw bytes (`/attachments/{id}/$value`).

  The shape is built only for a mailbox in the cycle's `repair_bills` set (`opts.billMailboxes`). A `broker_mail` mailbox is refused in `graphUrl`, before any URL exists, exactly as a mailbox off the list is.
- **Purposes drive the read** (`runCycle.ts`, `mailbox.ts`, the new `bills.ts`). The cycle splits its list into a broker-mail set and a bills set.
  - A `repair_bills` mailbox's **Inbox** messages (not subfolders, not Sent Items) go through `readBillMessage`.
  - A mailbox read only for bills records no envelope and closes no thread.
  - A mailbox read for both shares the Inbox's one cursor, saved after both purposes have finished with the page.
  - Each kept file is fetched alone, so the 512 MB Lambda holds one ≤ 25 MB file at a time.
- **What is kept.** A file is kept when all of these hold:
  - Graph calls it a `fileAttachment`;
  - it is not inline;
  - Graph's `size` is ≤ `INTAKE_LIMITS.maxBytes`;
  - its BYTES sniff as a PDF or image (`sniffFormat`, intake's own sniff). The stored type is that format's canonical mime, never the sender's declaration.

  Refused files are counted (`bill_files_skipped`), never logged by name.
- **Drafts are broker mail's.** `runDrafts` now gets the broker-mail set as its allowed set, so a draft for a mailbox not read for broker mail is refused before any request. This is the gateway half of the purpose re-check `mailgw_claim_drafts` lacks (see Open).
- **Door.** `Door.recordAttachment` → `mailgw_record_attachment`. 23514 (the table's CHECKs) becomes `AttachmentRefused`, a counted skip. 57014 (statement timeout) becomes `AttachmentTimedOut`, also counted, so that one file can never hold the Inbox cursor on its page every minute.
- **Contract.**
  - `MAIL_GATEWAY_PURPOSES`, `MAIL_GATEWAY_LIST_KINDS` and `MAIL_GATEWAY_LIST_ACTIONS` are now in `brokerMailContract.ts`; `mail-reading-list.test.mjs` imports them instead of restating them.
  - The cycle's mailboxes carry `purposes` (default `["broker_mail"]`, which is what a database before 0738 means) and a nullable `owner_user_id`.
  - There are four new cycle counts (`bill_messages_read`, `bill_files_stored`, `bill_files_skipped`, `bill_files_timed_out`). `mailgw_end_cycle` keeps any numeric key (0643), so no migration was needed.

**API mover (`apps/api/src/modules/broker-mail/billInboxMover.ts`).** `moveBillInbox(admin, env, orgId, { open })` works row by row:

1. List the org's inbox rows WITHOUT bytes.
2. Fetch one row's bytes.
3. `intakeStoredBytes(profile "repair_bill")`.
4. Check that intake's SHA-256 equals the one the database computed on the way in.
5. Call the injected opener.
6. Delete the row.

Every failure keeps the row (intake, opener, a damaged row, a throw), and the run goes on to the next row. Every query names the org. It is exported from the module index for lane B and is **not scheduled** (see Blocked).

**Settings › Mail reading** (formerly Broker mail; same route, same surface key `admin.settings.broker-mail`, new label).

- A new **Other mailboxes** list (`MailReadingAddedList.vue`) shows, for each mailbox the admin added:
  - what it is read for;
  - whose it is;
  - Graph's word on it ("Not connected" + "Ask IT to add <mailbox> to the mail group.").
- It has an add/change drawer (`MailReadingAddDrawer.vue`) and Remove.
- The API's `POST /api/broker-mail/list` and `POST /api/broker-mail/list/remove` (`mailReadingRoutes.ts`, `mailReadingList.ts`) go through 0738's two doors and are also on the Audit page.
- "Read for" is the gateway's own list (`mailgw_mailbox_list`), so it cannot disagree with what is read.
- Dispatchers stay derived and are left out on their own list, as before. One mechanism per kind of mailbox.
- **Removing an addition on a dispatcher's own address.** 0738's remove door has two words:
  - "removed" hides the whole address, which would stop that dispatcher's broker mail;
  - "take the removal back" deletes the row.

  So the API calls both in turn, which deletes the addition and leaves the derived reading alone. The list's audit shows "removed" then "restored". A cycle starting between the two calls skips that mailbox for one minute. A single-word door would be cleaner; it needs a function change (see Open).

## Vendor facts, verified 2026-12-07 against Microsoft's live docs

- **List attachments** (learn.microsoft.com `message-list-attachments`, v1.0):
  - path: `GET /users/{id | userPrincipalName}/messages/{id}/attachments`;
  - Application permission: `Mail.Read`, the permission the gateway already has;
  - "supports the OData Query Parameters".
- **Get attachment** (`attachment-get`, v1.0): `GET /users/{id}/messages/{id}/attachments/{id}/$value` gets "the raw contents of a file or item attachment"; "Attempting to get the `$value` of a reference attachment returns HTTP 405". Application permission: `Mail.Read`.
- **fileAttachment resource**: `size` (Int32) is "The size in bytes of the attachment"; `isInline` is "true if the attachment is an inline attachment". The docs' examples spell the type both `microsoft.graph.fileAttachment` (list) and `#microsoft.graph.fileAttachment` (get), and `bills.ts` accepts both.
- **Exchange Online limits** (service description, updated 2026-11-23): file attachment size limit 150 MB in Outlook. So attachments over intake's 25 MB can arrive; they are skipped by `size` before any bytes are fetched.

## Timeout proof

`mail_gateway` runs every statement under `statement_timeout = '15s'` (0643 `alter role mail_gateway set statement_timeout`). The added cases in `supabase/tests/mail-reading-list.test.mjs` store a file of exactly 25 MB (`INTAKE_LIMITS.maxBytes`) through `mailgw_record_attachment` and measure the call. Local runs on 2026-12-07:

| form | run 1 | run 2 |
|---|---|---|
| bytes as a binary parameter | 4 792 ms | 3 651 ms |
| bytes as the `\x…` hex text `postgres` sends a Buffer as | 688 ms | 524 ms |

Run alone, both are well under 15 s on PGlite's single-threaded WASM, which is slower than the real server. Inside one `pnpm ci:local` run (twelve suites at once on one laptop), the binary form took **32.6 s**. That number measures the laptop's load, not the function, so the matrix asserts the store and prints the time beside the 15 s budget without failing on wall-clock time. A gate that failed on it would fail on any busy runner. Two stated limits:

1. **PGlite does not enforce `statement_timeout`.** Measured: `pg_sleep(1)` under a 200 ms timeout returned after 1015 ms. So the proof is the measured time asserted under 15 s, not the timeout firing.
2. **The wire is not measured.** PostgreSQL's docs (`runtime-config-client`, `statement_timeout`) say: "In extended query protocol, the timeout starts running when any query-related message (Parse, Bind, Execute, Describe) arrives". The ~50 MB hex Bind therefore counts against the 15 s. Its transfer time from the Lambda to the pooler is measured only on staging, once a bills mailbox is connected (RB7). If it does not fit, the file is counted `bill_files_timed_out` on the heartbeat and stays in Outlook. The run never stalls on it.

**No migration was requested.** The measured database time fits.

## The opener contract (for lane B's RW-B3, via the owner → MAIN)

```ts
// apps/api/src/modules/broker-mail/billInboxMover.ts — exported from modules/broker-mail/index.ts
interface BillArrival {
  orgId: string; mailbox: string; internetMessageId: string; receivedAt: string;
  fileName: string | null; contentType: string; sizeBytes: number;
  sha256: string;   // hex; the database's on the way in, confirmed by intake's
  sourceId: string; // the document_sources row intake made or found for these bytes
}
type OpenRepairBillRun = (admin: SupabaseClient, env: Env, arrival: BillArrival) =>
  Promise<{ ok: true } | { ok: false; error: string }>;
moveBillInbox(admin, env, orgId, { open: OpenRepairBillRun, limit?: number }): Promise<{ moved; kept; errors }>
```

Rules the mover relies on:

1. The opener is **idempotent on (orgId, internetMessageId, sha256)**, B3's ledger key, because a row whose purge failed is moved again.
2. `{ ok: true }` means the bill is durably the bills worker's. Only then is the row deleted.
3. Any `{ ok: false }` or throw keeps the row for the next run.

RW-B3 schedules `moveBillInbox` with its opener, switched off with the bills worker (D-RW18).

## Proven by

- `apps/mail-gateway/src/graphCalls.test.ts`:
  - "has exactly nine call shapes since RW-M2 — a tenth is a decision, made here in a diff";
  - "shape 9 lists a message's attachments without their bytes, and fetches one file's raw bytes";
  - "shape 9 refuses a broker_mail mailbox, and a mailbox off the list, before any URL exists".
- `apps/mail-gateway/src/bills.test.ts`:
  - "a repair_bills mailbox: Inbox only, its PDF and image files stored by their bytes, nothing else";
  - "a broker_mail mailbox's attachments are never asked for — no request names them";
  - "a mailbox read for both: one pass over the Inbox records the broker envelope and stores the bill";
  - "the same file twice stores once; a file the inbox refuses, or whose store times out, is counted, not fatal";
  - "a draft for a mailbox not read for broker mail is refused before any request".
- `apps/mail-gateway/src/graphClient.test.ts`: "answers too_large from Content-Length without reading the body".
- `apps/api/src/modules/broker-mail/billInboxMover.test.ts`:
  - "intake → opener → purge, per row, every query on the one org";
  - "keeps the row when intake fails, when the opener fails, and when the bytes are damaged — and goes on to the next".
- `apps/api/src/modules/broker-mail/routes.test.ts`:
  - "lists each added mailbox with what the gateway reads it for and Graph's word, org-scoped";
  - "removes an added mailbox; on a dispatcher's own address it takes the removal back, so their broker mail stays read".
- `supabase/tests/mail-reading-list.test.mjs` (68 cases) and `mail-gateway-door.test.mjs` (130 cases) both pass.

## Design check (DESIGN-SYSTEM-CONTRACT.md)

The production bundle was built with the tutorial harness's pinned env, served by `serve:web-dist`, signed in as an invented admin of the tutorial world, with `/api/broker-mail/admin` stubbed with invented mailboxes. It was checked at 1440 and 390 in Chromium. Results:

- The headings keep the two sizes: page sections are `text-lg` h2, cards are `text-sm` h3.
- The settings page stays full width.
- Defects found and fixed:
  - **Desk:** Change/Remove were clipped at the table's edge, so they became stacked links.
  - **Phone:** the cards ran 48 px past 390 (438 measured). Graph's word and its hint sat on the card's top line beside the actions. The **dispatchers' list had the same defect before this PR** ("Link" cut off). Both lists now put Graph's word in the card's sentence, and the page measures 390.

  Screenshots: `docs/plans/architecture/screenshots/rw-m2-mail-reading-*.png`.

## Blocked / open

- **BLOCKED-ON: lane B's bill-run opener (RW-B3) — lane B.** The mover is built and tested, but unscheduled. A mover without the opener would purge bills nobody opened.
- **Live read: RB7 (IT finishes the gateway's P0), then IT adds `thomas@silvicominc.com` to the mail group.** Then an admin adds it on Settings › Mail reading for Repair bills.
- **Open (needs a migration number from MAIN, not urgent):**
  1. `mailgw_claim_drafts` re-checks `broker_mail` itself. The gateway already refuses such a draft before any request.
  2. A remove door word that deletes only an addition, replacing the two-call removal above.
- **Open (not lane M's file):** folding `excluded_user_ids` into `removed` rows touches `infra/mail-gateway/db-login.sh`. That is MAIN's call. Until then dispatchers are left out the old way, and only that way.

## 2026-12-08 — merged with main after 0741 (D-BMR16, PR 3155, not a repair-workers PR)

GitHub reported the PR CONFLICTING. origin/main was merged in (not rebased; the branch was pushed). The only textual
conflicts were the role-gated route ceiling (`scripts/api-route-index.mjs`: RW-W2 took it 346 → 349, this PR's two
routes take it 349 → 351) and `docs/api/ROUTES.generated.md`, which was regenerated by `node scripts/api-route-index.mjs`
(`--check`: 351 role-gated routes, ceiling 351), never edited by hand.

**What 0741 does, read from the file.** While the owner's `mail_gateway_config.approved_mailboxes` is set (written
only by `infra/mail-gateway/db-login.sh approve`):
- a derived dispatcher off it gets roster reason `not_approved` and so leaves `mailgw_derived_mailboxes`;
- an admin-added mailbox off it is left out of `mailgw_mailbox_list`;
- no unlinked mailbox is probed;
- `mailgw_begin_cycle` switches the gateway off once `secret_sign_in_until` has passed, and hands that date to the
  gateway, which skips the whole cycle (`secret_window_closed`) before any Graph call when it signs in with a secret.

**Does this PR's list derivation still agree? Yes, unchanged in meaning.** 0741 replaced 0738's three bodies with the
same signatures and the same `purposes` per mailbox. The gateway splits the cycle's list by purpose
(`runCycle.ts` `brokerMailboxes`/`billMailboxes`) AFTER 0741's window check, so:
- a mailbox off the owner's list never reaches the bills read;
- a closed window reads no bills, like everything else.

The matrices pass on the merged schema:
- `mail-reading-list.test.mjs`: 68;
- `mail-gateway-door.test.mjs`: 130;
- `mail-gateway-approval.test.mjs`: 19.

**Two consequences in this PR's own API and page, fixed here:**
1. *An empty "read for" now has a second cause.* Before 0741 it meant only "broker mail's owner left". Since 0741 it
   can also mean "not on the owner's approved list". `readAddedMailboxes` now reads `approved_mailboxes` (read only,
   org-filtered) and returns `notApproved`. The page says "Not on the owner's approved list." It reuses
   `BROKER_MAIL_REASON_LABELS.not_approved`, so the words have one home.
2. *Removal asked the wrong source whether an address is a dispatcher's.* It used the list's `derived` flag, and a
   `not_approved` dispatcher is not derived. Removing an addition on that dispatcher's address would therefore have
   left a `removed` row, and the dispatcher would be silently "left out" the day the owner approved them. Removal now
   asks the roster, whatever the reason. RW-M3 (0745) replaces the two calls with one door.

Proven by `routes.test.ts`:
- "while the owner's approved list is in force (0741), an added mailbox off it says so, not that its owner left";
- "removing an addition on a dispatcher the list does not derive (off the owner's approved list, 0741) leaves no
  removal behind".
