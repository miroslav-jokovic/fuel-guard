# RW-B0 — the repair-bills replay corpus · 2026-12-07 · lane B (Chat 3)

REPAIR-WORKER-PLAN D-RW6, D-RW7. The answer key the bills worker is scored against: every outside-shop invoice FleetPal
holds with its scanned bill, beside what a person typed from it.

## What was built

- `apps/api/src/modules/fleetpal/bills/corpusReads.ts` — `readBillCorpus` (staged tables, org-filtered) and
  `openBillCorpusSource` (FleetPal GETs only: invoice attachments, VMRS component codes). They live in the collector
  because `fleetpal_*` are its raw tables (`check-table-access`, D-SEP1).
- `apps/api/src/modules/fleetpal/invoiceFiles.ts` — `downloadInvoiceFilesWith(client, …)` split out of
  `downloadInvoiceFiles` (unchanged behaviour), so the exporter can use the operator's read-only key; the sealed
  production key cannot be opened off the server.
- `apps/api/src/orchestration/playbooks/repairBills/replay/corpus.ts` — pure: the fixture and manifest schemas, the
  keyed anonymiser, `normalInvoiceNumber`, `fixtureFromBill` with its exclusion reasons, `loadFixtures`.
- `…/replay/exportCorpus.ts` — `pnpm --filter @silvicom/api orc:repair-bills-corpus -- --org <uuid>`.
- `…/fixtures/` — 304 anonymised fixtures + `manifest.json`.
- `…/repairBills.replay.test.ts` and `…/replay/corpus.test.ts`.
- `.gitignore` — `/.local`, where the bills and `answers.private.json` are written.

## The corpus (export of 2026-12-07T17:58Z, `--since 2026-09-08`)

| | Count |
|---|---|
| Invoices on `WORK_ORDER` purchase orders dated since 2026-09-08 | 313 |
| Fixtures | **304**: 199 trucks, 105 trailers; 310 files — 275 PDF, 32 JPEG, 3 HEIC (299 bills with one file, 4 with two, 1 with three) |
| Excluded — `no_file` (FleetPal lists no attachment) | 5 |
| Excluded — `no_readable_file` (the only attachment is a saved web page, `text/html`) | 4 |
| Excluded for any other reason | 0 |

- Jobs on the bill's work order: 286 bills one job, 15 two, 2 three, 1 four. 1 fixture shares its work order with
  another invoice (`work_order_invoices` = 2); its component score is the work order's, not the bill's.
- Largest file 7.8 MB (under document-reading's 25 MB `INTAKE_LIMITS.maxBytes`).
- 81 distinct components, all resolved to a code; none failed the code shape.

## Facts verified, with their source

| Fact | Source |
|---|---|
| Outside = `WORK_ORDER` purchase order: 304 invoices in 90 days, all `STANDARD`, every one on a staged work order with a staged unit; `STANDARD` POs (195) carry no work order; credits (22) sit on `CREDIT` POs | production, read-only `supabase db query --linked`, 2026-12-07 |
| Every job on those work orders has a component (326 of 326) | same |
| `fleetpal_jobs.component` is FleetPal's opaque component id, resolved per id | `fleetpal/vmrs.ts` header; FleetPal `GET /v1/vmrs-components/{id}/` |
| VMRS codes are not all numeric: company codes such as `TOW-000-000`, `OCH-001-000` | live FleetPal answers during the export |
| Codes may be stored; descriptions are licensed and never leave `vmrs.ts` | `vmrs.ts` header (D-FP8) — the fixtures hold codes only |
| A bill's file is read live from a signed link, fetched without the key | `fleetpal/invoiceFiles.ts` (D-FP28) |
| What document-reading can take is decided by the bytes, not the declared type | `packages/shared/src/documentFormats.ts` `sniffFormat`, `SOURCE_FORMATS` — the exporter uses both |
| The fixture gate's rules (UUID, phone, placeholder, anonymisation version, manifest count, replay test) | `scripts/check-agent-fixtures.mjs` `checkPlaybooks` — green |

## Anonymisation (version 1)

Unit number, vendor location id and invoice number (by its normal form) become keyed pseudonyms (`U…`, `VL…`,
`N…`); the fixture's name is a pseudonym of the FleetPal invoice id. The amount, the invoice's calendar day, the
unit's kind and the component codes stay. The key is `ORC_REPLAY_KEY`, else the service-role key (the idling
corpus's rule). RW-B1's recorder must anonymise the model's read with the same `makeAnonymiser` before writing a
recording, or equality cannot be scored.

## Notes for the next steps

- **RW-B1** reads the bills from `.local/repair-bills/` (`--dir` elsewhere in another worktree) and adds the per-field
  score over recordings to `repairBills.replay.test.ts`. 0735 is the CHECK it needs.
- **RW-B2** may need a second anonymisation version: the matcher's rungs read the VIN check digit, store number,
  phone and street (D-RW5), none of which a fixture holds today.

## Blockers

- `BLOCKED-ON: one export line in apps/api/src/modules/fleetpal/index.ts (lane F's file) — owner → MAIN.` The
  exporter reaches `bills/corpusReads.ts` through the module's index, as every other reader does. The line is in this
  PR, marked; it merges only once MAIN or lane F says yes (plan §7: "B's `bills/` exports through F's PR" is the
  alternative).
- The edit to `fleetpal/invoiceFiles.ts` (no lane owns it) is the same question; one behaviour-preserving split.
