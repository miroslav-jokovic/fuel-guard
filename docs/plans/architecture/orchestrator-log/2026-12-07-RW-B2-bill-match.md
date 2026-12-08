# RW-B2 — the bill matcher and the VMRS pick · 2026-12-07 · lane B (Chat 3)

REPAIR-WORKER-PLAN D-RW5 (the ladder), D-RW10 (components from our table), D-RW6 (replay). No migration.

## What was built

- `fleetpal/bills/matchBill.ts` — the ladder, pure: duplicate (same file, or the bill's number already invoiced at
  the store) → store (chain store number, phone E.164, street + ZIP; two rungs that disagree hand off) → unit
  (a VIN whose check digit holds, else the printed unit number; a valid VIN we do not run hands off) → open
  paperwork (an OPEN/COMPLETED work order on the unit with an OPEN `WORK_ORDER` PO at the store; a printed
  number that is ours must name it). Every "not exactly one" is `hand_off` with its reason and what was found.
- `fleetpal/bills/vinCheckDigit.ts` — 49 CFR 565.15's check digit (none existed in the repo).
- `fleetpal/bills/matchSources.ts` — the org-filtered reads, with an `asOf` view of the past for the replay.
- `fleetpal/bills/vmrsPick.ts` — our VMRS table (every component this fleet's jobs carried) and `pickComponent`:
  a proposal outside it, or not a code, is a hand-off. Codes only (D-FP8).
- `repairBills/replay/matchScore.ts` (pure, tested) and `matchReplay.ts` (`orc:repair-bills-match`, person-run).
- `corpus.ts` now takes its invoice-number normal form and VMRS pattern from the matcher (one definition each).

## Facts verified, with their source

| Fact | Source |
|---|---|
| Chain stores carry their number as the last word of the FleetPal name ("Love's 169", "TA Wildwood 0053", "Boss Shop 19"); the corpus's 225 stores include Love's 104, TA Petro 36 | production, read-only, `fleetpal_vendor_locations` ⋈ `fleetpal_vendors`, 2026-12-07 |
| Store phones are stored E.164; 2,613 of 2,744 repair stores have one, 2,603 distinct | production, read-only |
| Units: 547 rows, 534 with a VIN, 525 distinct VINs, 538 distinct numbers, 100 archived | production, read-only |
| Work orders CLOSED 5,856 · COMPLETED 139 · OPEN 54 · CANCELED 6; WORK_ORDER POs CLOSED 3,114 · OPEN 171 · CANCELED 8 | production, read-only |
| 264 distinct VMRS components over 14,940 jobs, every job has one | production, read-only |
| `/v1/vmrs-components/` filters by `code` | `docs/FleetPal/Fleetpal API.json` (gitignored copy of the live spec) |

## The replay (301 read corpus bills, RW-B1's saved reads, FleetPal as of each invoice's entry)

| Outcome | Bills |
|---|---|
| Attach to an open work order | **148 (49%) — all 148 the person's own work order, unit and store** |
| Duplicate | 0 |
| Hand-off | 153 |

**Wrong writes: 0.** Hand-off reasons: no unit 55 · no store 45 · nothing open 25 · VIN not in fleet 11 · no bill
number 5 · our printed number names other paperwork 4 · two stores 3 · two open work orders 2 · two units 2 ·
store conflict 1.

- **Rung 5 is a hand-off, not "create" (a change to D-RW5 — see Q below).** The first run created on rung 5: all
  25 bills that found nothing open had the wrong unit (23) or store (2), so 25 wrong work orders. 19 of the 23 are
  trailer repairs whose bill names the TRUCK that pulled the trailer in (unit number and VIN read right; the
  office typed the trailer). A bill cannot tell those apart.
- **No store (45):** 39 read a phone that is not the one FleetPal holds for the store the person chose, 6 read no phone.
- **No unit (55):** 21 printed a unit number that is none of ours and no VIN; 17 printed neither; 14 printed only
  a VIN that failed its check digit (a misread); 3 both, neither usable.
- **Found but not the person's, inside a hand-off: 29** (unit 23, store 7, one bill both). Nothing is written; the
  person sees them as "found on the bill" — the nothing-open hand-off says which truck the bill names.
- **The bill's number** (scored, not a pick): from the invoice number 93 right / 5 differ; from the shop's work
  order number 141 right / 8 differ. Numbers printed "SSS NNNNNN" (TA/Petro style, 37 bills) were typed whole on
  27, as the last six digits only on 9, otherwise on 1: the office is inconsistent, so no rule follows it. Most of
  the rest differ by a digit dropped or swapped where the number was typed.
- **VMRS:** 308 of the corpus's 323 jobs (95.4%) carry a code that some OTHER work order also used — the ceiling
  for `pickComponent` without a hand-off. Leave-one-out by work order (jobs' own creation time is not staged, M6).

## Open item for MAIN

- **Q (D-RW5 rung 5): a bill with nothing open is a hand-off until a replay shows "create" right.** Recommend
  keeping it so in phase 1: on the past, nothing-open meant wrong unit every time. Under D-RW24 every work order is
  approved in 360 first, so a bill normally arrives to open paperwork; the 25 are the person's to place (most are
  a trailer behind the named truck). The owner's hand-off acceptance (Q-RW8) now reads 153 of 301.

## Blockers

None. RW-B3 needs a migration number from MAIN and lane M's inbox contract.
