# 2026-12-03 — engine audit fixes, part 3: the API reads 0707 (defects 2 and 5)

Part 2 (`2026-12-03-engine-audit-fixes-2-5.md`) shipped migration 0707. This is the API half, merged after
migrate-staging applied 0707 (process v2: a new RPC called by an existing route ships after its migration).

- **Defect 2:** `GET /api/ops/reviews/sample` now records the day's draw through `ops_record_review_sample`
  (`reviewsStore.ts` `recordReviewSample`) — exactly what `opsReviewSample` chose, nothing more. It answers only
  for a day that is OVER (today is refused, 400): today's decisions are still arriving, so its draw would move
  after it was recorded. The review page asks for yesterday by default, so nothing changes for it.
- **Defect 5:** `PUT /api/ops/playbooks/:key/settings` passes `{ vehicleSubjects }` (derived from the playbook's
  declaration, as the promotion does) whenever the change touches a list (`routes.ts` `settingsEvidence`), so 0707
  applies D-ORC34's list rule above Watch to vehicle playbooks only. The database stays the one guard; the route
  restates no rule.
- **Tests:** reviewRoutes.test.ts "records the day's draw, exactly what the shared sampler chose, so only those
  decisions can be graded (0707, audit 2026-12-03 defect 2)" and the today refusal; routes.test.ts "a list edit
  tells 0707 whether the check is about vehicles, so its lists keep D-ORC34's rule above Watch (audit 2026-12-03,
  defect 5)". Each goes red with its fix reverted (checked by mutation).
