# RW-R2b — a trailer case reads its hauling truck (D-RW57) · 2026-12-09

Lane R (Chat 5, BLUE). This closes RW-R2's BLOCKED-ON. **No migration. Ships switched off:** nothing runs the
gather until RW-R3's runtime is wired.

## What changed

- **`apps/api/src/modules/loads/index.ts`** gains ONE export line, `readTrailersOnLoads`. That is MAIN's leave under
  D-RW57; nothing else in `loads` changed.
- **The gather** (`orchestration/playbooks/repairs/gather.ts`) now handles a trailer case through its hauling truck:
  - It finds the truck on the load McLeod puts the trailer on, via `readTrailersOnLoads`. That is the pairing
    TRAILER-LINK D-TL2 trusts, with one trailer per truck by the map's rule.
  - The position, driver, hours and load it reads are that truck's.
  - A message goes to that truck's driver.
  - When the trailer is on no load a truck is hauling, each of those tools says so. It never guesses from the GPS
    pairing, which was stale on 11 of 88 trailers on 2026-12-04.
  - When the hauler read itself fails, the tools say so, naming why.
- **`RepairsFacts.unit` gains `haulingTruck`** (`{ id, unitNumber } | null`; optional, so older fact sets still
  read).
  - The worker's `the_case` tool says "hauled now by truck N (McLeod's load): position, driver, hours and load are
    that truck's", or "on no load a truck is hauling".
  - A trailer's own `unitNumber` stays null: the roster's trailer number is not read here.

## Cost

`readTrailersOnLoads` is one more fleet-wide read per trailer turn, at most `PAGE_CAP` loads. It is in line with the
three RW-R2 already notes.

## Still open (unchanged)

RW-R1t's question for MAIN: should a trailer be PILOTED by its truck? The same reader could now answer it, but the
detector still judges a trailer only by `pilotAll`. That is a ruling, not code.

## Tests

- **`gather.test.ts`:**
  - the trailer case reads its hauler's truck, position, hours and load;
  - a trailer on no load asks no truck reader and has no driver;
  - a failed hauler read names why.
  - The real-reader recorder test is unchanged: still `expectOrgScoped`.
- **`repairs.test.ts`:** +1 test for the `the_case` hauler words.
- **Mutation:** with the hauler ignored (`truckId = null`), the trailer test goes red.
- shared repairs 27 tests, api repairs 51 tests.
