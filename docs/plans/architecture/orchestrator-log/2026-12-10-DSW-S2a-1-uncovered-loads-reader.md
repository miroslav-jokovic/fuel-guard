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

- **Which loads:** shared `loadBoardState(...).queue === "uncovered"`, the rule the board's `uncoveredCount`
  already uses, applied to open loads (`pending_approval` or `draft`, `external_closed_at` null). It is the same
  rule as the board, not a copy of it.
- **What each load carries:**
  - listed stops in order, with McLeod's coordinates and appointments (`mcleod_removed_at` null, D-MK15; E46);
  - weight, pieces, commodity, hazmat, the customer and the broker's number;
  - the charge, through the module's own `readLoadCharges`;
  - `createdAt`, when the mirror first saw the load.
- **`equipment`** is passed as the mirror holds it and documented as the ASSIGNED trailer's type, never the one
  the load needs (E49, U65).
- **Bounds:** 500 loads (49 were measured, M27), reported as `truncated` instead of being cut. Stops are read in
  chunks.
- **Failures:** a failed read throws. It never answers an empty list.
- **Scoping:** every read is org-scoped.

## Checked

`uncoveredLoads.test.ts`, 4 tests:
- only uncovered loads, with listed stops in order and their charge;
- the filters the reads apply;
- `truncated` at the cap;
- a failed read throws.

Removing the uncovered filter lists the covered load and fails the first test. `expectOrgScoped` holds.
`lint:boundaries`, `lint:table-access`, `lint:filesize`, `lint:funcsize` and `lint:tests` pass, and the api
typecheck passes.

## Next in S2a

RES-1 – RES-7 as units over the existing readers. Samsara's two cycle fields asked of the collector (O12). U27
measured on production, read-only, with this reader. U64. U65.
