# 2026-12-02 — ORC-C2b: the API reads the case (lane C, Black)

- **Step:** ORC-C2b, branch `claude/orc-c2b-case-api`, stacked on ORC-C1 (`claude/orc-c1-case-columns`, #2900).
  **It merges only after C1's migration is applied on staging.** It reads C1's columns, so
  `lint:migration-ordering` stays red on this branch until C1 is on main and the branch is rebased onto it.
- **What it does:**
  1. Every line from `/api/follow-ups` carries `colour` + `colourReason` (`caseColour`, #2895), `source`,
     `runId`, `escalationLevel`, `escalatedAt` and `closedByPolicy`. The contract widens `subjectKind` to
     `FOLLOW_UP_SUBJECTS`. A card or connector case names nobody to call and is not "not in roster". Its
     drawer reads no Samsara warnings.
  2. An action row whose actor is a playbook reads "Automatic check · low fuel", with `policy` set
     (`policyActorName`). It is never shown as a person, and never as "A former member".
     `FOLLOW_UP_ACTION_LABELS` now covers `escalated` and `reopened`, so C1's separate policy labels map is gone.
  3. `openOrAttachCase()` (`modules/followups/cases.ts`, exported for lane P) is D-ORC8 in one place:
     - an open case is attached to (count up, last time moves, severity only rises);
     - the playbook's own close inside the rule's window is re-opened through `act_on_follow_up_as_policy`, then attached;
     - otherwise a new case opens;
     - a race on the unique index re-reads and attaches, and WD013 or WD018 on the re-open re-reads instead of throwing.

     Registered in `scripts/table-writers.json`.
- **Not done here, and why:** the case's **run** is not joined yet. `LineContext.runs` is the seam, and it is
  empty until lane K exports a run reader from `modules/ops` (ORC-K3). Reading `ops_playbook_runs` from
  `followups` would break D-ARC3. Until then a playbook case's colour comes from the case alone. That is
  exact for rule lines, which have no run. For a playbook case it reads "waiting" where the run might already
  say "held" or "fixed". **Ask for lane K:** export `readRunsForCases(admin, orgId, runIds) → Map<id,
  CaseColourRun>` from `modules/ops/index.ts` in K3.
- **Measured:** `cases.test.ts` 9/9 (D-ORC8 table: attach, severity never lowers, open, person's close → new,
  own close in window → re-open via the door, out of window → new, 23505 race, WD018 retry, other errors
  throw). `routes.test.ts` adds two list tests (colour, reason, source, ladder, policy close) and one detail
  test (policy row named by its playbook). api follow-ups + bell suites 73/73, web follow-ups suites 57/57 + page 14/14. api and web typecheck clean.
- **Outside lane C, touched only to keep fixtures typed:** `apps/api/src/orchestration/warningDeskBell.test.ts`
  (the bell's `FollowUpRow` fixture gains the six new fields). No behaviour change.
- **Rebased 2026-12-02** onto main after C1 merged as `0695_follow_up_cases.sql` (#2900). The branch now carries only this step's commit, and its 0691 mentions read 0695. A conflict in `modules/followups/index.ts` kept both exports: lane R's `countOpenByCategory` (ORC-R1) and this step's `openOrAttachCase`.
