# 2026-12-02 — ORC-C1: the case columns and the playbook's door (lane C, Black)

- **Step:** ORC-C1. Branch `claude/orc-c1-case-columns`. Migration `0695_follow_up_cases.sql` (renumbered from 0691: K2 took 0691, another chat 0693, M1 0694). **That number was
  provisional.** The order is K2 → M1 → C1 (§8.3), and C1 merges only once ORC-M1's migration is on main. It
  is then renumbered to the next free number immediately before the merge.
- **Scope, per the amended C1 row (`2026-12-02-c1-amended.md`):** `source_kind/source_id/run_id/escalation_level/
  escalated_at` on `follow_ups`, `subject_kind` + `card`, `connector`. No severity column. `FOLLOW_UP_CATEGORIES`
  is untouched: `idling` is IDLE-TEXTS D-IT12's merge. The kick-off prompt still listed both. The plan's
  amendment wins, and the matrix pins the category CHECK unchanged.
- **Added beyond the row, so C2 and C3 need no second migration:**
  1. `follow_ups.closed_by_policy`. D-ORC8 turns on "closed by a person vs by a playbook", and `closed_by`
     cannot say which: it is nulled when a user is deleted.
  2. `follow_up_actions.actor_id` may be null, the new `policy` column names the playbook, and exactly one of
     the two is set. Without this, D-ORC22's "each rung writes a `follow_up_actions` row" has no way to record
     who acted, because a policy principal is not a login.
  3. `escalated` and `reopened` join the action CHECK. The shared contract carries them as
     `FOLLOW_UP_POLICY_ACTIONS`, kept apart from `FOLLOW_UP_ACTIONS` so a person's act request can never ask for one.
  4. `act_on_follow_up_as_policy`: escalate one rung (a replayed rung is a no-op, so the ladder never rings
     twice), close as fixed only a case no person touched, re-open only the playbook's own close within the
     rule's window. Each refusal is WD018.
- **Measured:** new matrix `supabase/tests/follow-up-cases.test.mjs` 44/44. A mutation that disables the two
  person guards turns 3 rows red. `rls` 986/986: its seeder now fills `follow_up_actions.actor_id` (the new one-actor
  CHECK), `supabase/tests/lib/tenantIsolation.mjs`. `warning-desk-workflow` 34/34 (its action-CHECK pin now compares against
  person + policy actions). `warning-desk` 24/24. `lint:migrations`, `lint:migration-ordering`, table
  writers/modules, RLS: green.
- **Next (C2b, after C1 is applied on staging):** the API returns `colour` (`caseColour`, #2895), `source` and `run`.
  The action-row reader accepts null `actor_id` and shows the policy. The D-ORC8 attach goes through
  `idx_follow_ups_source`.
