# DSW-S2 — LOG-4 `trip_math`, LOG-5 `economics`, and LOG-18's conditions: a trip's miles, each load's rate per mile against our own loads of the same length, and what a "non-hazmat" can never hide

Dispatch workers, Build 1, 2026-12-11, lane RULES (board orders-v 1, steps 2 and 3). Plan: `../DISPATCH-WORKERS-PLAN.md`
§5.3 LOG-4, LOG-5, D-DB4, D-DSW69, D-DSW118, D-DSW48, M41, §17. No migration. Nothing a person sees changes. Stage 1 only:
no fuel, tolls or pay.

## Built — LOG-4

`packages/shared/src/dispatch/rules/tripMath.ts` (pure):

- **Two bases, one per answer.** With no routed legs it uses 360's own estimate, which is the dispatch board's
  (`boardMiles`, `BOARD_PLANNING_MPH`, D-DB4). A second estimate could give a dispatcher a different distance for
  the same leg than the board beside it. With RES-14's legs it is routed on every leg; one failed leg makes the
  routed answer unknown, with that leg named. Routed and estimated legs are never summed together.
- The legs are split into `empty` (free place → first pickup) and `loaded` (every leg after). Each leg ends at a stop,
  so it is LOG-17's `legDriveMs` for that stop.
- Unknown when the free place or any stop has no coordinates, or the trip is not a trip (no stops, first stop not
  a pickup, last not a delivery). Arrival and hours left are LOG-17's, not this unit's.

## Built — LOG-5

`packages/shared/src/dispatch/rules/economics.ts` (pure, D-DSW16):

- **The figure.** The rate is divided by empty plus loaded miles. It is compared with the middle of our own loads
  in the same length band, on the same basis. The bands are M41's five (`M41_BAND_EDGES`: 150, 300, 500, 800;
  a load exactly at an edge goes in the longer band). §17 lets DSW-M0 reset them, so they come in through the
  policy.
- **Thin bands (D-DSW118).** A band with fewer than `minLoadsPerBand` of our loads merges with the next longer
  band, then the next, until it has enough. The merged bands are recorded on every load (`comparedWith.bands`).
  The longest band has no longer neighbour, so it borrows from the next shorter one (question to MAIN).
  - The bare figure is used only when the whole basis is thin, and then for every load. One search never mixes
    the two measures.
- **Lure guard.** A ratio above `lureCapRatio` is ordered at the cap and marked `capped`; its own ratio is kept.
  The cap is not set yet (§17), so null means not set: nothing is capped, and each load says `cap_not_set`.
- **No rate posted.** The load gets no figure and goes after every rated load, fewest empty miles first
  (`economicsOrder`). Days of truck time are carried and order nothing.
- Unknown loaded or empty miles make that one load unknown, with the reason. The search still answers.
- It does **not** put our own loads first (D-DSW66) and does not use fit. Those are the order rule's (D-DSW89).

## Values Shadow starts with (MAIN's ruling on RULES Q2/Q3, board 2026-12-11)

- `SHADOW_ECONOMICS_POLICY`: M41's bands, `minLoadsPerBand` 13 (M17, §17; DSW-M0 confirms per rung), `lureCapRatio`
  null. Each load records `cap_not_set` until the cap is set from a measured spread; outside postings arrive in
  Build 3.
- D-DSW118 now says what the longest band does: it borrows from the next shorter (the one plan sentence MAIN handed
  this lane).

## LOG-18, version 2 (MAIN's ruling on RULES Q1, board 2026-12-11)

PR 3324 merged LOG-18 with absence phrases. The ruling keeps them on four conditions, now in the code and its
module comment:
1. A phrase names the bare-word terms it negates (`negates`) and suppresses only an occurrence inside its own match.
2. Strong signs never pass over, whatever the text says (`strong`):
   - a UN/NA number, a placard, "HM", the H/N/X endorsements;
   - a tank(er) endorsement, and "TWIC required" (new term);
   - a hazard class (new term, 49 CFR 173.2's nine classes with a division). "Class N" directly followed by
     truck(s), tractor(s), vehicle(s) or CDL is not a hazard class (MAIN, RULES Q5). The exclusion touches no
     other term.
3. Every passed-over occurrence stays in the answer and so in the flow record. Shadow counts those against RES-9 as
   U73 (new §7 row).
4. The module comment cites the ruling and names the residual risk: a hazmat posting that says only "non-hazmat"
   and has no strong sign rests on RES-9 and, at booking, CHK-4.

The unit's version goes from 1 to 2. Nothing has run it yet.

## Checked

LOG-18: 76 tests now. Each strong sign is tested inside a "non-hazmat" posting; a phrase cannot negate a strong
term (the list's own test); hazard classes and the vehicle-class look-alikes.

`tripMath.test.ts` (13 tests: the board's figures leg by leg, empty/loaded split, zero empty miles, each unknown;
routed legs taken as given, a failed leg named, leg-count mismatch, a negative leg; the trip's shape).


`economics.test.ts` (32 tests) covers:
- each side of every band edge;
- a band at the minimum and one short of it, a chained merge, the longest band borrowing shorter, an empty band;
- the whole-basis bare fallback, and the median of an even count;
- the lure cap at and above, and the cap not set;
- no rate, unknown miles, days ordering nothing, and the policy checks.

Two mutants were killed: band edge `<` → `<=` (4 tests fail) and lure `>` → `>=` (1 test fails).
`pnpm --filter @silvicom/shared typecheck`, the api typecheck, `lint:boundaries`, `lint:filesize`,
`lint:comment-claims`, `lint:shared-contracts`, `lint:tests`, `lint:secrets`.
