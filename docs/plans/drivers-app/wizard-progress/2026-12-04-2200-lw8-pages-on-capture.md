# 2026-12-04 — LW8: a stop's BOL pages are posted as they are scanned (Q-LW8, owner ruling 2026-12-04)

- **Database (LW8a, #3014, 0716).** `driver_add_stop_photos` accepts an `arrived` stop. A completed stop keeps the
  14-day window, and a stop not yet arrived or skipped still refuses (DL003). Pinned by
  `supabase/tests/driver-photos-before-complete.test.mjs`, which also checks that a later Complete with the same photo
  ids adds none twice and counts the early BOL toward its required photo.
- **Phone (LW8b).** On a stop the SERVER has as arrived, a scanned document page is queued at once as the stop's
  photos, through the same path a late photo takes (`useAddStopPhotos` → `/photos`). The route's
  `readDocumentsAfter` then reads it while the driver is still at the dock, and W7c's stop line shows the answer on
  the arrived stop.
  - **"The server has it as arrived"** means the stop says `arrived` and no Arrive for it is still in the outbox
    (`pendingArrival`). An Arrive still on the phone would make the server refuse the page, so in that case the page
    stays in the session and goes with Complete, as before. A failed queue (profile still loading) also falls back to
    the session; a page is never dropped.
  - **Photos of things** (seal, trailer) still wait for Complete: nothing reads them early.
  - The early pages become stop photos, not session captures, so the page count and Complete count each page once.
- **No hard lock** (owner): Complete does not wait for the read. A missing page is still asked by W7c's line and the
  late-photo path.
- **Decision rule:** `postsPagesNow` in `stopCaptureModel.ts`, pinned by `apps/driver/tests/stop-capture-model.test.ts`.
  The hook is `usePostPagesNow.ts`, which keeps the stop screen under its line budget.
