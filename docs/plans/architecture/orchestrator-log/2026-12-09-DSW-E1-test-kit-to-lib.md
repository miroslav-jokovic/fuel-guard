# DSW-E1 — the single-question test kit moved out of the ads module

Dispatch workers, Build 1, 2026-12-09. No migration. Plan: `../DISPATCH-WORKERS-PLAN.md` §9 DSW-E1, EF2 (§5.9), E10.

## What was built

- `apps/api/src/modules/ads/workers/evalKit.ts` → `apps/api/src/lib/evalKit.ts` (`git mv`). Its two exports,
  `recordingSchema` and `EvalWorker`, are unchanged. The one import it has, `ForcedToolRequest`, now comes from
  its neighbour `./anthropic.js`. Its comment gains one paragraph on why it lives in `lib/`.
- The three importers in the ads module point at the new path: `agentFixtures.ts` (its import and its
  re-export, so every caller that reads the kit through `agentFixtures` is untouched), `researcherEval.ts`,
  `swipeReaderEval.ts`. Nothing outside the ads module imported it.

Why `lib/`: the kit's only dependency is `lib/anthropic.ts`, `lib/` is not a module, and RES-9 and RES-10
(the posting and rate-confirmation readers, DSW-S3a and DSW-B1) can import it from `orchestration/` or `loads`
without crossing a module boundary.

## Checks

- The five ads worker suites that touch the kit (researcher, swipe reader, checker, copywriter, agent models):
  219 tests pass.
- `scripts/check-agent-fixtures.mjs` and `scripts/check-feature-boundaries.mjs` pass.

## What the plan could not answer

Nothing. E10 still cites the old path (`modules/ads/workers/evalKit.ts:20-43`); that line records what the
code was on the day it was read, and the plan's body is not edited from a build PR.
