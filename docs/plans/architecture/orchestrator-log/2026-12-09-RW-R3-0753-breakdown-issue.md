# RW-R3 · migration 0753: a breakdown case's "can wait" FleetPal issue (2026-12-09)

Lane R (Chat 5, BLUE). This PR is migration-only, per MAIN's rulings of 2026-12-09:
- D-RW55: `fleetpal.create_issue` stays lane F's capability, but it is about a BREAKDOWN case. Its input is
  `{ breakdownId, runId, version }`, and the approver is read from the case's approval event, never carried.
- 0753 is lane R's number (D-RW58: it was 0750 until broker-mail took 0749–0751, and lane W's PR 3194 takes 0752; MAIN merges 0752 first).
- D-RW56: the approval happens in Shop › Open work orders.

**MAIN merges this PR.** Nothing calls the new doors until "0753 on staging".

## What it adds

| Event | Door | Who | Refuses |
|---|---|---|---|
| `issue_proposed` | `propose_breakdown_issue(org, policy, run, id, version, issue)` | the `repairs` worker, on `can_wait` | a closed case, or one somebody moved on (BD003); a second proposal (BD003); a bad name, priority, component or description (BD004); another org's run (BD001); a stale version (BD002) |
| `issue_approved` | `approve_breakdown_issue(org, actor, id, version)` | a person on Shop › Open work orders | no person (BD004); someone who is not a member of the org (BD001); nothing proposed, or already approved, or the case not open (BD003); a stale version (BD002) |
| `issue_recorded` | `record_breakdown_issue(org, policy, run, id, fleetpal_issue)` | lane F's executor | not approved (BD003); a DIFFERENT FleetPal id already recorded (**BD006, new**). The same id again is a no-op |

How the doors behave:
- Each door raises the case's `version` by one, so lane F proves an approval the way it proves a work order's.
  `fleetpal/write/approval.ts` reads the version now, minus the approved version, as this run's recorded acts.
- A person's act after the proposal makes the approval's version stale.
- A new constraint, `breakdown_events_issue_principal`, means the policy proposes and records, the person approves,
  and no event is written by both or by neither.
- All three doors are service-role only.

## ⚠ Differs from D-RW55's wording: the permission check is the API's, as in 0737

D-RW55 says the door "refuses a person without `maintenance.approve_work_orders`". **The database cannot answer that
by itself:**
- the shipped role defaults live in `packages/shared/src/rolePermissions.ts`;
- the org's switches live in `org_role_permissions` (0564);
- per-person grants arrive with RW-W3.

A SQL copy of the defaults would be a second source of truth, which CLAUDE.md's "no workarounds" rules out. So 0753
splits the work exactly as 0737 does:

| Who | What it checks |
|---|---|
| The API's `requireNamedPermission` | the named permission, before it calls the door |
| The door | a person, a member of THIS org, the version, a proposal not yet approved |
| Lane F's executor | the named permission AGAIN at run time (`effectivePermission` over `loadPermissionGrants`), so an approver who lost it stops the write |

If MAIN wants the database to answer the permission too, that needs the defaults in SQL first, which is a decision
about the permissions system (IDP), not about this migration.

## What 0753 adds beyond D-RW55's list, and why

- **`propose_breakdown_issue`.** An approval needs something to approve. The proposal's words, priority and component
  are stored once, on the event, and never edited. What is approved is what was proposed.
- **`record_breakdown_issue` + `issue_recorded`.** D-RW55's reader for lane F names `recordedByRun`, so FleetPal's id
  is recorded on the case. That is the lookup-first rule of D-RW8: the same id is a no-op, a different id is refused.

## What follows "0753 on staging"

These are separate PRs, per `lint:migration-ordering`:
1. **Lane R:**
   - roadrepair readers, all org-scoped:
     - (a) a list of proposed issues, plus the approve call, for the Shop page;
     - (b) `readBreakdownIssue` for lane F: `{ words, componentFleetpalId, unit, priority, approvedBy, version, recordedByRun }`;
   - `BREAKDOWN_ERRORS` gains BD006;
   - `BreakdownEvent.kind` gains the three kinds.
2. **RW-R3b:**
   - the worker's `can_wait` proposes through the door;
   - the gate holds `issue_waiting` while a proposal waits. Without that hold, the proposal's own `updated_at` would
     start a new run that decides the same case again.
3. **Lane W:** the "Can wait — FleetPal issue" section on Shop › Open work orders.
4. **Lane F:** reworks its executor onto `BreakdownIssuePort`.
5. **MAIN:** writes the adapter.

## Tests

- `supabase/tests/breakdown-issue-approval.test.mjs`: 44/44 checks pass. They cover:
  - the happy path: propose, approve, record, each at its version;
  - the principal per event;
  - a stale version, no person, a non-member, and another org;
  - one proposal and one approval per case;
  - every bad value, each refused;
  - a person's act making the approval stale;
  - a closed case, which cannot be proposed on or approved, but still takes a record;
  - BD006;
  - the grants for anon and authenticated.
- **Mutation:** with the membership check and the one-approval rule removed from `approve_breakdown_issue`, the
  matrix goes red.
- **`breakdowns.test.mjs`:** its drift check (`BREAKDOWN_ACTIONS` = the kinds less `opened`/`signal`) now also excludes
  the `issue_*` kinds. They have their own doors and are not `act_on_breakdown` actions. 41/41.
- `breakdown-signal-sources` 40/40 and `breakdown-policy-door-v2` 23/23 are unchanged.
- **Gates:** `lint:migrations`, `lint:migration-ordering`, `lint:comment-claims` and `check-rls` pass.
  `schema.generated.sql` is regenerated.
