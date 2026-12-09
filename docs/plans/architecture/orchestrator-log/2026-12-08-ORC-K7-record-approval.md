# ORC-K7 — `record_approval`: an action whose person approves the record, not the desk · 2026-12-08

Step: ORC-K7 · Lane: F (Chat 4), with the coordinator's written leave (REPAIR-WORKER-PLAN D-RW41 "Build") to edit only
`packages/shared/src/capabilities/action.ts`, `apps/api/src/modules/ops/runner.ts`, `apps/api/src/modules/ops/routes.ts`
and their tests. Plan: `docs/plans/architecture/REPAIR-WORKER-PLAN.md` §4e D-RW41, §7 row ORC-K7.

## What was built

| File | What |
|---|---|
| `packages/shared/src/capabilities/action.ts` | `record_approval` joins `ACTION_APPROVALS`. New optional contract field `recordApproval: { permission, where }`, where `permission` is an `EditablePermissionKey` (the named-permission catalogue in `rolePermissions.ts`, not a free string). `defineAction` refuses a `record_approval` action without it, with a permission outside the catalogue or with an empty `where`, and refuses the field on any other approval. New predicate `needsDeskConfirm(contract)`, true only for `user_confirm` and `second_approver`. |
| `apps/api/src/modules/ops/runner.ts` | Both `contract.approval !== "none"` tests (the fresh hold in `actOne`, the resume in `resumeAction`) now ask `needsDeskConfirm(contract)`. |
| `apps/api/src/modules/ops/routes.ts` | `POST /api/ops/actions/:id/confirm` and `/reject` answer 409 when `needsDeskConfirm` is false, before any role check, with "This is approved on <where>, not here." A registered action without a `where` (approval `none`) gets "This action asks no one to confirm it on the desk." |

Unchanged on purpose:
- `modeCeilingForRisk`: a `money` / `record_approval` action is still capped at `confirm` (the test's playbook in `act` runs it in `confirm`).
- `watch` still records `would_act` (the watch branch comes before the hold).
- `ops_actions.approved_by` is never written for such an action. The executor's result carries `approvedBy` and `approvedVersion`; that is RW-F1's work (D-RW41 §4).

## Facts verified, with their source

| Fact | Source |
|---|---|
| `ACTION_APPROVALS` was `none \| user_confirm \| second_approver` | `capabilities/action.ts` on origin/main `d5797215d` |
| The runner's two approval tests were the only readers of `.approval` in api/web/shared outside tests, apart from the route's `approvalsNeeded` and EFS's mapping | `git grep -n "\.approval\b"` on the branch |
| `maintenance.approve_work_orders` is a named permission, and `isEditablePermissionKey` validates against the catalogue | `packages/shared/src/rolePermissions.ts` (`APPROVE_WORK_ORDERS_PERMISSION`, `EDITABLE_PERMISSIONS`) |
| `rolePermissions.ts` imports only `auth.js` and `constants.js`, so `action.ts` importing it makes no cycle | Imports of both files |
| The runner looks a capability up in `d.registry` AND the playbook's `actions`, so a test can add an action without touching the shared world fixture | `runner.ts` `actOne` |
| The old route test's "unregistered" capability was `fleetpal.open_work_order`, the very key RW-F1 registers | `routes.test.ts` on origin/main |

## Proofs

- `packages/shared/src/capabilities/action.test.ts`:
  - "defineAction refuses record_approval with no recordApproval", "… with a permission that is not in the named-permission catalogue", "… with an empty page";
  - "defineAction refuses recordApproval declared on a desk-confirmed action, where nothing would read it";
  - "needsDeskConfirm: only user_confirm and second_approver are held for the desk";
  - "accepts a record-approved money action that names its permission and page, and the ceiling stays confirm".
- `apps/api/src/modules/ops/runner.recordApproval.test.ts` (its own file, because `runner.test.ts` is at 420 of 500 lines):
  - "the runner runs a record_approval action in confirm with no hold, and still holds the user_confirm one after it";
  - "a record_approval action never runs above confirm: in act its money ceiling still applies, and it runs as in confirm";
  - "watch still records would_act for a record_approval action and sends nothing";
  - "a record_approval action left pending by a crash is resumed and sent in confirm, not re-held for the desk".
- `apps/api/src/modules/ops/routes.test.ts`:
  - New: "an action whose person approves its record is never decided on the desk: confirm and reject are 409 and name the page it is approved on, for the admin too (D-RW41)". It uses a test-only registry entry, `testshop.open_approved_order`, under a module no code declares, so the test never depends on a real capability's name and cannot collide with RW-F1's registration.
  - Kept: "an action that is not the org's is 404; one already decided is 409; an unknown capability or an unloaded playbook is nobody's to decide". Its "unknown capability" is now `nowhere.never_declared`, which is truly unregistered. It still expects 409 and was never changed to 200 (D-RW41 "why not a test edit").

Mutation runs, each reverted, are listed in the PR body.

## Next

RW-F1 declares `fleetpal.open_work_order` as `money` / `record_approval`
`{ permission: "maintenance.approve_work_orders", where: "Shop › Open work orders" }` and merges after this step.
