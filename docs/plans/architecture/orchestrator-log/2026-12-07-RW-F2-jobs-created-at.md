# RW-F2 — FleetPal jobs carry when they were created · 2026-12-07

Step: RW-F2 · Lane: F (Chat 4) · Plan: `docs/plans/architecture/REPAIR-WORKER-PLAN.md` §1.1 M6, §5 RW-F2.

## What was built

- `apps/api/src/modules/fleetpal/ingest/repair.ts` — `jobsIngest.map` now sends `vendor_created_at` (the
  vendor's `created`) and `vendor_updated_at` (`updated`). Nothing else changes: no migration, no new column.
- `apps/api/src/modules/fleetpal/ingest/mappingParity.test.ts` — for each of the twelve watermarked resources,
  reads the LAST migration definition of its `stage_fleetpal_*` function, takes the `jsonb_to_recordset(...) as
  r(...)` column list, and asserts the mapper sends exactly those keys (none missing, none discarded). Derived from
  the migrations, not a hand-written list.

## Facts verified, with their source

| Fact | Source |
|---|---|
| `fleetpal_jobs` already has `vendor_created_at` and `vendor_updated_at` (timestamptz) | `supabase/migrations/0349_fleetpal_repair_record.sql:190-191` |
| `stage_fleetpal_jobs` already accepts and writes both, in INSERT and ON CONFLICT | `0349_fleetpal_repair_record.sql:503-535`; no later migration redefines it (grep) |
| The mapper never sent either key, so `jsonb_to_recordset` read NULL | `ingest/repair.ts` `jobsIngest.map` on `origin/main` 2abed77a0 |
| The contract already parses both fields | `packages/shared/src/fleetpal/repair.ts` `fleetpalJobSchema`: `created: timestamp`, `updated: timestamp` |
| The vendor sends both on every job | Live spec `GET https://openapi.fleetpal.io/v1/openapi.json` (174 paths, fetched 2026-12-07): `Job.required` includes `created` and `updated`, both `date-time`, read-only |
| Production: 14,926 jobs, `vendor_created_at` null on 14,926, `vendor_updated_at` null on 14,926 | `supabase db query --linked`, read-only, 2026-12-07 ~16:20Z |
| Production's `jobs` sweep is healthy and current: watermark 2026-12-07 16:01:44Z, last run 16:06:38Z, no error | `fleetpal_sync_state`, same read |
| Every other watermarked mapper already sends every column its function accepts | `mappingParity.test.ts`, 12 of 12 green |
| The new test fails without the fix (`jobs` misses both columns; the jobs-dates test reads `undefined`) | Mutation run 2026-12-07: fix removed → 2 failed; restored → 13 passed |

## What this does NOT fix — the 14,926 rows already staged

The sweep asks FleetPal only for jobs changed after the `jobs` watermark (`updated_after`, exclusive; `run.ts`).
A job nobody edits again is never re-read, so after this ships only new or edited jobs gain their dates. The
existing rows need one full re-walk of `jobs`, the 0425 pattern: clear that one resource's watermark (NULL is
0334's "never run"), and the next sweep restages all ~15k jobs idempotently through the same function.

⚠ **The re-walk must not ship with this change.** A release runs migrations FIRST, then the code, and the sweep
runs about hourly. If the reset applied while the old mapper was still serving, one sweep in that window would
re-walk every job with the old mapper, move the watermark to now, and leave every date null again — silently. So
the reset is a separate, migration-only step, merged only after this change is live in PRODUCTION.

BLOCKED-ON: a migration number for the `jobs` watermark reset (RW-F2b), merged after RW-F2 is released — MAIN.

## Open items

- `invoice.attachment_count` (plan §5 RW-F2's second half) depends on Q-RR4 having proved the webhook moves; the
  BUILD brief's §F scopes RW-F2 to `vendor_created_at` only, so it is not built here.
