# DSW-S2 — the pure halves of CHK-4 and CHK-6

Dispatch workers, Build 1, 2026-12-11, lane RULES (board orders-v 1, step 4). Plan: `../DISPATCH-WORKERS-PLAN.md`
§5.5 CHK-4, CHK-6, D-DSW22, D-DSW40, D-DSW71, D-DSW100. No migration. Nothing a person sees changes.

## Built

`packages/shared/src/dispatch/rules/checks.ts`. A check is research units read again, then a pure rule
(D-DSW40). The reads belong to the job and the executor. These are the rules.

- **CHK-4 `rulesAgain(atProposal, atCheck)`.** There is no second rule set. The caller runs LOG-3's `eligibility`
  on facts read at check time, and this compares the two answers.
  - It passes only when the fresh pair is eligible.
  - It lists every rule whose answer moved, with the fact read at check time, and the hard rules that lacked
    their fact.
  - It refuses to compare two different pairs.
  - Like any re-run, it cannot catch a mistake inside a rule (D-DSW22). The rule's tests and the replay do that.
- **CHK-6 `freshInputs(input, now)`.** A stale input removes the proposal and is never shown with a warning.
  It is stale when any of these holds:
  - RES-1 answers unknown (no position, older than the offline bound, or a stale free time).
  - Any driver's clock is unknown or older than LOG-17's own `HOS_CLOCK_FRESH_MS`. The two lanes share that one
    bound, and use HOURS' "older than" reading: exactly 15 minutes is still fresh.
  - No clock was read at all.
  - RES-7 answers unknown, because the mirror cannot be seen to be current (D-DSW100).

## Plan

D-DSW71 gains the sentence MAIN ruled on RULES Q6: licence restrictions are general in Shadow only, and nothing
is shown while one is not checked.

## Checked

`checks.test.ts` (11 tests) covers:
- each check with one clean case and a planted violation (§5.8);
- the 15-minute clock bound on each side, and a team with one stale clock;
- each kind of stale input.

Also ran shared and api typecheck and the lints listed in the PR.
