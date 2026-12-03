# 2026-12-03 — W5a: the driver's own hazmat check reads through the document reader

**Measured first (production, read-only, 12-03):** 0 `hazmat_documents`, 0 `hazmat_runs`, 0 `hazmat.load_submitted` —
no capture has ever been made on either path, so retiring the old pipeline changes nothing in flight.

## What changes

- **Submit** (`POST /api/me/hazmat/loads/:id/submit`) with BOL pages: the record goes to "Analyzing" (`start_extraction`)
  and a `hazmat_capture_read` job files the pages, in page order, as `driver_scan` sources named by their
  `hazmat_documents` id, assembles them and requests a `shipping_document` read. `hazmatExtraction` is no longer
  called for a driver's check. No pages: manual analysis, as before.
- **Read finished** (done OR failed — `document_read` now queues on both): `stop_placard_proposal` finds a stop's pages
  as before; when they are a capture's (`captureOfRead`), `settleCaptureRead`:
  - passes every W4 check → its lines become the record's, run held for a person (D-LW2.7);
  - paper names no hazmat → held for a person;
  - a check failed, the read failed, or a page was refused → `extraction_failed` (unclearable): reject for a new photo,
    or correct.
  The record always gets `source_read_id` when a read exists, so the office sees the pages (W6f's card).
- **D-LW17:** a standalone check has no McLeod order; its tie-out is `no_order` (not compared), not `unknown`.
- One shared step `readDriverPages` (document-reading) now serves both the stop path (W1) and this one.

## Known limit (recorded, not routed around)

A reviewer's later **re-run** of a held record runs the engine without `extraction_failed`; the person-approves hold
still applies, so nothing auto-clears, but a re-run on an untrusted read is clearable by attestation. W5b's office
path is the place to decide whether re-run re-reads the pages instead.

## Next: W5b

The office's photo upload on a hazmat record (`routes/index.ts` submit) moves onto the same intake, and
`hazmatExtraction/` (14 files, its job kind and `hazmat_extract` handler) is deleted.

## Tests

api `captureRead.test.ts` (8), `stopPlacardProposal.test.ts` (+1), `documentRead.test.ts` (failed read queues),
`stopDocumentRead.test.ts` (10/10 through the shared step); shared `stopReadVerdict.test.ts` (+1, D-LW17).
