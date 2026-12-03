# 2026-12-03 — W7b (first half): the pickup stop says where its placard check stands

- `apps/driver/src/features/hazmat/placardCheckRow.ts`: the newest hazmat record in the driver's own history whose
  `load_id` is this load → "Checking your BOL…" / "Waiting for your dispatcher to approve. Don't placard yet." /
  "Approved. Tap to see what goes on the truck." / "Sent back. Call dispatch" / for a record the office replaced,
  "Changed by the office. Ask dispatch". Cancelled → no line.
- The stop screen (`loads/[id]/stop/[stopId].tsx`) shows it under "At this stop" on pickups when `hazmat.capture` is on;
  tapping opens the BOL check (W6d's placard list).
- Not yet: the read verdict's "retake page n" back on the stop (needs the verdict on the driver's stop payload).
- Tests: driver `placardCheckRow.test.ts` (3).
