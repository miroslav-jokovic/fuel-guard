# 2026-12-03 — W7c: the stop says what happened to the paper the driver sent

- `GET /api/me/loads/:id/stops/:stopId/read-check` (driver only; `driver_load_access` decides, the stop must be on
  the load) → per document slot with photos on the server: `reading` / `accepted` / `retake` (pages by number, or
  "no receiver's signature") / `office_checking`.
- Judged as the placard job judges (`stopReadChecks`): newest read of the slot's driver-scan pages
  (`latestReadOfDriverScan`, the W1 join forwards) → W6b0 tie-out → W4 verdict with the driver's page count. A read
  that does not cover every photo (a late page not yet read) is `reading`, never the older verdict.
- Shared `stopReadState` maps the verdict to the driver's words; an office question is never explained to the driver.
- Driver: the stop's "At this stop" list shows a line per paper; "Page 3 is missing. Tap to add it." opens the camera
  for exactly those pages through the late-photo path (0645 window, not while moving). Polls every 20 s while reading.
- **Q-LW8 (new):** the paper reaches the reader only once the stop is posted, so the ask comes after Complete. A
  dock-side lock (D-LW4) needs the pages posted before Complete — recorded with candidates and a recommendation.

Tests: shared `stopReadCheck.test.ts` (3); api `stopReadChecks.test.ts` (4), `latestReadOfDriverScan.test.ts` (2),
`meLoads.test.ts` (+2); driver `stop-read-rows.test.ts` (3).
