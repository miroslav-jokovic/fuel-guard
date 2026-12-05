# ORC-R5a — D-ORC58's numbers in the briefing email (2026-12-04, lane GREEN / R)

Step: plan §8 **ORC-R5**, first half (the email). The second half, the Automations rows on Settings (Q-ORC36), is
ORC-R5b. Waited on W1 (merged).

## What changed

- **`ops/weekReads.ts`** (lane K's module, exported from its index; the ORC-R2 precedent of `overviewReads.ts`, since
  only `ops` names an `ops_*` table): `readWorkerWeeks(admin, org, keys, from, to)` — per playbook, the six figures of
  D-ORC58, from `ops_playbook_runs` and `ops_playbook_steps` alone:
  - **closed by the system alone**: runs ended `resolved`/`fixed` in the window with no `escalate` step and no
    `awaiting_confirm` act anywhere on them (a person asked is not "alone", even if it later resolved);
  - **closed legit**: the same, `not_a_problem`;
  - **escalated to a person**: distinct runs with an `escalate` step written in the window;
  - **reopened within 24 h**: of those closes, the ones whose subject started a new run of the same playbook within
    24 h. The daily email reads at 07:00, so the last day's closes are "so far";
  - **fallback turns**: `fallback` steps (the code rule decided, D-ORC54; turns the model never saw included);
  - **AI cost**: the `turn` steps' `ai.costMicroUsd`, as the daily budget sums them.
  Steps are matched to the playbook by `detail->>playbook` (runner.ts and runTurn.ts both write it), so no run-id list
  goes in a URL; every read is paged to the end and org-scoped.
- **The email** (`briefings.ts`, `briefingsContract.ts`, `briefingEmail.ts`, `figures.ts`): an `automations` block,
  one sentence per worker, with the switch position in it ("in Shadow, sending nothing") so a Shadow week never reads
  as sends. Window: the **seven carrier days ending on the period's last day** — D-ORC58 is weekly, carried in the
  daily; for the Monday weekly that is its own week. Shown only to a reader who can open `admin.settings.operations`
  (where the worker is switched, i.e. the admin), with a link to it; a stored briefing without the block reads `null`.
  A failed read stops the briefing and names "automations" (D-ORC25).
- **Which workers**: the runner's own list — `orchestration/opsRegistry.ts` `startOpsBriefings` hands the briefing
  scheduler the playbooks that have a worker card; the scheduler entry in `schedulers.ts` now starts that. A code-rule
  playbook without a worker is not listed (D-ORC58 measures workers).

## Not done here, on purpose

- The **owner's weekly figure** is the Monday weekly briefing, already routed to admins by default (Q-ORC11); naming
  the owner on that route is a Settings › Notifications choice, not code.
- ORC-I2's **Shadow comparison** ("would it have gone off on its own within 15 minutes") is lane P's step, not this.

## Proof

`weekReads.test.ts` "counts each figure from the runs and steps, and nothing else" (a week laid out so every rule has a
row that passes and one that fails), plus org scoping, the look-back bounds, and a failed read. `figures.test.ts`
reads the window in the carrier's zone and stops the briefing on a failed read; `briefings.test.ts` holds the
sentence, the admin-only view and the link.
