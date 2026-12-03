# 2026-12-03 — the urgent follow-up alert: what ORC-K6b left, and the reads behind the ladder

- **Step:** audit fix on lane C's ladder and desks, branch `claude/orc-fix-alerts`. Built from `origin/main`
  51ff7bf46. While it was being built, ORC-K6b (c0c139d7e) landed the per-event audience. This branch was then
  rebuilt on K6b's mechanism (`AlertEventAudience`, `followUpAlertAudience`, `followUpEntityType`) rather than
  shipping a second one next to it.
- **PR:** see the PR that carries this file.
- **Migration:** none.

## The audit's six findings, and where each stands

1. **HIGH — the alert's audience was the shop's desk alone.** ORC-K6b fixed this per event. Two gaps were left,
   and this branch closes both:
   - **The on-call door was the whole safety desk.** Any holder of that desk could be told about another desk's
     urgent case: a carrier's role route to an auditor, or to a recruiter given Safety. The drawer opens such a
     case only to Q-ORC12's on-call roles (`canSeeCase`). So the door now names its roles: `AlertDoor.roles`,
     filled from `FOLLOW_UP_ON_CALL_ROLES`.
   - **The alert as a whole was still Maintenance's.** The Settings card's roles and people came from it, and so
     did "My alerts", which checks `alertMemberCanReceive(me, def)`. A safety manager or dispatcher who IS rung
     therefore could not see the alert, or be added to it. `AlertDefinition.doors` (`followUpAlertDoors()`, every
     desk) now makes the whole alert every desk's. `alertMemberCanReceive` and `alertRolesFor` read it, so there
     is still one "who can receive" function.
2. **MED — the reachability test checked OPEN, not RECEIVE.** `escalationReachProblems` now takes `canReceive`.
   The test answers it with the sender's own question, `followUpAlertAudience(...).some(alertMemberCanReceive)`:
   - every declared rung's role must receive a normal case of its category;
   - every on-call role must receive an urgent case of every category;
   - a test shows that the old maintenance-only audience fails the check.
3. **MED — the warning-desk bell rang the shop's desk for every line.** Fixed by ORC-K6b, which rings the line's
   own desk. Nothing more here.
4. **LOW — Confirm and Reject showed on the read-only on-call view.** `FollowUpCase.vue` now also requires
   `detail.canAct`.
   - The API refuses by the capability's `sectionRequired` (K4b's `callerCanManage`). None of today's
     confirmable capabilities is in a section that a non-admin on-call role (the safety manager) manages, so the
     API refuses them.
   - An admin manages every section, so the API does not refuse an admin. The page is the only thing that keeps
     the on-call view read-only for them.
   - Whether the on-call view may act at all is still the unruled follow-on of Q-ORC12 (ORC-C4 log, finding 4).
5. **LOW — the ladder's reads truncated silently.**
   - Cases are now read page by page (`LADDER_PAGE`), ordered by `first_at` then `id`, and every page is read
     before any rung is written.
   - Orgs are read as distinct ids, one indexed probe each (`org_id > last order by org_id limit 1`). This
     replaces the first 5,000 case rows de-duplicated in memory.
6. **Plan deviation, not changed: Q-ORC12 says "phones from the roster".** The text reaches only a number its
   owner confirmed in `notification_contacts`. Recorded as **Q-ORC21** in the plan's §7 with candidates and a
   recommendation. Q-ORC20 was taken by the messaging audit while this was in flight.

**Line budget:** the Settings page and "My alerts" moved from alertRouting.ts to `alertRoutingView.ts`, which
leaves alertRouting.ts at about 400 lines.

## Proved by (real test titles)

- shared `followUpDesks.test.ts`:
  - "every declared rung's role and every on-call role can RECEIVE the urgent alert for the desk that lists the case"
  - "names a rung that opens its desk but would never be told, and an on-call role the alert drops — the defect of the maintenance-only audience"
- shared `followUpEscalation.test.ts`:
  - "the on-call door is the on-call ROLES on the safety desk: a carrier's role route never tells another holder of it about a shop case"
  - "as a whole the alert is every desk's: the Settings card and My alerts include the safety manager and the dispatcher"
- api `messaging/alertRouting.test.ts` (the real sender):
  - "a rung on a safety case rings the safety manager it names — the shop's audience dropped them before 2026-12-03"
  - "a rung nobody can receive falls back to the managers of the case's desk, never of another desk"
- api `followups/escalation.test.ts`:
  - "reads every open case, page by page, oldest problem first — never a silent first 500 (2026-12-03)"
- api `followups/escalationScheduler.test.ts`:
  - "finds a carrier whose cases are past any row limit: the read is by org, not by case (2026-12-03)"
- web `features/followUps/FollowUpCase.test.ts`:
  - "offers no Confirm or Reject on the read-only on-call view, even to someone who manages the capability's section (D-ORC41)"

## Notes

- Two tests in `followUpEscalation.test.ts` were changed because they asserted the defect:
  - One called the resolver with no event audience and expected Maintenance's people alone.
  - One read "…a safety manager without the desk is not reached" and is removed. ORC-K6b's
    "each case's own desk is its audience…" covers the urgent case.
  - The ORC-C3 log still cites the removed title. That file is that chat's, so it is left as written.
- **User-visible, for the release notes:**
  - Settings › Notifications › Urgent follow-ups offers the roles of every desk.
  - A safety manager sees the alert under "My alerts".
  - Confirm and Reject no longer show on another desk's case viewed on call.
