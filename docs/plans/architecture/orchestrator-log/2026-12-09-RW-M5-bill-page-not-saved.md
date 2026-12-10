# RW-M5 — a bill file not stored ends the page unsaved (audit M#1 + M#8) · lane M · 2026-12-09

MAIN's audit ruling, step (1) of lane M. Gateway only, no migration.

**Before (origin/main ac49693a2):**
- `bills.ts:62` counted a store that passed the login's 15 s (57014) and went on.
- `mailbox.ts:150` then saved the page's cursor, so that message was never read again: a bill lost with only a count in a log.
- The 25 s deadline was checked per page (`mailbox.ts:109`), so a page of several large bills could run past Lambda's 50 s.

**After:**
- A timed-out store, or the deadline passing before a file is fetched (checked before EACH file), throws
  `BillPageUnfinished`.
- `readFolder` returns "not finished" without saving the cursor or recording the page's envelopes, and the next minute
  reads the page again.
- Re-storing a file is a no-op (0738 `unique (org_id, internet_message_id, sha256)`).
- A refused file (23514) still only counts.

**Proof:** `bills.test.ts`:
- "a file whose store times out ends the page WITHOUT saving its cursor, so the next minute reads the bill again (audit M#1)";
- "no bill file is fetched after the deadline: the page ends unsaved, and a both-purpose mailbox records no envelope of it (audit M#8)".

Both fail with the old two lines restored (checked by mutation).

**Open (in the lane status file, for MAIN):** a file that ALWAYS times out, or a page whose files never fit in one
minute, is now read again every minute instead of being lost. That is visible (`bill_files_timed_out` per cycle) but
never ends. The bound belongs in 0756.
