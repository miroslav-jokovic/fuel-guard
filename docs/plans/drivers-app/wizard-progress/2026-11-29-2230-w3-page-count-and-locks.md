# 2026-11-29 — W3: page count before the scan, and the document locks

- Before the scanner opens for a BOL or POD, the driver answers "How many pages is the BOL?" (1–8,
  `MAX_DOCUMENT_PAGES`). The scanner then opens for that many pages in one session, and the footer asks for any
  page still missing by number ("Scan BOL · page 2 of 3"). Complete stays behind it until every declared page is taken.
- A document's way out is named for what it is ("Can't scan the BOL"). Complete then asks why from the slot's
  list (`DOCUMENT_WAY_OUT_REASONS`: no paper, paper to the office later, the receiver will not sign…). The answer
  is the stop's reason the office sees; "Something else" asks for a sentence. Never a dead end (D58).
- A document synced before the question existed counts as complete at one page.
- Not yet: "Page n of N" read back from the paper (W4), and the office Follow-ups line for a way out (W8).
- Tests: `stop-capture-model.test.ts` (+3), `loadsContract.test.ts` (+2). Not run on a device yet: the count
  sheet and the multi-page scan need the tablet (enterprise S5 device gate).
