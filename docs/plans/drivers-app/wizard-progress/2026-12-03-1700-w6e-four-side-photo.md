# 2026-12-03 — W6e: the four-side placard photo (D-LW7, D-LW16)

- shared `PLACARD_PHOTO_SLOTS` (`placard_front/back/left/right`, labelled "Placard — front / back / driver side /
  passenger side") and `placardPhotoSlotsFor(stopId, loadId, checks)`: all four, only when the newest check for the
  load is `cleared`, requires a placard, and was read from THIS stop's BOL.
- api `hazmat/placardPhotoFacts.ts`: per driver-history record, `placard_stop_id` through the reader's read → photos →
  stop join (`driverScanOfRead` + `stopReadContext`), and `placards_required` from the newest run's verdict (cleared
  records only). A broken join answers no stop, so nothing is asked. New module edge `hazmat -> document-reading`.
- `GET /api/me/hazmat/loads` rows carry both (optional in the contract).
- Driver stop screen: the derived slots join the stop's own list, so "take", "missing — why?" and the late-photo
  footer (approval usually comes after the pickup is completed) all work unchanged. Never written to
  `load_stops.required_photos`.
- Not yet: the office's view of the four photos beside the hazmat record.
- Tests: shared `placardPhotoSlots.test.ts` (3), api `placardPhotoFacts.test.ts` (2).
