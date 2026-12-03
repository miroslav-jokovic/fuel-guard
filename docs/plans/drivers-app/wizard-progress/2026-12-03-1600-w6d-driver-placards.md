# 2026-12-03 — W6d (first half): the driver sees what to put on the truck

- `packages/shared/src/driverPlacards.ts`: `driverPlacardView(status, verdict)` — analyzing / waiting for approval /
  sent back / approved with placards, ID numbers and marks. Keyed on the record's STATUS: a run flagged for a person
  stays `flagged` after the dispatcher clears the record, so the run outcome alone never says "placard now".
  Placards are shown ONLY for a `cleared` record (D-LW2.7: never placard from an unchecked read).
- Driver `hazmat/[loadId].tsx`: reads `GET /api/me/hazmat/loads/:id` for the status beside the runs, and shows
  "Waiting for your dispatcher to approve the placards. Don't placard yet." / "Put on all four sides" with each placard,
  each UN/NA number and where it goes, and marks / "sent back, call dispatch".
- `GET /api/me/hazmat/loads` rows carry `load_id` (optional in the contract), so a load's stop screen can find the
  placard check its BOL scan proposed — the link W7b uses.
- Not yet: the four-side photo (D-LW7's proof the placards went up) and the stop screen's link to this screen (W7b).
- Tests: shared `driverPlacards.test.ts` (4).
