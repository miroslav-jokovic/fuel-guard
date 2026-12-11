# DSW-S2a, part 4 — RES-8 `source_own` and the load posting contract

Dispatch workers, Build 1, 2026-12-11. No migration. Plan: `../DISPATCH-WORKERS-PLAN.md` §5.2 RES-8, LOG-2,
D-DSW48, D-DSW66, D-DSW80, D-DSW86, D-DSW112, E49. Nothing calls it yet, and nothing a person sees changes.

## Built

1. **`packages/shared/src/dispatch/externalLoadContract.ts`**, owned by RSCH by the coordinator's ruling (Q3,
   2026-12-11). It has two shapes:
   - `LoadPosting` is one read of one source, and is what every RES-8 returns.
   - `ExternalLoad` (`{ postings: LoadPosting[] }`, at least one) is LOG-2's output.

   A posting's key is the one `dispatch_postings` stores (PR 3264): `source` matches `^[a-z][a-z0-9_]{1,40}$`,
   `sourcePostingId` is 1–200 characters, and `readAt` is when it was read. The test holds those limits on both
   edges. Left out until the first outside source fills them: the rate (D-RATE7 for ours, U56 for theirs) and
   the posting's free text. The trailer a load needs is null whenever the source does not state it.
2. **RES-8 `source_own`, the answer** (`packages/shared/src/dispatch/research/sourceOwn.ts`): each open load
   becomes a posting, its stops in order, with McLeod's `lon` given as the contract's `lng`. Unknown only when the
   read failed (§5.2). An empty list is an answer, and a list cut at the loads module's cap says so
   (`truncated`).
   - `equipmentRequired` is always null for our loads. The mirror's `equipment` is the assigned trailer's type,
     not the one the load needs (E49, U65).
   - The load's shapes (`OwnOpenLoad`, `OwnOpenStop`) now live in the shared package. The loads module's
     `UncoveredLoad` and `UncoveredStop` are aliases of them, so the list and the unit read one definition.
3. **RES-8 `source_own`, the read** (`apps/api/src/orchestration/playbooks/dispatch/research/sourceOwn.ts`):
   `listUncoveredLoads`, with a thrown read caught and answered as the unit's unknown. It sits in orchestration
   by D-DSW86, and is not listed in `opsPlaybooks` (D-DSW96).

## Checked

`vitest` on `packages/shared/src/dispatch`, the new api test and `uncoveredLoads.test.ts`; shared typecheck and
`build:rn`; `lint:boundaries`; eslint on the touched folders; `check-comment-claims`; the api typecheck once.
