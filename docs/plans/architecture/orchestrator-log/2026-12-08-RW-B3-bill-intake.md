# RW-B3 — the bill-run opener, the bill bytes, the mover's schedule · 2026-12-08 · lane B (Chat 3)

REPAIR-WORKER-PLAN D-RW23, D-RW35, D-RW18; RW-M2's opener contract. No migration: built on 0743 (`repair_bill_mails`,
PR 3162), on staging per MAIN (migrate run 48169062929).

## What was built

- `fleetpal/bills/billMails.ts` — `openRepairBillRun`, lane M's `OpenRepairBillRun` exactly as RW-M2 declared it
  (`(admin, env, BillArrival) → { ok: true } | { ok: false; error }`). It finds the org's document source holding the
  bytes, then records the file through `record_repair_bill_mail` (0743). `{ ok: true }` only once that row is
  committed. Idempotent on (org, internet message id, SHA-256): the function returns the existing row.
- `fleetpal/bills/billBytes.ts` — D-RW35's `readBillBytes(admin, orgId, documentSourceId) → { bytes, sha256, mime }`,
  read from the source row's own `storage_path` in `document-intake`, refused when the bytes' hash differs from the
  row's.
- `fleetpal/bills/billIntakeScheduler.ts` — `runBillIntake` / `startBillIntakeScheduler`: every 2 minutes,
  `moveBillInbox` with this opener, for the orgs an injected `orgsOn` names (D-RW18).
- Boundary edges `fleetpal -> broker-mail` and `fleetpal -> document-reading`, each one-way (neither module imports
  fleetpal), declared in `check-feature-boundaries.mjs`.

## Facts verified, with their source

| Fact | Source |
|---|---|
| `intakeStoredBytes` returns a source id before its `document_sources` row exists; the row is inserted by the queued `document_intake` job after rendering | `document-reading/intake/storedBytes.ts`, `intake.ts:127–170` (`runIntake`), origin/main c1bf0b9ad |
| Two intakes of the same bytes fold into the first source ("found again by its bytes, never by the id dispatched") | `storedBytes.ts` header, `intake.ts:131–135` |
| A re-intake of known bytes only re-requests the read, and a finished read is reused | `intake.ts:174` (`requestRead … { reuseDone: true }`) |
| `document_sources` is unique on (org_id, sha256) and append-only evidence | 0448; `scripts/table-modules.json` "document_sources" |
| The stored file is `<org>/<source>/source-<sha256>` in the private `document-intake` bucket, recorded as `storage_path` | `document-reading/storage.ts`, `intake.ts:156` |
| The opener contract and the mover's three rules | `broker-mail/billInboxMover.ts`, RW-M2 log §opener (PR 3145, merged) |
| A run of an unloaded playbook fails `no_playbook` | `ops/runner.ts`, D-RW31 |
| The ops mode reader (`readPlaybookSettings`, `readOrgModes`) is not exported from `modules/ops` | `modules/ops/index.ts` on origin/main |
| Lane F has not declared a `readBillBytes` port on main | `git grep readBillBytes origin/main` — only the plan and 0743's comment |

## Decisions inside the step

- **The opener records; it does not start a run.** RW-B4's worker sweeps `repair_bill_mails` rows in `received` /
  `failed` and opens its run there. A run started here before RW-B4 loads the playbook would fail `no_playbook`.
- **The source is found by the bytes, and `intake_pending` until it exists.** The id in `BillArrival.sourceId` may
  never become a row. The first pass of a new file therefore answers `{ ok: false, error: "intake_pending…" }`, and
  the mover keeps the inbox row. Its next pass (2 min) re-runs intake, which finds the source and re-requests
  nothing new, and the opener records. Cost: one extra pass per new bill. 0743's foreign key stays strict.
- **The worker's switch is the ops harness's.** The mover starts a model read, so it runs only for orgs whose
  `repair_bills` worker is not off (D-RW18). That answer belongs to `modules/ops`, so `orgsOn` is injected rather
  than restated here.

## For MAIN (wiring — not in this PR)

1. **The mover's schedule**, `apps/api/src/schedulers.ts`:
   ```ts
   { name: "repair-bill-intake", lane: "general", start: (env) => startBillIntakeScheduler(env, { orgsOn: repairBillsOn }) }, // RW-B3: every 2 min, mail_attachment_inbox → document intake → repair_bill_mails, only for orgs whose repair_bills worker is not off (D-RW18)
   ```
   `repairBillsOn(admin)` = the org ids whose `repair_bills` mode is not `off`, whose `*` cap is not `off`, and with
   `ops.disabled` false. It needs an ops export (`readPlaybookSettings` / `readGlobalSwitch` are in
   `ops/settingsStore.ts`, not in `ops/index.ts`) — **BLOCKED-ON: an `orgsWithPlaybookOn(admin, key)` (or the two
   readers) exported from `modules/ops` — MAIN.** Until it is wired the mover does not run, which is the off state.
2. **D-RW35's port for lane F**, in `opsExecutors`:
   ```ts
   readBillBytes: (orgId, documentSourceId) => readBillBytes(admin, orgId, documentSourceId), // from modules/fleetpal
   ```
   Result: `{ ok: true; bytes: Buffer; sha256: string; mime: string } | { ok: false; code: "not_found" | "storage_failed" | "hash_mismatch"; error: string }`.
   If lane F's port declares a different result shape, the adapter maps it; tell lane B if it should change here.

## Proven by

`apps/api/src/modules/fleetpal/bills/billMails.test.ts` (8 cases):
- "records the bill in the ledger against the source that holds its bytes, every read on the one org";
- "the same delivery twice is ok both times — the ledger answers the existing row";
- "answers intake_pending, and writes nothing, until intake has written the document source";
- "a ledger refusal or a malformed hash is { ok: false }, so the mover keeps the inbox row";
- "reads the source's own stored file and returns its bytes and SHA-256, the source looked up on the org";
- "refuses a source of another org, a missing file, and bytes whose hash differs";
- "moves the inbox only for the orgs whose bills worker is on, each with lane B's opener";
- "an org list that is empty moves nothing".

The ledger's own idempotency and duplicate rules are 0743's matrix (`supabase/tests/repair-bill-mails.test.mjs`).

## Blockers

- `orgsOn` needs an ops export (above) — MAIN. Nothing else of this step waits.
