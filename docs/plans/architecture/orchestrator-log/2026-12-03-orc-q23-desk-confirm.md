# 2026-12-03 — Q-ORC23 built: the desk's managers confirm a held action

- **Ruling:** Q-ORC23 (orchestrator-log `2026-12-03-rulings-q16-q23.md`). Branch `claude/orc-q23-desk-confirm`.
- **No migration.** 0701 `ops_confirm_action` does not authorise by role: it is service-role only and records
  the decider the route passes. The rule lives where it was, in the route, and the desk asks the same function.

## What changed

- **One shared rule, `canDecideHeldAction`** (`packages/shared/src/ops/deciders.ts`). It answers `manage` on
  the section of the desk that lists the case (`FOLLOW_UP_CATEGORY_SECTION`, through `opsReviewSection`, the
  same function Q-ORC13's reviewers use), with the member's own section claim (`callerCanManage`). It also
  refuses the action's preparer (`principal = user:<caller>`).
  - Admins are included by the matrix itself: `admin` is uneditable and holds `manage` everywhere. Nothing
    short-circuits on the role, so an admin's narrowed API token stays capped.
- **API** (`modules/ops/routes.ts`). `POST /api/ops/actions/:id/confirm|reject` now reads the action's run
  (org-scoped, by id and month) to learn its playbook. The playbook's declared `caseCategory` gives the desk.
  - The audit row names the playbook and the section.
  - A playbook that is not loaded is refused for everyone (409), as an unknown capability already was.
- **Web** (`FollowUpCase.vue`). The buttons ask `canDecideHeldAction` with the session's role, claim and user
  id, the case's category and the held step's principal. It still also requires `detail.canAct`, so the
  on-call view stays read-only.
- **Unchanged:** promotion, the pilot and holdout lists, limits, the cap and lowering a mode (the kill switch)
  stay `requireAdminOnly("ops.playbooks")`. A test now asserts that a safety manager who may confirm cannot
  do any of them.

## Tests

- `modules/ops/routes.test.ts`:
  - "a safety manager confirms a held action on the safety desk"
  - "a safety manager is refused a held action on the maintenance desk"
  - "a technician without manage on the safety section is refused a safety-desk action"
  - "the member's own section claim decides, as everywhere else: granted manage they confirm, lowered to view they cannot"
  - "nobody decides an action prepared in their own name, not even an admin"
  - "a safety manager who may confirm cannot promote, change the pilot or holdout lists or limits, or move the kill switch (Q-ORC23)"
- `packages/shared/src/ops/deciders.test.ts`: every role × category against the matrix, the claim, and the
  preparer.
- `FollowUpCase.test.ts`: the desk's buttons follow the same rule.
- e2e-apply `followUps.confirm.spec.ts`: "a safety manager confirms the text a safety case's automatic check
  is holding".

## For the coordinator

- **`ActionContract.sectionRequired` now gates nothing.** D-ORC13 declares the field, and every action
  carries it, but since Q-ORC23 nobody reads it to decide who confirms.
  - Candidates:
    - (a) drop it in one PR, once no lane has an action declaration in flight;
    - (b) give it a new meaning.
  - **Recommendation: (a).** A declared field that decides nothing is a second answer waiting to be read by
    mistake.
  - It is kept and re-documented here (`capabilities/action.ts`) only because dropping it would break other
    lanes' in-flight declarations at typecheck.
