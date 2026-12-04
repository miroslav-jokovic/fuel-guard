# 2026-12-04 — S8g DOC2: Safety sees the photos drivers sent, and files them through the same drawer (Q-DA4)

- **Where it shows.**
  - Drivers › Upload scanned files now has a "Sent by drivers" section above the drop, shown only while something
    waits.
  - The Drivers page gets a "Sent by drivers" button with the count next to "Upload scanned files", so the list is
    found by somebody who is not scanning that day.
  - Both read `GET /api/compliance/paper-intake/from-drivers` (`roster: manage`, like every intake route), so the
    count and the list are one answer.
- **Which rows.** Pending `file_intake_items` rows whose reader source is a `driver_scan`. The origin is the fact; a
  cover-sheeted scan's piece has the same shape (scoped to a driver, one page) and is left out.
- **The read's proposal.**
  - DOC1 makes the row before the reader looks, so the first list after the read finishes folds the read onto the row
    (dates, printed title, or "could not read") through `itemsForPiece`. A photo and a scan therefore propose dates by
    one rule.
  - The kind stays the driver's; the reviewer corrects it in the drawer.
  - Folding updates only a still-pending row.
  - The web polls every ten seconds while a row says "Reading…", and stops once none does.
- **The drawer** now takes `PaperReviewItem` (the fields both doors have) plus a `where` line from its caller ("Pages
  4–5", "Sent from the driver app …"). Its View opens the photo (`GET /paper-intake/items/:id/photo`, signed five
  minutes) instead of a stack's PDF.
- **No migration.** `driverPaperList.ts` joins the queue's pinned writers (an UPDATE of the proposal).
- **Next:** DOC3, the driver's screen (camera → upload → send through the outbox).
