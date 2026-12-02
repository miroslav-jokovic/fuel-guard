# 2026-12-02 — ORC-C2a: `caseColour()` lands before its reader (lane C, Black)

- **Step:** the pure half of ORC-C2: `packages/shared/src/followUpCaseColour.ts` + a table test per colour
  (24 rows, every reason reached). No migration, no API or web reader — those are ORC-C2b, after C1's columns
  are applied on staging.
- **Why split:** C1's migration waits on the order K2 → M1 → C1 (§8.3), and K2 is blocked
  (`2026-12-02-ORC-K2-blocker.md`). The colour depends on no column of its own (`escalationLevel` is an input
  the caller passes; 0 until C1), so lanes R (briefings, `/operations`) and P can build against the one
  function now instead of each writing a colour.
- **Choices made inside D-ORC9, for the owner to see:**
  1. Order: closed → its outcome; open with a settled run → the run's word (resolved / held); snoozed →
     YELLOW; then RED by the first of escalated, critical, past due, recheck failed; else YELLOW.
  2. A run `held` is GRAY even on an urgent, past-due case — held means the facts could not confirm it, and
     D-ORC9's RED is "confirmed". A person still sees it on the desk; it just isn't counted red.
  3. A snoozed line stays YELLOW even if escalated or past due: the snooze is a person's decision (D-ORC10's
     spirit) and an urgent warning already ends it (`isSnoozed`).
  4. Every urgent open line is RED (`critical`) — D-ORC12 "opens RED immediately", with critical stored as
     `urgent` (D-ORC7 amended). On today's desk that makes every open urgent rule line red.
- **Finding for lane K:** `packages/shared/src/ops/playbookContract.ts` declares
  `OPS_SEVERITIES = ["critical", "high", "normal"]` — the second vocabulary the C1 amendment
  (`2026-12-02-c1-amended.md`) ruled out. A playbook's severity becomes `follow_ups.severity`, whose CHECK is
  `urgent · high · normal`; K should rename `critical` → `urgent` (or derive from `FOLLOW_UP_SEVERITIES`)
  before any playbook writes a case. Not fixed here: lane K's file.
