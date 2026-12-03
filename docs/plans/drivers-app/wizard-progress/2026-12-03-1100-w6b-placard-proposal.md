# 2026-12-03 — W6b: an accepted pickup BOL proposes placards, and a person approves them

**Ruled shape (Q-LW5-era recommendation, built):** the proposal IS a HazmatGuard record, not a `placard_proposals`
table. `hazmat_loads` already has the lines, the engine's runs, the reviewer queue and push (`notifyReviewersOfFlag`),
the attested clear and the driver's outcome push; a second table would have been a second approval flow for one
shipment ("no workarounds", CLAUDE.md). Migration **0705** (#2938) adds `hazmat_loads.source_read_id`.

## The chain, end to end

1. `document_read` finishes → queues `stop_placard_proposal` for EVERY done read (the reader knows no consumer, D-DR1);
   `stop_document_read` queues it too when it reused an already-finished read.
2. The job asks document-reading which `load_stop_photos` the read was made of (`driverScanOfRead`, the W1 join
   walked backwards; null if any page is not a driver scan) and loads which stop/slot and McLeod order they belong
   to (`stopReadContext`). Anything but a pickup `bol` ends there.
3. `bolTieOut` (W6b0) → `stopReadVerdict` (W4) → `stopPlacardDecision` (shared, new): `accepted` + every line named
   by its HMT row in the dataset + no pass-B-only line + no Combustible-liquid election → `propose`; otherwise
   `not_proposed` with its reason (returned in the job's stats; W7/W8 surface it).
4. `proposeStopPlacards` writes the record (id derived from the read: replay-safe; 0705's unique index backs it),
   links it to the dispatch load through `link_hazmat_load` (a refusal leaves it unlinked, never forced),
   submits it and starts the manual analysis.
5. **D-LW2.7:** every run on a record with `source_read_id` carries `placards_await_person`, read from the record
   itself, so a re-run holds it too. Neither a violation (no override reason) nor unclearable: the standard
   attestation on HazmatGuard's review page IS the approval. Label added to the web review model.

`readLineForm` moved from the web prefill to shared, so the calculator and the proposal fill a line identically.

## Not done here

- `declaredPages` is null: the driver's "how many pages?" (W3) is not posted to the server. Pages are checked by the
  paper's own "Page n of N" and the image count. Posting it is a small driver-app + contract change (W7).
- The 10-minute escalation to safety and the driver's one-tap call (D-LW8) wait on **Q-LW1** (who approves at night).
- The driver's placard screen + 4-side photo (W6d) and the verdict on the stop screen (W7).
- Nothing has run against a real staging read yet: needs a staging driver login and a scanned hazmat BOL.

## Checks

shared `stopPlacardProposal.test.ts` (7); api `stopPlacardProposal.test.ts` (5), `stopProposal.test.ts` (5),
`driverScanOfRead.test.ts` (2), `stopReadContext.test.ts` (3), `hazmatAnalysis.test.ts` (+2); web hazmat suite 169/169.
