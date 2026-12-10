# DSW-S2a, part 1 — the reader that lists uncovered loads

Dispatch workers, Build 1, 2026-12-10. Plan: `../DISPATCH-WORKERS-PLAN.md` §9 DSW-S2a ("the reader that lists
uncovered loads (E49)"), §5.2 RES-8 `source_own`, D-DSW66, M27. No migration. Nothing a person sees changes.

## Why it comes first in S2a

E49: "The server counts them and no function lists them." `source_own` (flow A's first source, our own open loads
with no truck) and U27's measurement both start from that list. S2a's gate is "nothing for the readers and U27",
so it needs nobody.

## Built

`apps/api/src/modules/loads/uncoveredLoads.ts`, `listUncoveredLoads(admin, orgId)`, exported from the `loads`
module:

- **No price:** a load's charge is read only by the readers pinned in `loadRatesRoutes.test.ts`, each behind `dispatch.load_rates`. Whether the dispatch workers read one is decided in the step that needs it (RES-12).
- **Which loads:** shared `loadBoardState(...).queue === "uncovered"`, the rule the board's `uncoveredCount`
  already uses, applied to open loads (`pending_approval` or `draft`, `external_closed_at` null). It is the same
  rule as the board, not a copy of it.
- **What each load carries:**
  - listed stops in order, with McLeod's coordinates and appointments (`mcleod_removed_at` null, D-MK15; E46);
  - weight, pieces, commodity, hazmat, the customer and the broker's number;
  - `createdAt`, when the mirror first saw the load.
- **`equipment`** is passed as the mirror holds it and documented as the ASSIGNED trailer's type, never the one
  the load needs (E49, U65).
- **Bounds:** 500 loads (49 were measured, M27), reported as `truncated` instead of being cut. Stops are read in
  chunks.
- **Failures:** a failed read throws. It never answers an empty list.
- **Scoping:** every read is org-scoped.

## Checked

`uncoveredLoads.test.ts`, 4 tests:
- only uncovered loads, with listed stops in order, and no price read;
- the filters the reads apply;
- `truncated` at the cap;
- a failed read throws.

Removing the uncovered filter lists the covered load and fails the first test. `expectOrgScoped` holds.
`lint:boundaries`, `lint:table-access`, `lint:filesize`, `lint:funcsize` and `lint:tests` pass, and the api
typecheck passes.

## Next in S2a

RES-1 – RES-7 as units over the existing readers. Samsara's two cycle fields asked of the collector (O12). U27
measured on production, read-only, with this reader. U64. U65.

## U64 measured (same PR)

Read-only on production, 2026-12-10 17:31 UTC (`jobs` where kind `sync_hos`, and the newest `hos_duty_segments`
row of the last two days for the fleet's organization):

- The collector ran at 02:12, 08:10 and 14:13 UTC: one run every six hours, each taking 3–4 minutes.
- The newest stored period had started at 14:11 and was written at 14:15, 3 h 20 min before the read. Just
  before the next run it is about six hours late.
- No period was left open.

**Answer:** today's part of the cycle is read from Samsara's clock (five minutes fresh), the stored periods only
for earlier days. Recorded in the plan's U64 row.

## U65, the mirror's half (same PR)

Read-only on production, 2026-12-10. The mirror carries no temperature. `mcleod_dispatch_movements.trailer_type`
is filled on only 75 movements in 90 days; the assigned trailer's type lives on `loads.equipment`.

| Delivered McLeod loads, 90 days | Loads |
|---|---|
| With a trailer type | 12,707 |
| With a commodity (65 different words) | 3,379 (27%) |
| Whose commodity ran on one trailer type at least 95% of the time | 715 (645 of them one generic word) |

The most common word ran on the leading type 59% of the time. 31 of the 39 loads uncovered at the time of the
read carry a commodity.

**Answer:** the commodity does not tell the trailer, any more than the customer does (M33). Left: McLeod's
order temperature (API only, never SQL) and the rate confirmation's equipment line (DSW-B3). No commodity word
is written into this public repository.
