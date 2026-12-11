# DSW-S2 — LOG-3 `eligibility` and LOG-6 `home_fit`

Dispatch workers, Build 1, 2026-12-11, lane RULES (board orders-v 1, steps 1 and 2). Plan:
`../DISPATCH-WORKERS-PLAN.md` §5.3 LOG-3, LOG-6, D-DSW14, D-DSW38, D-DSW70, D-DSW71, D-DSW88, D-DSW92, D-DSW98.
No migration. Nothing a person sees changes. LOG-3 started once RSCH's research types were on main (PR 3321).

## LOG-3

**Files.** `eligibilityRules.ts` holds §5.3's table, stage 1, as one function per row with stable ids:
hours, trailer_type, trailer_length, weight, endorsements, team, tarps, port, licence_restrictions, credentials,
cleared_for_dispatch, shop, booked, broker. `eligibility.ts` runs them for one pair. CHK-4 can run the same list
again on facts read at check time (D-DSW22).

**Answers.** Each rule answers pass, fail or unknown, and names the fact it used or lacked (D-DSW98). Rules are of
two kinds:
- `hard`: an unknown removes the pair (D-DSW14) and is listed under `missingFacts` (D-DSW92).
- `general` (weight, trailer length, licence restrictions; D-DSW71): an unknown leaves the pair, listed under
  `notChecked`. A general rule that **fails** still removes the pair.

**Two figures** (D-DSW98): `eligible` (as it will run when shown) and `passesWhereKnown` (Shadow's measurement,
never shown).

**Rule-by-rule choices**, each a question to MAIN where the plan does not say:
- **Dates.** A credential or shop date is compared with the delivery's UTC day. For every US zone that is the
  local day or the day after, so a credential that lapses before the local delivery day never passes.
- **Endorsements.** Every seated driver must hold them, since each of a team drives. H or X covers hazmat; N or X
  covers tanker (49 CFR 383.93(b)). A TWIC on file with no expiry passes.
- **Tarps and port.** 360 holds no fact for either, so a load that asks for one answers unknown and is left out.
- **Shop.** An open work order alone is not a shop date. Overdue, due on or before the delivery day, or due in
  fewer miles than the trip fails.
- **Booked.** The next commitment starting at or before delivery fails. A next load with no time is unknown.
- **Broker.** Our own loads skip it (§5.7). On an outside load it needs active broker authority and a bond.
- **Company block list and spare-hours rule.** Not built: §16's dispatch settings do not exist yet (question to MAIN).

## LOG-6

`homeFit.ts`, per driver:
- **Drive home.** The miles and drive time from the last stop to the home city's centre use the board's basis.
  The board's 10-hour rest is added when the drive is longer than the drive or shift time left after delivery
  (LOG-17 `hoursLeftAfter`).
- **Time off.** It is intact when home-by is at or before its start. No time off booked is an answer.

LOG-6 computes the facts and never removes a pair.

## Checked

- `eligibility.test.ts`: 31 tests. A clean pair passes every row. Each row has its fail, its unknown, and a
  boundary on each side.
- Two mutants killed: credential `<` → `<=`, and booked `<=` → `<`.
- `homeFit.test.ts`: 9 tests. The rest boundary on each side for drive and for shift, time off exact and a
  millisecond late, and each unknown.
- Ran: shared and api typecheck, and the lints listed in the PR.
