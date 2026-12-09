# D-RW55 — `fleetpal.create_issue` written from the breakdown case (lane F, 2026-12-09)

MAIN's ruling (D-RW55): `fleetpal.create_issue` moves off the 360 repair work order onto the breakdown case.
- Input `{ breakdownId, runId, version }`.
- A new `BreakdownIssuePort` in `fleetpal/write/ports.ts`: `read`, `readApproval → recordedByRun`, `record`.
- The approval proof as D-RW41.
- Contract `where` = "Shop › Open work orders".
- Recorder tests only. MAIN adapts the port to lane R's reader after 0753.

Recorder-only: no FleetPal request was sent (RB1 + RB8 open, RW-F0 not run).

## Facts the code depends on, and where each was verified

| Fact | Source |
|---|---|
| `IssueRequest` requires `unit, name, priority, component`; `name` max 150 | `docs/FleetPal/Fleetpal API.json`, `components.schemas.IssueRequest` (unchanged from RW-F1's `fleetpalIssueCreateSchema`) |
| Issue priorities `CRITICAL, HIGH, MEDIUM, LOW` | same file, `IssuePriorityEnum` = `FLEETPAL_ISSUE_PRIORITIES` |
| An issue cannot be deleted: `/v1/issues/{id}` offers get, put, patch; only `POST …/close` | same file, `paths` |
| A `record_approval` action's desk refusal and runner behaviour come from the contract | ORC-K7, `needsDeskConfirm` |
| An `irreversible` action needs an approval and is capped at `confirm` | `capabilities/action.ts` `defineAction`, `modeCeilingForRisk` |
| No caller planned `fleetpal.create_issue` and no issue was ever sent, so the marker can change | `grep` of `apps` and `packages`: only lane F's own files name it; RW-F0 not run |

## What changed

- **Shared (`fleetpalWriteContract.ts`):**
  - `fleetpalIssueRequestSchema`, strict `{ breakdownId, runId, version }`.
  - `FLEETPAL_ORDER_WRITE_ACTIONS`: every action except `create_issue`. The order request no longer parses for it.
  - `fleetpalCreateIssueAction` is declared in the registry:
    - `irreversible`: there is no delete, and an issue carries no amount. D-RW41 §5 said "the same" as `open_work_order`, which is `money`. Both are capped at `confirm` and both need an approval, so nothing changes at run time. Asked MAIN to confirm.
    - `record_approval`, with `{ maintenance.approve_work_orders, "Shop › Open work orders" }`.
    - `timeoutMs` 60 s, `sectionRequired: maintenance`.
  - `fleetpalIssueMarker(breakdownId)` is now `[360 breakdown <id>]`.
- **`write/ports.ts`:**
  - `BreakdownForIssue` holds `{ id, words, componentFleetpalId, unit, priority, approvedBy, version }`.
  - `BreakdownIssuePort` has `read`, `readApproval` and `record`.
  - `UnitRef`: `targets.ts`'s `fleetpalUnitOf` now takes any unit, not only an order's. Its stop is renamed `missing_unit`.
- **`write/approval.ts`:** `proveRecordApproval(admin, orgId, subject, facts, planned)` is the one D-RW41 rule. `proveApproval` (order) calls it, and so does the issue. Refusal reasons name the subject: `order_*` or `case_*`.
- **`write/issue.ts`** (new):
  - `gateFleetpalIssue` parses the request, reads the case and proves the approval. It is read-only, and Shadow uses the same gate.
  - `runFleetpalIssue` then checks the FleetPal connection, looks the issue up on the unit by marker, creates it at most once, and records it on the case.
- **`write/steps.ts`:** `ensureIssue` is removed (it read the order), and `lookup`, `create` and `one` are exported for `issue.ts`.
- **`write/actions.ts`:** it no longer handles `create_issue` and takes `FleetpalOrderWriteAction`.
- **`orchestration/fleetpalWriteExecutor.ts`:** `fleetpalWriteExecutors` covers the order actions. The new `fleetpalIssueExecutor(deps)` handles `create_issue`, and its precheck is `gateFleetpalIssue` plus the connection.

## For MAIN (RW-F1w or later)

- Registry: `fleetpal.create_issue` is in `ACTION_REGISTRY` through `fleetpalWriteActions()`. No new line is needed.
- `opsExecutors` line, after 0753 and lane R's reader:
  `"fleetpal.create_issue": fleetpalIssueExecutor({ admin, breakdowns: <lane R adapter>, writerFor: fleetpalWriterFor(admin, env) })`.
- The adapter must:
  - be org-scoped;
  - return the case's raw approver user id and its version;
  - count only `runId`'s own acts;
  - answer a repeat of the same issue id as a no-op that writes no act;
  - refuse a different issue id with `fleetpal_conflict`.

## Tests

- New `write/issue.test.ts`:
  - It writes the case's words, component, priority and unit, and records the issue id.
  - The name is cut at 150 characters.
  - A resumed run, and a create that timed out after landing, are found again by marker and never written twice.
  - Refusals:
    - no approver;
    - a stale version;
    - the permission switched off;
    - another org's case;
    - an order-shaped request;
    - no FleetPal key;
    - a missing component, priority, words or unit;
    - an ambiguous unit or issue.
  - A different issue already on the case comes back as unconfirmed.
  - Every database read is org-scoped.
- `fleetpalWriteExecutor.test.ts`:
  - The order executors cover exactly `FLEETPAL_ORDER_WRITE_ACTIONS`.
  - The issue executor's precheck asks the write's gate.
  - The registry entry: `irreversible`, `record_approval`, Shop › Open work orders, input `{ breakdownId, runId, version }` only.
- `actions.test.ts`: the order-based `create_issue` test is removed.
