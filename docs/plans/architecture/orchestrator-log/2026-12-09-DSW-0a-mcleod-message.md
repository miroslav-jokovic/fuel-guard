# DSW-0a — the McLeod message, rewritten (2026-12-09)

**Step:** DSW-0a of `../DISPATCH-WORKERS-PLAN.md`, the McLeod half. Documents only; no migration.

**Owner, 2026-12-09:** asked whether the McLeod message should be rewritten with the hosting question first, the
owner answered "yes we will set this to work With our AWS hosting". That confirms D-DSW15: Silvicom 360 calls McLeod's
API from its own hosting on AWS; nothing new is built on the office machine.

**What was done.**
- `mcleod/v2/MCLEOD-MESSAGE-DRAFT.md` rewritten, still one complete message, still not sent (the owner sends it).
  Item 1 is now U24: how an application hosted outside the office reaches the API (Cloud-Hosted through the
  Innovation Hub, or Direct-Hosted opened to one address), and which McLeod recommends. New items: creating an order
  (9: U2, U4, U5, U10), customers and locations (10: U3, U23), assigning (11), EDI tenders (12). Item 3 names order
  creation and assignment as uses to be covered and asks about McLeod's own AI order-creation interface (U8). Item 6
  no longer denies "order entry" and asks who creates the integration user (U9). Item 2 asks McLeod to set up the
  test company (U6). All sixteen items of the 2026-11-27 draft are kept; the old numbers moved (images is now 19),
  and the two documents that cite that number were corrected.
- `mcleod/v2/ALEX-MESSAGE-DRAFT.md` marked on hold, not rewritten: what IT is asked depends on McLeod's answer to
  item 1, so the McLeod message goes first and alone.

**Still open.** X-4's row in the plan describes the drafts as they were; it is left unedited here because another
open change touches the lines beside it. Q-DSW10 (is Alex Lockwood's written OK needed; do the API Kit's own writes
move to the direct route) is unanswered. Who is in Cc on the McLeod message is the owner's choice at sending.

**Found, belongs to the API Kit plan:** if U24 comes back Cloud-Hosted or Direct-Hosted-from-AWS, `v2/T2-transport.md`
(the office machine pulls and sends) is rewritten for a sender on AWS. Which of its parts survive unchanged is
not checked here.
