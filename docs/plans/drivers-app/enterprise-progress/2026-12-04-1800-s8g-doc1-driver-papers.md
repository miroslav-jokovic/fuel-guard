# 2026-12-04 — S8g DOC1: a driver's med card or CDL photo reaches Safety's review queue (Q-DA4, owner ruling 2026-12-04)

- **The API half; the phone screen and the office list come next.**
  - `POST /api/me/documents/uploads` is the reader's own signed upload (`registerUpload`), so a driver needs no storage
    policy.
  - `POST /api/me/documents` queues the `document_intake` job as a `driver_scan` source (profile `compliance_paper`,
    origin naming the review row and the driver; the job now passes an origin through) and inserts ONE
    `file_intake_items` row:
    - scoped to the driver (basis `scope`), with the driver's word as the proposed kind;
    - pages 1–1;
    - id and batch id = the outbox record's.
    A resend meets the primary key or 0573's (source, first page) index and writes nothing.
- **Filing:** `fileIntakeItem` cuts a stack's paper as before. A row with no stack is a driver's photo: its page's stored
  original goes on one PDF page, and a row whose source is not a `driver_scan` is refused (`piece_missing`). The dated
  record's detail says `source: driver_app`.
- **No migration.** Nothing is filed without a person: the row waits in the drawer (D-UF8). That matters because a filed
  scan outranks McLeod and Med-Stop in `resolveMedicalExpiry`.
- **One photo per paper.** A med card is one page, and a CDL's expiry is on its front. No back side is asked for.
- **Next:**
  - DOC2: the office list of pending papers drivers sent, since the drawer works per batch. The read's expiry
    proposal onto the row belongs here too.
  - DOC3: the driver's screen.
