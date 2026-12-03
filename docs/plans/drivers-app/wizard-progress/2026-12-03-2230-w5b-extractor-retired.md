# 2026-12-03 — W5b: the office's analyze reads through the reader; the hazmat extractor is deleted

- `POST /api/hazmat/loads/:id/analyze` on a record with BOL pages → `beginCaptureRead` + `hazmat_capture_read`, the
  same path as W5a; no pages → manual (H4). Only the driver app registers pages (no web screen posts `/documents`).
  `HazmatAnalyzeResponse.runId` is `null` while the pages are read (the web never read it).
- Deleted: `apps/api/src/modules/hazmat/hazmatExtraction/` (14 files: two-model vision extraction, cross-validation,
  the server usability gate `image.ts` and its M1-M5 evidence test), the `hazmat_extract` job kind, handler, worker
  cap and catalogue label. Production had run none (0 `hazmat_extract` jobs, 0 hazmat documents, 12-03).
- `capture-engine/config.ts` now says its thresholds are the only image-quality gate; the scanner-parity gate lost
  the `imageSemantics.test.ts` carve-out; SCANNER-UPGRADE-PLAN §8 records it.
- `HAZMAT_MODEL_A/B` stay: the reader's model pins still read them (`envDocumentReading.ts`).
- The W5a note's "known limit" is withdrawn: no re-run route exists.

Tests: api `analyzeRoute.test.ts` (2); hazmat, queue, document-reading, loads suites 791/791; shared 38/38.
