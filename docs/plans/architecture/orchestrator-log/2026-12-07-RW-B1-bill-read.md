# RW-B1 — the repair-bill read and its arithmetic check · 2026-12-07 · lane B (Chat 3)

REPAIR-WORKER-PLAN D-RW4, D-RW29 A1–A2. Migration 0735 (RW-B1a, #3130) is on staging (migrate-staging 18:05Z, MAIN),
so this is the CHECK's first writer.

## What was built

- `packages/shared/src/repairBillContract.ts` — the `repair_bill` schema (D-RW4's fields, every value as printed),
  its line kinds, its criticality, and `REPAIR_BILL_SECTIONS`.
- `packages/shared/src/repairBillArithmetic.ts` — pure `moneyCents` and `repairBillArithmetic`: adds up / does not
  / cannot tell, in cents, one cent of tolerance per printed line.
- `DOCUMENT_PROFILES.repair_bill` (`readers: 1`, two sections); prompt `repair_bill-1.0.0` (`read/prompts.ts`);
  evidence `repairBillEvidence.ts`; read gate `fleetpal/bills/repairBillReadGate.ts` wired in `document_read`;
  `REPAIR_BILL_READING` (`envRepairWorkers.ts`), **off by default** (D-RW18).
- `document-reader-tables.test.mjs`: `repair_bill` deleted from `SQL_AHEAD_OF_CONTRACT`, which is empty again (as
  RW-B1a's PR required).
- Replay scorer: `repairBills/replay/score.ts` (pure, tested) and `scoreReads.ts`
  (`pnpm --filter @silvicom/api orc:repair-bills-score`), a person-run live re-score (D-RW7); reads stay in the
  gitignored `.local/` directory.

## Facts verified, with their source

| Fact | Source |
|---|---|
| The whole bill schema is 29 nullable fields; structured outputs refused it live: 400 "29 parameters with type arrays or anyOf … limit: 16" | Anthropic API, the first sample run, 2026-12-07 |
| So it is read in two sections, header 14 and body 15 unions, every amount and the total in ONE section | `schemaComplexity`, pinned in `wireSchema.test.ts` |
| A one-reader profile reads with `DOC_FILE_READ_MODEL` (`claude-sonnet-5-5`) | `model/models.ts` `readModels`, `envDocumentReading.ts` |
| Bills print lines with no amount (job headers, unpriced parts): 4 of the first 5 sampled bills | the sample run's reads; the arithmetic now skips such a line (it can only make a bill fall SHORT, never falsely add up) |
| Every profile needs a gate or the handler does not compile | `queue/handlers/documentRead.ts` `gatesFor` |

## The replay (all 304 corpus bills, 2026-12-07, prompt `repair_bill-1.0.0`, `claude-sonnet-5-5`)

301 read; 3 could not be paged as production would refuse them too: 2 `too_small` (under the intake's 800 px),
1 of 12 pages over the 10-page cap (`bill-c68980d71416`, `bill-eaede1da6db8`, `bill-ebf99811bea7`).
298 k output tokens.

| Field (exact after its stated normal form) | Match | Read something else | Read nothing | Rate |
|---|---|---|---|---|
| Total | 291 | 10 | 0 | **96.7%** |
| Unit number (trimmed, upper-cased only) | 185 | 71 | 45 | 61.5% |
| Invoice date (US month-first) | 165 | 29 | 107 | 54.8% |
| Invoice number (the bill's "invoice number" only) | 121 | 10 | 170 | 40.2% |

| Arithmetic | Bills |
|---|---|
| adds up | 234 (225 of them on the person's total) |
| does not add up | 58 |
| cannot tell | 9 (7 an amount that is not money, 2 no line amounts) |
| **adds up on a total that is not the person's** | **9** |

What the rates mean, measured from the saved reads (no second model call):

- **Invoice number.** On 118 Love's "TOTAL TRUCK CARE" bills and the "Priced Work Order" / "WORK ORDER" ones, the
  number the office types into FleetPal as the invoice number is the number the bill prints as its WORK ORDER
  number, and the reader put it there (`references.workOrderNumber`). Counting the printed invoice, work order and
  PO numbers, the person's number is on **273 of 301 bills (90.7%)**. Which printed number becomes FleetPal's
  invoice number is a matching rule: RW-B2's, on these counts.
- **Date.** 107 not read; 3 printed dates did not parse; 26 read as another day. Of those 26, typed minus printed:
  **20 are +1 or +2 days** (15 × 1, 5 × 2) — the office types a slightly later day than the bill prints, so those
  are not misreads; **6 are reader errors to look into**: +30, +53, +365, +730, +731 and +3,652 days (the year read
  wrong).
- **Unit number.** 71 read as something else. In the 5-bill sample they were a prefixed form ("Truck #694") and two
  bills whose printed unit number is not the number FleetPal holds for the unit (the VIN was read on both). How far
  to normalise, and the VIN first, is RW-B2's (D-RW5 rung 2); the full breakdown is RW-B2's first measurement.
- **The 9 "adds up on a wrong total"** must reach 0 before a class goes on (Q-RW8). They are not all reader errors:
  4 are cents apart from what was typed (1,808.15 vs 1,808.10; 305.33 vs 305.00; 4,248.33 vs 4,248.23; 823.98 vs
  813.92) and 5 are far apart (787.50 vs 565.54; 1,843.39 vs 515.99; 675.00 vs 625.00; 557.50 vs 478.83; 0.00 vs
  1.00), which may be a person typing part of a bill or a bill holding two invoices. Fixtures:
  `bill-11c646b03e9e bill-3a8624936b76 bill-3eff14969003 bill-4e233219aea8 bill-79a488b91e3c bill-88a46ef1da32
  bill-c0aeeec0e5e7 bill-c46ae6d5dfa1 bill-ecee75ad36ad`. Under D-RW24 nothing reaches FleetPal without a person's
  approval, and RW-B4 will show the approver both amounts.

## Open item (not a blocker for this step)

- **The answer key needs a person's look on 9 bills** before Q-RW8's "0 wrong writes" can be judged: which of the
  two amounts is right on each. Owner/maintenance; the private answer file names each bill's work order. Line for
  MAIN: *"Lane B: 9 corpus bills read a total that differs from what the office typed in FleetPal; someone in
  maintenance should open those 9 work orders and say which amount is right (list in the RW-B1 log)."*

## Blockers

None for RW-B1. RW-B2 (matcher) is next and needs no migration.
