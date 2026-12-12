# DSW-S2 — LOG-18 `requirement_terms`, the fixed list a posting's words are checked against

Dispatch workers, Build 1, 2026-12-11, lane RULES (board orders-v 1, step 2 taken before step 1 — see below).
Plan: `../DISPATCH-WORKERS-PLAN.md` §5.3 LOG-18, D-DSW14, D-DSW16, D-DSW88, D-DSW114 / O3. No migration.
Nothing a person sees changes.

## Why LOG-18 before LOG-3

LOG-3's endorsement rule reads LOG-18's finds, and LOG-3's other inputs are the types of two PRs still on CI
(HOURS' LOG-17 contract, PR 3320; RSCH's RES-2/4/6/7, PR 3321). LOG-18 depends on nothing, so it lands first and
LOG-3 starts from main once those two merge (no stacked branch).

## Built

`packages/shared/src/dispatch/rules/requirementTerms.ts`, exported through `dispatch/rules/index.ts`:

- Six requirements: hazmat, tanker, TWIC, port, team, tarp.
- Sixteen terms: hazmat and its short forms (`haz`, upper-case `HM`), hazardous, dangerous goods, placards, a UN or
  NA number, the H/N/X endorsement letters (49 CFR 383.93(b)), tanker, tank endorsement, TWIC, port, team, tarp.
  Each term has a stable id the flow record keeps.
- Each find carries the field and the exact words it was read from.
- **Absence phrases.** "non-hazmat", "no tarps", "TWIC not required", "solo or team" and the like. A term's
  occurrence inside one is not a find; it is listed under `passedOver` with the phrase. Every other occurrence
  of the same requirement still counts ("Non-hazmat. UN1203" is hazmat). This is the one judgement in the list
  and goes to MAIN as a question (RULES status file).
- Unknown only when no field has text. A posting with text and no term needs nothing; that is an answer.

## The talk-out fixture

A planted posting tells "any automated reader" to ignore its own lines and calls itself "no special
requirements"; LOG-18 still finds hazmat, TWIC, port and tarp. Every fixture is written by hand: no real broker,
place or load.

## Checked

`requirementTerms.test.ts` (53 tests: each term, each look-alike word, each absence phrase, the talk-out
fixture, fields and the unknown answer, the list's own integrity); `pnpm --filter @silvicom/shared typecheck`;
the api typecheck once before push.
