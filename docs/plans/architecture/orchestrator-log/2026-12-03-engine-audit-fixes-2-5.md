# 2026-12-03 — engine audit fixes, part 2: defects 2 and 5 (migration 0707)

The coordinator's engine audit of 2026-12-03 found five defects in lane K's engine. Part 1
(`2026-12-03-engine-audit-fixes-1-3-4.md`, #2945) fixed the three that needed no schema. This entry covers
the two that do. Under process v2 the migration ships in its OWN PR, and the API code that calls its new
function ships in the merge after migrate-staging has applied it (part 3).

## Defect 2 — D-ORC31's sample was a suggestion, not the evidence (MED)

- **Found:** 0703's `ops_record_review` accepted a verdict on ANY act step or held verify, and
  `ops_promotion_evidence` counted every reviewed decision. So a reviewer could grade the decisions they liked
  and carry a promotion on them. That contradicts D-ORC31: "drawn by a seeded pure function in shared, so nobody
  chooses which decisions get graded".
- **0707:** adds a new append-only table, `ops_review_samples` (RLS on, `ops_append_only` trigger,
  RETENTION_FORBIDDEN, module `ops`). It is written only by `ops_record_review_sample`, which is
  service-role only and refuses a decision that is not this org's, not this playbook's, or not reviewable.
  - `ops_record_review` refuses (22023) a verdict on a decision outside the recorded sample, unless the
    verdict names a harm. A harm flag can only lower a playbook, and refusing it would silence a person who
    saw a harmful send.
  - `ops_promotion_evidence` counts only sampled decisions. Harmful sends are still counted from every flag.
- **Why the draw is recorded rather than recomputed in SQL:** the sampler is FNV-1a bottom-k over the day's
  candidates in the carrier's zone. A plpgsql copy would be a second source of a shared rule
  (CLAUDE.md "deriving beats restating"). `opsReviewSample` stays the one sampler: the API draws with it and
  the database keeps what was drawn.
- **Part 3 (API, after 0707 is on staging):** `GET /reviews/sample` records the draw through
  `ops_record_review_sample`, and only for a day that is over, so the draw cannot change after it is recorded.

## Defect 5 — pilot/holdout edits above Watch skipped D-ORC34 (LOW)

- **Found:** 0703's `ops_save_settings` checked the lists (both non-empty, no overlap, every truck active) only
  at the moment of leaving Watch. One edit later, in Confirm or Act, the holdout could be emptied or a
  winding-down truck added to the pilot.
- **0707:** the same predicate (not a copy) now runs whenever the playbook ends the change in confirm or act
  AND the change either left Watch or touched a list. Lowering a mode is never refused, so the kill switch
  stays one.
- **Part 3:** `PUT /settings` passes the playbook's `vehicleSubjects` when a list is touched, so the database
  applies the check only to vehicle-subject playbooks, as it does on leaving Watch.

## Deploy window

Old code meeting 0707 never records a sample. Every non-harm review is refused until part 3 ships, and the
evidence reads `reviewed: 0`. That can only refuse a promotion, never allow one, and no review screen is live
yet (lane R). Rollback: restore 0703's three functions and drop `ops_record_review_sample`. The table and its
rows stay, because they are evidence.

## Tests

- New matrix `supabase/tests/ops-engine-review-sample.test.mjs` (24 cases), including "a verdict on a decision
  the sample did NOT draw is refused: the reviewer does not choose", "even a review row written around the
  function is not evidence unless its decision was sampled", "in confirm, emptying the holdout is refused and
  the lists are unchanged" and "lowering to watch while editing the lists is never refused — the kill switch
  stays one".
- `ops-engine-reviews.test.mjs` now records each reviewed decision as drawn first (its 41 cases pass
  unchanged). `rls.test.mjs` probes the new table.
