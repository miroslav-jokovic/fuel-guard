# 2026-12-03 — W7a: the driver's page count reaches the read check

- Migration **0706** (#2947): `load_stop_photos.declared_pages` (nullable, 1–50).
- The app sends the W3 answer ("How many pages is the BOL?") as `declared_pages` on every page of a document —
  never on a trailer/seal/damage photo — through `buildStopPhotos` → the outbox → `stopActionBody` / `latePhotosBody`.
  Contract: `stopPhotoInputSchema.declared_pages` (1–`MAX_DOCUMENT_PAGES`).
- The API writes it onto the rows the 0661 stop function just recorded (`recordDeclaredPages`, org-scoped, one
  UPDATE per distinct count), BEFORE the read job is queued. 0661's SECURITY DEFINER functions are untouched (0706
  header says why).
- `stopReadContext` returns the largest count any page carries (a late page repeats it), and the placard job
  passes it to `stopReadVerdict` — a three-page paper photographed as two is now "retake page 3" even when the
  shipper prints no "Page n of N" (D-LW3.1). An older build's pages carry none: the paper's own numbering, as before.
- Not here: showing "retake page n" on the driver's stop screen (W7b, needs the verdict's way back to the app).
- Tests: driver `stop-capture-model` (+1), `load-action-bodies` (+1); api `stopDocumentRead` (+2), `stopReadContext` (+1).
