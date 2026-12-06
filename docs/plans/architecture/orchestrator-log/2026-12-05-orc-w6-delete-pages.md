# ORC-W6 — the old Operations pages' code goes (2026-12-05, lane RED / K)

Step: OPERATIONS-ORCHESTRATOR-PLAN §8 ORC-W6 (D-ORC57) — "delete the four pages' code and the review/promotion UI once
nothing links to them; a later release drops `ops_reviews`/`ops_promotions` only after their last reader is gone."
ORC-W0 took the four out of the sidebar (released).

## What this PR deletes — two of the four, everything only they used

| Page | Web | API | Shared |
|---|---|---|---|
| `/operations` (Automation) | `OperationsPage`, `OpsCasesTable`, `OpsChecksTable`, `OpsFeedsTable`, `overviewWords`, `useOperationsOverview`, the e2e-apply spec | `/api/operations` (`insights/briefings/overview.ts`), `ops/overviewReads.ts`, `opsRails.ts` `feedConnectors`, the `insights -> ops` boundary edge (no import left) | `operationsOverviewContract.ts`, catalogue `ops.overview` |
| `/operations/review` (Review decisions) | `OperationsReviewPage`, `OpsReviewDrawer`, `useOpsReviews`, the e2e-apply spec | `GET /api/ops/reviews/sample`, `POST /api/ops/reviews` (`reviewRoutes.ts`, `reviewsStore.ts`), their route-ledger rows | catalogue `ops.review` |

An old bookmark to either path now shows Not found. Both pages were admin-only and unlinked since W0.

## The two that stay, and why

- **`/operations/briefings` is linked from outside the app.** Every briefing email links here (`BRIEFINGS_PATH`,
  `insights/briefings/run.ts`), and so does every bell notice for a briefing (`notificationRoute.ts`). D-ORC57 keeps
  the email. Deleting the page would turn each of those links into a Not found, so its parent moves to Settings ›
  Automations. It leaves the product only together with the email's links — a decision for lane R (ORC-R1), not a
  cleanup.
- **`/settings/operations` is the replacement itself, not one of the leftovers.** Lane R's #3051 (ORC-R5b) turns it
  into the "Automations" card page Q-ORC36 named, and it is the only screen where the owner moves a worker between
  Off, Shadow and On — needed for idling's Shadow and its switch-on. Not deleted.

## Taken with #3051

#3051 merged first, as planned. This PR then took main: the stub keeps #3051's `/api/ops/playbooks` answer and loses
the overview and review ones; `ops/routes.ts` keeps `weekReads` and loses `mountReviewRoutes`; the registry keeps
`startOpsBriefings`. The review screen's words left `opsWords.ts` (`OPS_VERDICT_WORDS`, `OPS_HARM_WORDS`,
`OPS_WHY_WORDS`, `decisionWords`, `decisionSent`, `factLines`). The `insights -> ops` boundary edge stays: its first
reader (the Operations page) is gone, but #3051's briefing figures (`insights/briefings/figures.ts`) read ops'
`readWorkerWeeks` through the same door.

## For the later DROP of `ops_reviews` / `ops_promotions` — not a UI cleanup

The readers left after this PR are not all UI:

- **`ops_promotions` is written by the running engine.** 0703 `ops_trip_breaker` records each harm breaker trip as a
  `policy:ops-breaker` row, and the tick reads them back to open the breaker's case (`storeRails.ts`
  `readHarmCasesDue`). The settings writer (0714 `ops_save_settings`) records mode changes there too
  (`settingsStore.ts`). Dropping the table needs those two writers moved first, or the breaker loses its record.
- **Both tables are pinned in `RETENTION_FORBIDDEN`** (`org/dataRetentionForbidden.ts`): the repo's rule for evidence
  tables is append-only, and a deletion is an explicit, audited act. A DROP of a table that holds real review and
  breaker rows from production is that act. It needs the owner's ruling, not a release note.
- `ops_reviews` has no reader left after this PR except the 0703/0707 functions and the retention pin. Its DROP needs
  its functions dropped with it.

The DROP was proposed as Q-ORC52 in the plan's §11 (first numbered Q-ORC49, which lane V already held). Ruled
D-ORC113 → (a): both tables stay; a later release drops only `ops_record_review` and `ops_record_review_sample`.
