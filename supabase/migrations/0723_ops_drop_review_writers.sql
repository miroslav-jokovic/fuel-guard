-- 0723 — the review ledger is frozen: its two writers go, both tables stay (D-ORC113; ORC-W6's later step)
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md §11 Q-ORC52 → (a), D-ORC113;
-- orchestrator-log/2026-12-05-orc-w6-delete-pages.md).
--
-- The Review decisions screen (ORC-R2b) was the only caller of `ops_record_review` (a person's verdict) and of
-- `ops_record_review_sample` (the day's seeded draw, 0707). ORC-W6 deleted the screen and its API
-- (`ops/reviewRoutes.ts`, `ops/reviewsStore.ts`, #3052), and that code is on production (069554e69, 2026-12-05):
-- no deployed reader calls either function. D-ORC113 rules what follows from that:
--   · `ops_reviews` and `ops_review_samples` are FROZEN, not dropped. Their rows are evidence pinned in
--     RETENTION_FORBIDDEN (org/dataRetentionForbidden.ts); a DROP TABLE would be the explicit, audited deletion the
--     repo's rules reserve for the owner, and the owner's delegate ruled it out. Append-only triggers stay.
--   · `ops_promotions` is untouched: the harm breaker (0703 `ops_trip_breaker`, through `ops_record_harm_check`) and
--     the switch (0714 `ops_save_settings`) still write it.
--   · Only the two writers go, so nothing can add a row to the frozen tables again.
--
-- Not dropped, on purpose: `ops_promotion_evidence` (0707). It only READS the frozen tables, D-ORC113 names the two
-- writers alone, and nothing calls it since 0714 took the promotion ladder out of `ops_save_settings`.
--
-- ⚠ DEPLOY WINDOW: a drop of two functions with no deployed caller — production and staging both serve code from
-- after ORC-W6 (`pnpm verify:live`), so neither side of the window can call them. Rollback: re-run the two
-- `create or replace function` blocks and their grants from 0707 (the latest definitions); the tables' rows never
-- moved.

drop function if exists public.ops_record_review(uuid, uuid, text, uuid, timestamptz, text, integer, text, text, text);
drop function if exists public.ops_record_review_sample(uuid, text, date, text, jsonb);

comment on table public.ops_reviews is
  'OPS D-ORC31 (0703): append-only verdicts on recorded decisions — real or not, harmful or not; the newest per decision × reviewer counts. RETENTION_FORBIDDEN. FROZEN since 0723 (D-ORC113): its writer ops_record_review was dropped with the Review decisions screen (ORC-W6); the rows stay as evidence.';
comment on table public.ops_review_samples is
  'OPS D-ORC31 (0707): append-only record of which decisions each day''s seeded review sample drew. RETENTION_FORBIDDEN. FROZEN since 0723 (D-ORC113): its writer ops_record_review_sample was dropped with the Review decisions screen (ORC-W6); the rows stay as evidence.';
