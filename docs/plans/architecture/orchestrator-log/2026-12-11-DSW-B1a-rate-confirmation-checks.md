# DSW-B1a — the document reader's two words for a rate confirmation (migration 0778)

Dispatch workers, Build 1, 2026-12-11, lane BOOK (board ALL orders-v 3, BOOK orders-v 1). Plan:
`../DISPATCH-WORKERS-PLAN.md` DSW-B1, E44 (what a reading profile is made of), D-DSW17 (flow B needs the classifier
to learn the class), O1 (one profile shared with the lumper and broker-mail plans). Migration number 0778 given by
MAIN on the board.

## What

Two CHECK widenings, nothing else:

- `document_page_classes_page_class_check` (0449) gains `rate_confirmation`.
- `document_reads_profile_check` (0735) gains `rate_confirmation`.

Nothing writes either word yet. DSW-B1b, the next merge, adds them to `PAGE_CLASSES` and `DOCUMENT_PROFILES` with
the profile's contract, prompt, read gate, evidence and arithmetic (CHK-9). It is the repair bill's two-step
(0735 RW-B1a, then RW-B1), so the database is ready before anything asks.

## Checked

- Only 0449 and 0735 hold these two lists in SQL (searched every migration).
- `document-reader-tables.test.mjs`: 111 pass. It now names `rate_confirmation` as the one word each CHECK holds
  ahead of its contract. The allowance fails the matrix the moment the contract gains the word, so B1b must delete it.
- `lint:migrations`, `lint:migration-ordering` (no column added to an existing table), schema snapshot regenerated.

## Open

- None for this step. Born-digital only (D-DSW116) is the flow door's check (B0/B3, U66), not the profile's (MAIN, 12-11).
