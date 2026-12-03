# 2026-12-03 — Q-ORC20: one Samsara read budget for every process

Built the owner's ruling (a) (orchestrator-log `2026-12-03-rulings-q16-q23.md`), before ORC-P3/P4 add Samsara reads.

## What was built

- **Migration 0708** (new table, so its reader ships in the same PR — process v2 R2): `samsara_read_budget`, one
  row per (Samsara org key, tier), RLS on, no client policy. `lease_samsara_read_tokens(org, tier, rate, capacity,
  want)` refills by the database clock under a row lock and grants up to `want` whole tokens, or says how long to
  wait. `penalize_samsara_read_tier(org, tier, retry_after_ms)` closes the tier for every process until
  Retry-After (capped at 10 min) and restarts the bucket empty. Execute granted to `service_role` only.
- **Governor** (`samsaraGovernor.ts`): `governorAcquire` spends a locally leased block (10 asked, capped by the
  bucket's one-second capacity, unspent tokens expire after 1 s), leases again when it runs out, and falls back
  to the old in-process bucket (`governorTake`) when the function errors — logged at most once a minute per tier.
  `governorPenalizeShared` records a 429 in the row, closes this process, drops its block. Rates stay in TS
  (`SAMSARA_TIER_RATE` × share), handed to SQL — no second list.
- **`samsaraHttp.ts`**: uses the shared budget for governed endpoints; logs EVERY 429 as `[samsara] 429` with path,
  tier, Retry-After, attempt (never the token).
- The header comment no longer says "per process".

## Tests

`supabase/tests/samsara-read-budget.test.mjs` (two concurrent leases never exceed capacity; refill by time,
capped; penalty closes every caller; caps; RLS and grants). `samsaraGovernorShared.test.ts` (block spend, lease
expiry, wait/defer, penalty, fallback + log, 429 log). Existing governor tests unchanged and green.

## Not done

A server with no Supabase configured (unit tests only) uses the in-process bucket alone — by design.
