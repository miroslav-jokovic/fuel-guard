# 2026-12-03 — the urgent follow-up alert reaches the desk that lists the case

- **Step:** audit fix on lane C's ladder and desks (after ORC-C3 #2928-era and ORC-C4 #2936), branch
  `claude/orc-fix-alerts`, from `origin/main` 51ff7bf46.
- **PR:** see the PR that carries this file.
- **Migration:** none. The alert keeps its one key and bell category (`follow_up_urgent`, 0654), so a carrier's
  saved routes (0598) are untouched.

## The defects, as found on origin/main

1. **HIGH — the alert's audience was the shop's desk alone.** `followUpAlerts.ts` declared section
   `maintenance` and screen `maintenance.follow-ups`; `alertMemberCanReceive` drops anyone who cannot view
   them, and `safety_manager` holds `maintenance: none`. Q-ORC12's on-call list reached only its admins, and a
   rung naming a safety manager or a dispatcher reached nobody. This was the ORC-C4 log's finding 1.
2. **MED — the reachability test asked only "can the role OPEN the desk"**, never "can it RECEIVE the alert",
   so it passed over defect 1.
3. **MED (regression from C4) — `warningDeskBell` rang every holder of the shop's desk for every urgent line**,
   safety and compliance included (the drawer then refused them), and never the safety desk's own people.
   The ORC-C4 log's finding 2.
4. **LOW — Confirm/Reject on the read-only on-call view.** `FollowUpCase.vue` asked only the capability's
   section, not the detail's `canAct`.
5. **LOW — the ladder's reads truncated silently.** `limit(500)` with no order for the cases;
   `limit(5000)` raw case rows to find the orgs.
6. **Plan deviation — Q-ORC12 says "phones from the roster"; the text reaches only confirmed numbers.** Not
   changed. Recorded as **Q-ORC20** in the plan's §7 with candidates and a recommendation.

## What changed

- **A per-event audience on the alert catalogue** (`AlertScope`, `AlertDefinition.scopes`,
  packages/shared/src/alertRouting.ts). A scope is a section, a screen and optionally roles. An event names
  its scopes. The ONE "who can receive" function (`alertMemberCanReceive`) asks the event's scopes, or, with
  none, any of the alert's (the Settings page's roles and people, "My alerts"). `resolveAlertRecipients`,
  `alertMemberIsFallback` and `alertRolesFor` all go through it. Alerts without `scopes` behave as before.
- **`followUpCaseScopes(case)`** (followUpAlerts.ts): the desk of the section that owns the category, and for
  an urgent case also the on-call desk restricted to `FOLLOW_UP_ON_CALL_ROLES`. That is exactly `canSeeCase`'s
  answer, read from the desk map. The alert's static scopes are every desk.
- **The ladder passes the case's category** (`RungAlert.category`) and the sender takes `AlertEvent.scopes`;
  a rung nobody can receive falls back to the managers of the case's own desk.
- **The bell** rings the holders of `FOLLOW_UP_DESK_SURFACES[categorySection(category)]`, reading each desk's
  holders once a pass, and says which desk ("Call the driver from Safety › Safety follow-ups.") through
  `followUpDeskWords`, which reads the screen catalogue and its sidebar group.
- **The link** (`notificationRoute.ts`) offers every desk with `?open=`, and the reader takes the first one they
  hold. A safety manager's bell no longer leads to a page they cannot open.
- **`escalationReachProblems` takes `canReceive`.** Each rung's role must receive the alert on a normal case of
  its category, and each on-call role must receive it on an urgent case of every category.
- **Confirm/Reject** need `detail.canAct` as well. The API: K4b's route gates on the capability's
  `sectionRequired` (`callerCanManage`). None of today's confirmable capabilities is in a section that a
  non-admin on-call role manages, so the safety manager is refused there too. An admin on call is not refused
  by the API, because an admin manages every section. Whether the on-call view may act stays the unruled
  follow-on of Q-ORC12 (ORC-C4 finding 4).
- **The ladder's reads:**
  - Cases are read page by page, ordered by `first_at` then `id`, and every page is read before any write.
  - Orgs are read as distinct ids, one indexed probe each (`org_id > last order by org_id limit 1`), so there
    is no row cap.
- **The line budget:** the Settings page and "My alerts" moved from alertRouting.ts to
  `alertRoutingView.ts`, which leaves alertRouting.ts at 407 lines.

## Proved by (real test titles)

- shared `followUpDesks.test.ts`:
  - "every declared rung's role and every on-call role can RECEIVE the urgent alert for the desk that lists the case"
  - "names a rung that opens its desk but would never be told, and an on-call role the alert drops — the defect of the maintenance-only audience"
- shared `followUpEscalation.test.ts`:
  - "a critical case also reaches the on-call admins and safety managers by bell and text, whichever desk lists it (Q-ORC12, D-ORC41)"
  - "a rung on the safety desk reaches the safety manager it names; on the dispatch desk, the dispatcher (D-ORC41)"
  - "a carrier's role route reaches only the people who may see the case: a technician is told of a shop case, never of a safety one"
- api `messaging/alertRouting.test.ts`:
  - "a rung on a safety case rings the safety manager it names — the shop's audience dropped them before 2026-12-03"
  - "a rung nobody can receive falls back to the managers of the case's desk, never of another desk"
- api `followups/escalationScheduler.test.ts`:
  - "a safety case's rung is addressed to the safety desk, and an urgent one to the on-call roles on it too (D-ORC41)"
  - "finds a carrier whose cases are past any row limit: the read is by org, not by case (2026-12-03)"
- api `followups/escalation.test.ts`:
  - "reads every open case, page by page, oldest problem first — never a silent first 500 (2026-12-03)"
- api `orchestration/warningDeskBell.test.ts`:
  - "rings the holders of the desk that lists each line: a safety line the safety desk, a route line dispatch's — never the shop's (D-ORC41)"
- web `features/followUps/FollowUpCase.test.ts`:
  - "offers no Confirm or Reject on the read-only on-call view, even to someone who manages the capability's section (D-ORC41)"

## Notes for other lanes

- The ORC-C3 log cites the test title "a critical case also reaches the on-call admins by bell and text; a
  safety manager without the desk is not reached". That title described the defect, and the test is renamed
  above. The C3 file is that chat's, so it is left as written.
- **User-visible change for the release notes:**
  - Safety managers on call now get the urgent follow-up's bell and text. A text needs a mobile number they
    confirmed: see Q-ORC20.
  - The Samsara warning bell for a safety or compliance line goes to the Safety desk's people, not the shop's.
