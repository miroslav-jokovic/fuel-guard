# DSW unit contract — `packages/shared/src/dispatch/unit.ts`

Dispatch workers, Build 1, 2026-12-11, lane PLAT (board orders-v 1, step 1). Plan:
`../DISPATCH-WORKERS-PLAN.md` D-DSW16 (one unit, one job, one contract), D-DSW18 (the unknown answer),
D-DSW98 (a rule names the missing fact). No migration. Nothing a person sees changes.

## Why it comes first

The RSCH, RULES and HOURS lanes each write units that return a value or `{ unknownWhy }`. If each lane
declared that shape itself, Build 1 would hold three copies of one contract. This PR lands the one
definition they import.

## Built

- `Unknown = { unknownWhy: string }` and `UnitAnswer<T> = T | Unknown` — the shape repair research
  already uses (`ops/playbooks/repairsTools.ts`, D-RW12), so the two builds read alike.
- `isUnknown(x)` — true only for an own, string `unknownWhy`; falsy values (`0`, `""`, `false`, `null`)
  are known answers.
- `unknownAnswer(why)` — refuses a blank reason (D-DSW98: the person taking the case must be told which
  fact is missing), and one longer than 300 characters (`UNKNOWN_WHY_MAX`), the limit of the flow
  record's `unknown_why` column in PR 3264 — so a too-long reason fails a unit's test, not a Shadow insert.
- `UnitMeta { key, version }` with `unitMeta(key, version)`: key `^[a-z][a-z0-9_]{1,62}$`, version a
  positive integer. The flow record keys `dispatch_unit_runs` on these in DSW-F1b.

## Checked

`packages/shared` unit tests for the file (boundaries on both sides of the key length and the version),
`pnpm --filter @silvicom/shared typecheck`, api typecheck once before push.
