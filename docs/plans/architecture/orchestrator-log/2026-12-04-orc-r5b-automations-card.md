# ORC-R5b — the Automations card on Settings (2026-12-04, lane GREEN / R)

Step: plan §8 **ORC-R5**, second half: "the Automations card on Settings (Q-ORC36)" — one row per worker with its
switch, its vehicle list and the budget it used today, standard components only. The first half (D-ORC58's numbers in
the email) is ORC-R5a, #3042.

## What changed

- **Settings › Automations** (`/settings/operations`, surface `admin.settings.operations`, renamed from "Automatic
  checks"). Without `?playbook=` the page is now the **Automations card**: `AppCard` + `DataTable`, one row per
  automation the runner loads (`GET /api/ops/playbooks`, ORC-K6). Each row:
  - **Switch** — the worker's own Off · Shadow · On control, extracted from `OpsModeCard` into `OpsSwitchButtons.vue`
    so the row and the worker's page are one component: Off is one click and a confirm, a raise asks for the password
    (D-ORC50), the API audits both. Each row reads its settings under the key its page reads, so a flip on the row is
    the state the page shows.
  - **Trucks** — "Every truck", "N trucks" (the pilot list) or "No trucks yet" (an empty list reaches nobody, D-ORC64).
  - **Last 7 days** — D-ORC58's six figures (closed on its own, needed no action, escalated, reopened, turns by the
    fixed rule, AI cost) for the seven carrier days ending today, so far. Read by `readWorkerWeeks` — the briefing
    email's own reader (ORC-R5a), called by the settings view; the web shows the API's numbers and counts nothing.
  - **AI budget used** — "$0.84 of $25.00 today", plus "($3.10 with the other automations)" when other workers spent
    too, because the ceiling is shared (D-ORC53) and it is the shared total that stops a turn.
  The name links to the worker's page (lists, limits, escalation minutes). The ORC-R2b "this page cannot list the
  automatic checks yet" block is gone: ORC-K6's list removed its cause.
- **API**: the settings view (`GET|PUT /api/ops/playbooks/:key/settings`) gains `week` (above, through
  `readWorkerWeeks`) and `aiToday` — this playbook's turn
  cost, every worker's, and `OPS_AI_DAILY_BUDGET_MICRO_USD` — from the carrier's midnight. `ops/weekReads.ts`
  `readAiSpendSince` reads the same `turn` steps and field `readTurnCostSince` sums for the budget check, so the row
  and a `budget` fallback cannot disagree. The schema field is `nullable().default(null)`.
- Words: the Settings directory card, the route title and the Permissions page's grant now describe the switch, the
  trucks and the budget; the v1 "promotion with the evidence" wording is gone (left for R5/W6 by ORC-W0's log).

## Cross-lane edits (plan §8.2)

`modules/ops/routes.ts` and `packages/shared/src/ops/settingsContract.ts` are lane K's. Both edits are additive (one
view field, read through `weekReads.ts`), and no open PR touched either file when this was opened.

## Proof

`weekReads.fixture.ts` is one week of runs and steps with its hand count; the reader's test and the row's test read
it, so the email and the card are held to the same records:
`routes.test.ts` "each Automations row's last seven days equal the step records, through the briefing email's own
reader (ORC-R5b, D-ORC58)" — the card's figures equal the step records (coordinator's test).

`routes.test.ts` "answers the AI budget used today on the carrier's day: this worker's turns, every worker's, and the
shared ceiling (Q-ORC36, ORC-R5b)"; `OperationsSettingsPage.test.ts` lists, words and the row's Off; e2e-apply
`operations.settings.spec.ts` "the Automations card lists each automation with its switch, its trucks and its AI budget
today, on a phone".
