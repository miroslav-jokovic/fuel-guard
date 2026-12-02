# Q-ORC1 + Q-ORC9 — one exception to Q-PH8 for the `ops` module; PH-62's outbox is built there (2026-12-02)

Entry for `PLATFORM-HARDENING-PROGRAM-PLAN.md` (D-PH11, Q-PH8, PH-28, PH-62), from
`OPERATIONS-ORCHESTRATOR-PLAN.md` §7, ruled by Miki 2026-12-02 ("as recommended").

## Ruling

- **Q-PH8 stands for every other module.** `apps/api/src/modules/ops/` (the orchestrator engine) may start
  before Phase 2 is done, because the company owner's 2026-12-02 direction moved its priority.
- Condition, so Phase 2 never has to migrate it: every `ops_*` table declares its lifecycle in
  `scripts/table-modules.json` (PH-28) and the high-growth ones (`ops_playbook_runs`, `ops_playbook_steps`,
  `ops_action_events`) are partitioned by month from their first migration (D-PH8).
- **PH-62 is built by the orchestrator (Q-ORC9 (a)):** the generic outbox is `ops_actions` +
  `ops_action_events` (D-ORC14). EFS (`efs_card_mutations`) and McLeod (D-MK6 tables) keep their own ledgers
  behind the same `LedgerAdapter` interface. PH-62's "done when" (outbox used by ≥ 2 targets; a killed worker
  replays without duplicates) is proven by ORC-K2's matrix and ORC-M2 + ORC-P6.
