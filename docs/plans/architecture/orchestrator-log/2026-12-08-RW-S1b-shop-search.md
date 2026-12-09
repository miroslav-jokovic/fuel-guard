# RW-S1b — the repair search engine (REPAIR-SEARCH-PLAN RS6), 2026-12-08

Lane S (Chat 6 PURPLE). Branch `claude/rw-s1b-shop-search`, from `origin/main` `d5797215d`. No migration.

## 1. What was built

| Part | Where | What it does |
|---|---|---|
| Chips | `packages/shared/src/roadRepair/chips.ts` | §6.1's nine problem chips and their VMRS systems; `chipsOfVmrsSystem(system, unitKind)` for a caller that knows the system |
| Dedupe | `packages/shared/src/roadRepair/dedupe.ts` | §6.5: one shop seen twice is one row — our shop naming its Overture place, or the same E.164 phone within 300 m (never the phone alone) |
| Ranking | `packages/shared/src/roadRepair/rank.ts`, `rankModel.ts` | §6.3–§6.4: eligibility, the four groups (used before → truck-care chain → other truck shops → call first), the order inside a group, plain reasons, and every fact with its source and date (D-IRS7). Pure and deterministic |
| Overture reader | `apps/api/src/modules/overture/placeReads.ts` | The serving release, and its places in a map box by category, paged past PostgREST's 1,000 rows. Global data: no org filter |
| Search | `apps/api/src/modules/roadrepair/shopSearch.ts` | Reads this org's `repair_shops` in the box and their claims, gets Overture and "used before" through its deps, runs the ladder 25 → 50 → 100 → 150 mi in at most two read rounds |
| **The reader for lane R** | `apps/api/src/orchestration/repairShopSearch.ts` | `findRepairShops(admin, env, orgId, { unit, position, chip, canMove, load })` → `ShopSearchResult`. Wires `overture` and `fleetpal`'s exports; holds the serving release for 5 minutes |
| Bench | `apps/api/src/scripts/shopSearchBench.ts` | p95 on a production-sized database (§3) |
| Test fixture fix | `apps/api/src/testing/postgrestFixture.ts` | `gt/gte/lt/lte` compared numbers as text (`-87.9 >= -88.2` was false), so any longitude range matched the wrong rows. A number against a number now compares as numbers; text and ISO dates as before |

### The reader's contract (for lane R)

```ts
findRepairShops(admin, env, orgId, {
  unit: { kind: "truck" | "trailer", id },
  position: { lat, lng, at, source },          // the caller's own read (Samsara, the driver, a person)
  chip: RepairChip,                            // REPAIR_CHIPS; chipsOfVmrsSystem() maps a VMRS system to chips
  canMove: boolean | null,                     // null → nothing filtered, and "can_move" is asked
  load: { hazmat: boolean | null, reeferRunning: boolean | null } | null,   // null = not loaded
  now?: Date,
}) → {
  candidates: RankedCandidate[],   // rank, group, shopId | overtureId | fleetpalLocationId, name, kinds, phoneE164,
                                   // address, lat/lng, precision, distanceMiles, reasons[{code,text}], facts[{fact,value,source,asOf}]
  radiusMiles, widest,             // where the ladder stopped; widest = even 150 mi was not enough
  questions,                       // "can_move" | "hazmat" | "reefer_running" — what a person must still ask
  origin: { …position, ageMinutes, stale },   // stale past OFFLINE_BOUND_SECONDS (15 min)
  excluded: { blocked, closed, cannotDo, cannotReach, unsupported },
  sources: { overtureRelease, overtureAsOf, repairCodesUnavailable },
}
```

A shop is named by `shopId` when it is on our list, else by `overtureId` (an Overture place we have no row for).
RW-R4's work-order draft needs a FleetPal vendor location, so it can draft only for a candidate with
`fleetpalLocationId`; anything else is a hand-off. That is lane R's rule to write, stated here so it is not missed.

## 2. Facts verified, and their sources

| Fact | Source |
|---|---|
| Newest migration on `origin/main` is 0741; 0739 (Overture tables) is in production | `git ls-tree origin/main supabase/migrations`, 2026-12-08; production schema at 0741 per the v2026.12.08 release |
| `repair_shops` in production: 2,745 rows, 1 org; 1,965 placed (1,363 exact, 437 approximate, 165 city), 780 unplaced; kinds 1,530 chain store, 1,029 shop, 128 tow, 58 mobile; 2,613 with a phone; 0 blocked, 0 preferred, 1 archived | `supabase db query --linked`, read-only, 2026-12-08 |
| `repair_shop_claims` 0 rows, `overture_places` 0 rows (no release published or loaded yet), `breakdowns` 0 rows | same |
| 4,576 FleetPal purchase orders carry a vendor location | same |
| `repair_shops` has `idx_repair_shops_org_lat (org_id, lat)`; `overture_places` has `idx_overture_places_box (release, lat, lng)` | `0673_repair_shops.sql:96`, `0739_overture_places.sql:82` |
| A claim's newest row wins; `available_now` always expires; `can_do` always names a chip | 0673's CHECKs `repair_shop_claims_available_expires`, `repair_shop_claims_chip_for_can_do` |
| `breakdowns.problem_chips` is `text[]` with no CHECK — the chip keys are this PR's to define | `0681_breakdowns.sql:37` |
| "Used before" is `fleetpal`'s `readUsedBefore` (0674 + VMRS codes via `vmrs.ts`, one-hour cache, `TTL_MS`) | `apps/api/src/modules/fleetpal/usedBeforeReads.ts`, `vmrs.ts:31` |
| A position is stale after 900 s | `packages/shared/src/livemap.ts:72` `OFFLINE_BOUND_SECONDS` |
| `haversineMiles` already exists in `shared/ai.ts`; `UnitKind` and `rankCandidates` are taken names in shared | the shared build's TS2308 errors; reused `haversineMiles`, named ours `RepairUnitKind` / `rankRepairShops` |
| The API and Supabase are in one region; a call costs "tens of ms in-region" | `AWS-MIGRATION-PLAN.md` D-AWS3 |

## 3. p95 — measured

`pnpm --filter @silvicom/api exec tsx src/scripts/shopSearchBench.ts --searches 300 --rtt-ms 0,20,40,100,150`, on a
laptop, 2026-12-08. Every migration applied to PGlite; the search's own code unchanged; 0674's function for real. Data is
synthetic and generated at run time (never committed) at production's sizes: 2,745 shops with production's
kind and precision mix, 86,127 Overture places by §1.4's category counts, 4,576 repair purchase orders over 797
stores. Shaped as 60 metro clusters plus a rural spread, one metro holding 6 % of everything. 300 searches: all nine
chips, a third trailers, a fifth "can't move", a seventh loaded.

| Round trip per call | p50 | **p95** | p99 | max |
|---:|---:|---:|---:|---:|
| 0 ms (database + ranking only) | 4 ms | **18 ms** | 39 ms | 53 ms |
| 20 ms | 68 ms | **123 ms** | 144 ms | 178 ms |
| 40 ms | 128 ms | **221 ms** | 248 ms | 296 ms |
| 100 ms | 323 ms | **553 ms** | 588 ms | 715 ms |
| 150 ms | 468 ms | **789 ms** | 814 ms | 978 ms |

5.9 calls per search on average (some run side by side). The ladder stopped at 25 mi for 216 of 300 searches, 50 mi for
60, 100 mi for 13 and 150 mi for 11. 70.8 candidates per search.

**Budget: p95 ≤ 800 ms. Met at every in-region round trip, and still met at 150 ms per call.** The bench asks for the
serving release on every search; `findRepairShops` holds it for five minutes, so production makes one call fewer.

Not measured here: a cold VMRS code lookup. `vmrs.ts` holds codes for an hour, so the first search near a store in an
hour may wait on FleetPal (10 s deadline). A FleetPal outage does not fail the search: the repairs still show, under
"unknown", with `sources.repairCodesUnavailable`.

## 4. Readings of the plan I made, for MAIN to confirm or overrule

1. **A FleetPal store with no history for this chip** is listed as "call first" ("In our FleetPal list — call
   first", or "Used for other repairs ×N — call first") rather than dropped. §6.4's support list does not name it, and
   dropping it would hide a shop we pay. Not for the tow chip: a repair store is not a tow.
2. **The ladder's "≥ 5 eligible" counts groups 1–3 only**, not "call first" rows. Otherwise five unvouched places
   at 25 miles would stop the search before a verified shop at 40.
3. **The tow chip is supported only by tow evidence** (a towing place, a tow-kind shop by name, a `can_do:tow` or
   `tow_heavy` claim, TOW history). A truck repair shop does not support "needs a tow".
4. **A loaded unit with unknown hazmat ranks as hazmat** ("Ask: hazmat" on every row, all in "call first") and the
   answer asks the question. That is the safe side.
5. **The truck words are exactly §1.4's seven**: truck, diesel, trailer, fleet, semi (as a word), heavy, commercial.
   §1.4 ends with "…"; no other word was measured, so none is added.
6. **032 belongs to two chips** ("Won't start" and "Lights / electrical"), as §6.1 writes it; **001 counts as reefer
   only on a trailer** (§6.1 "001 (trailer)").

## 5. Not in this PR (named, not skipped)

- **DVIR defect → chip table (spike S5).** It needs 180 days of Samsara `/defects/stream` read live. That is its
  own step, RW-S1c, if MAIN wants it before RW-R4. Lane R's detectors can map FleetPal defects with
  `chipsOfVmrsSystem` now.
- **Warning lamp ECU module → chip table (§6.2).** "Every module seen in production" needs the production lamp
  modules read and cited. Also RW-S1c.
- **The 24/7 line catalogue (§7.3).** It is UI content for RS7, curated with a source URL per line.
- **The backtest and truth set (§9.2, §9.3).** These are RS6's go-live exits (Q-IRS16), not the engine's. The backtest
  needs Samsara positions at each work order's start, and the truth set needs a person calling 100 shops. Both run once
  Overture is loaded in production.
- **The Overture freshness alarm** is still blocked (RW-S1a log §4).

## 6. Blockers

- None for this PR. Nothing ships on: the search is read-only, and its only caller will be lane R's `repairs`
  worker (off, Shadow) and RS7's screen (not built).
- The search answers from our 1,965 placed shops alone until an Overture release is published and loaded. That
  needs the first `workflow_dispatch` of `overture-places.yml` and `OVERTURE_LOAD_HOURS=24` on the worker. **Owner →
  MAIN**: say when to dispatch it.
