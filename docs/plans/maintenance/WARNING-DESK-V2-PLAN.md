# Warning desk v2 — a desk one person can work, on every screen · 2026-11-28

**Status:** plan; **owner ruling 2026-11-28: "proceed as recommended and solve open questions as recommended"** — every §6 question is ruled as its recommendation (§6 says how each lands). It builds on `WARNING-DESK-PLAN.md` (D-WD1–D-WD18,
shipped) and the audit `WARNING-DESK-AUDIT-2026-11-28.md` (findings A–D, proposals P-WDA1–17).
Decision IDs continue the series: **D-WD19–D-WD38**; questions **Q-WD13–Q-WD17**. Every decision cites
the measurement or the published research behind it (§2). A choice that is a matter of policy, not
evidence, is a question in §6 with a recommendation; it is not decided here.

**The ask (owner, 2026-11-28):** plan the audit's proposals precisely; split them across parallel chats
with no overlapping PRs; make the installed app work at every screen size on phones, PCs and Macs; use
modern, enterprise-grade mobile patterns; decide from real research, not opinion or assumption.

## 1. Measured baseline (production, read-only, 2026-11-28 ~12:00 CT)

| # | Fact | Number | How measured |
|---|---|---|---|
| M1 | Open follow-ups | 227 | `follow_ups where status <> 'closed'` |
| M2 | Actions anyone has taken | **0** | `follow_up_actions` |
| M3 | Rule overrides | 0 | `follow_up_rules` |
| M4 | `hos_unsubmitted` warnings / distinct driver-days | **2,393 / 493** | `samsara_warnings` |
| M5 | Where the duplicates come from | today's day only: keys `66189:unsubmittedLogs:2026-11-26T13:43…`, `…14:47…`, `…15:47…`. A finished day has one key at `T06:00:00.000Z` | sample of one driver |
| M6 | Drivers with ≥ N uncertified days in the last 7, after duplicates are removed | ≥3: **83** · ≥5: **33** · ≥6: 19 | distinct (type, UTC day) per driver |
| M7 | Open lines on `hos_unsubmitted` | 102 (45% of M1) | |
| M8 | Drivers with open lines under ≥ 2 rules | 32 | |
| M9 | Active drivers with a phone on file | 192 / 195 | `drivers` |
| M10 | Users of the shared drawer / table primitives | `SlideOver` 87 files · `DataTable` 142 files | `grep -l` in `apps/web/src` |
| M11 | Drawer width at 390 px | panel `w-screen max-w-lg` inside `pl-10` ⇒ **350 px panel, 40 px of scrim strip** | `apps/web/src/components/SlideOver.vue:71,81` |
| M12 | Follow-up drawer's actions | five equal buttons **in the body**, above the warnings (contract §6.2 puts actions in `#footer`) | `FollowUpDrawer.vue` |
| M13 | Phone rules already in force | contract §9: 48 px touch floor (`usePhoneFirst`), bottom verb bar (`WalkActions`), bottom tab row for Maintenance (Follow-ups is one of its doors), three-fact cards, one way back; `viewport-fit=cover` + safe-area insets since 2026-11-27 | `DESIGN-SYSTEM-CONTRACT.md` §9, `index.html` |
| M14 | Installed-app manifest | `display: standalone`, `launch_handler`, one shortcut (Chat); **no `display_override`** | `public/manifest.webmanifest` |
| M15 | Phones in a standalone window | since iOS 26 every Home Screen site opens as a web app by default (R9). An installed window has **no browser Back button**, so in-app Back is the only way back | WebKit |

`hos_unsubmitted` is counted about five times over (M4). Samsara restamps the current day's violation
on every hourly read (M5). Even with the duplicates removed, M6 shows that not certifying logs is a
real, fleet-wide habit: 83 drivers fail "3 days in 7". Certifying each 24-hour record is a driver
duty (49 CFR 395.30). So M6 is a rule-size question, not a bug (Q-WD13).

## 2. Research the decisions rest on

| # | Source | Finding used |
|---|---|---|
| R1 | Material 3, *List-detail* canonical layout and breakpoints (m3.material.io) | Compact < 600 dp: one pane, list **or** detail. Medium 600–839: one pane recommended. Expanded ≥ 840: two panes. Back appears only in single-pane layouts; the selected state only in two-pane layouts |
| R2 | NN/g, *Bottom Sheets: Definition and UX Guidelines* | For short, contextual tasks only. Never stack sheets. "Reachability" is **not** a valid reason to use one. A full-page takeover in a sheet is an anti-pattern |
| R3 | NN/g, *Accidental Dismissal of Overlays* | Every overlay closes two ways: a visible Close button **and** the system Back gesture. Don't assume people know to swipe down |
| R4 | NN/g, *Using Swipe to Trigger Contextual Actions*; *Mobile Usability 2nd study* | Swipe actions are rarely discovered. Limit them to destructive actions, and give anything a swipe does a visible control too |
| R5 | Hoober, UXmatters 2013–2017 (1,333 field observations; studies of 120 M+ touches) | 75% touch with one thumb; grips change every few seconds. Accuracy is best in the centre of the screen and worst in the corners (≈ 7 mm vs ≈ 12 mm targets). Put key actions in the middle half to two-thirds |
| R6 | WCAG 2.2 SC 2.5.8 (AA 24 px) / 2.5.5 (AAA 44 px); Apple HIG 44 pt; Material 48 dp | Already satisfied by contract §9's 48 px floor. 24 px is a legal floor, not a target |
| R7 | Google, Material 3 Expressive research (46 studies, 18,000+ participants; eye tracking) and an independent ACM paper, doi:10.1145/3772318.3790373 | The key action found **up to 4× faster** when it is set apart by size, colour and containment. The age gap (45+) closed. Free-form layouts hurt clarity |
| R8 | Apple HIG / WWDC25 *Liquid Glass* | Glass belongs only on the navigation/control layer, never on content. Never glass on glass. Reduce Transparency must be respected. Custom-drawn bars don't get it; a web app's bars are all custom-drawn |
| R9 | WebKit, *Safari 26.0* | Every site added to the Home Screen opens as a web app by default. No installability requirements; the manifest controls how it looks |
| R10 | web.dev / MDN / Microsoft Edge blog, *Window Controls Overlay* | `display_override: ["window-controls-overlay"]` with `display: standalone` as fallback. Lay out with `env(titlebar-area-*)`. Desktop Chromium only, ignored elsewhere. The user can switch it back to a classic title bar. Listen for `geometrychange` |
| R11 | CVSA 2025 Roadcheck; FMCSA SMS methodology; FMCSA BASIC–crash study (CCJ) | Brakes 41% and tires 21% of vehicle out-of-service orders; HOS 32% of driver ones. Unsafe Driving and HOS BASICs intervene at 65%, Vehicle Maintenance at 80%. Carriers above a threshold crash 83–93% more (Unsafe/HOS/Crash) |
| R12 | Samsara API: `/coaching/sessions/stream` (scope *Read Coaching*), Readings `tireCondition`, stats feed `defLevelMilliPercent`, `engineCoolantTemperatureMilliC` | Signals the desk does not read yet |

What the research does **not** support, so this plan does not do it: imitating Liquid Glass on the web
(R8: content layer, custom bars, GPU cost). Swipe as the way to act (R4). A bottom sheet for the
follow-up's detail just because it is "easier to reach" (R2). Each detail is a full page of facts, so
on a phone it is a full-screen pane (R1 compact).

## 3. Decisions

### Data correctness (lane A)
- **D-WD19. An unsubmitted-logs warning is keyed by its day.** `hosViolationRow` keys `unsubmittedLogs`
  as `<driver>:unsubmittedLogs:<day.startTime>` (Samsara's driver-day start). For it, `happened_at` =
  the day's start, never the moving `violationStartTime` (M5). Other HOS types keep their own start.
- **D-WD20. Remove the duplicates, then rebuild the HOS lines from clean warnings.** In one migration:
  (1) delete `hos_unsubmitted` warnings that are not the newest row of their (org, driver, type, day);
  (2) delete open `hos_unsubmitted` follow-ups **with no `follow_up_actions` row** (M2: all of them
  today). Then the next tick reopens the right lines from the clean warnings.
  - Why not recount in place: `refresh()` keeps `Math.max(warning_count, …)`, so a count can never go
    down. A line opened on duplicates would stay wrong.
  - Neither table is evidence: `samsara_warnings` is 90-day staging; `follow_ups` is not in
    `RETENTION_FORBIDDEN`. The no-action filter guarantees no record of a call is touched; the FK
    would cascade otherwise.
  - Fallback if a migration gate refuses a data DELETE: the same two statements as a one-shot, org-scoped
    service function behind an admin route, run once on staging then production.
- **D-WD21. The "after a close, count again" rule stays as it is.** Measured nothing against it. No change.

### Working the desk (lanes B + C)
- **D-WD22. A line has an owner from the start.** A "Take it" control on the row and in the drawer
  writes `assigned` with the **chosen** user. The assignee picker lists holders of the line's screen
  (`surfaceHolders`, the bell's own resolver; no role list). Today the function (RPC) only ever assigns
  the actor, and "Mine" is empty until you act (audit D).
- **D-WD23. "No answer" sets when to call back.** It offers *In 1 hour · In 3 hours · Tomorrow 8:00
  (the reader's day, `displayDayOf`) · Pick a time*, stored as `due_at`.
  - The line shows *Call back 2:30 PM* and moves into Today's *Call back* group when due.
  - The second "no answer" inside 24 h adds the derived state *Can't reach the driver* (counted from
    the actions, never stored, like D-WD6's states).
  - The bell stays urgent-only (D-WD14).
- **D-WD24. Closing records what was done.** One `outcome_code` per close, from a catalogue in
  `followUpContract.ts`:
  - **Fixed** family: `coached`, `verbal_warning`, `training_assigned`, `repaired_on_road`,
    `repaired_in_shop`, `part_replaced`.
  - **Not a problem** family: `false_alert`, `data_error`, `driver_disputes`, `already_handled`.
  - The existing `outcome` (fixed / not_a_problem) is **derived** from the family inside the RPC, so
    its CHECK and every reader stay true. A note is still required for the not-a-problem family.
  - Why: WD7's measurement ("which rule is mostly not a problem") and P-WDA10's escalation both need
    to know what was done, not only that the line closed.
- **D-WD25. Snooze is a stated reason with an end.** *Unit in the shop · Driver on home time · Waiting
  on parts · Other (note)*, until a date (max 30 days). It writes `snoozed_until` + a `snoozed` action.
  - The line leaves Today and the open list's default view; the *Snoozed* view shows it.
  - Warnings keep counting. An **urgent** warning after the snooze began ends it (derived when the line
    is drawn, `last_at > snoozed_at` on an urgent line, so the collector never writes a person's columns).
    When the date passes, the line comes back.
- **D-WD26. One call covers every problem of one driver.** The **By driver** view groups open lines by
  the person `whoToCall` resolves (driver id, else Samsara id), with the count of lines.
  - The group's drawer lists every line. "Called driver" / "No answer" on the group writes one action
    per line in **one transaction**: the one door `act_on_follow_ups(p_org_id, p_actor_id, p_items jsonb)` (0665), all
    or nothing, each item version-checked, 0653's SQLSTATEs plus WD016/WD017.
  - Why: M8. 32 drivers would otherwise be called up to three times, or have lines closed blind.
- **D-WD27. Today is the default view.** Three groups, in this order, each with its count and the
  age of its oldest untouched line:
  1. **Needs a call**: urgent or high and not yet called, or *Warned again after the call*.
  2. **Call back**: `due_at <= now`.
  3. **Confirm & close**: *Looks fixed*.
  - Other open lines live under **All open**. Views are one `?view=` param (`today` default · `all` ·
    `driver` · `snoozed` · `closed`), so contract §9 rule 9 ("one table per tab") holds. Groups are
    section rows inside the one table, ordered by group, then D-WD18's newest-first.
  - Contract §9 rule 4 ("a list opens filtered to what needs attention") requires exactly this. Today's
    open list doesn't follow it.
- **D-WD28. A call script per rule kind.** Two lines, *Say* and *Ask*, on each fixed kind in
  `followUpRules.ts`, and derived per Samsara trigger type for alert kinds. Shown at the top of the
  drawer. v2 keeps them in the catalogue, not editable; the wording comes from the safety manager
  (Q-WD14). Admin editing waits until a second carrier needs different words.
- **D-WD29. The drawer links out.** Driver → `/drivers/:id`, truck → `/vehicles/:id`, trailer →
  `/trailers/:id`, the load at the warning's time → `/loads/:id` when one is known. Plus **History on
  this unit**: the subject's closed lines of the same rule in 90 days, with their `outcome_code`
  ("3rd ATIS line on this trailer since 09-01, last: part replaced"). One extra indexed read
  (`idx_follow_ups_org_closed` exists).
- **D-WD30. Bulk acts on the list.** Select rows (checkboxes, visible from `md`; on a phone through a
  "Select" toggle in the filter bar). Then *Take it · Assign · Close (one outcome, one note) · Snooze*.
  It uses D-WD26's set RPC. Why: closing the day-one backlog (30 DVIR lines whose defects Samsara
  already shows resolved) one by one is the M2 failure mode.

### Every screen (lanes C + D)
- **D-WD31. Panes follow the CONTENT width, not the window.**
  - The Follow-ups page lays out with a container query on its own root: **< 840 px of content**, one
    pane (the list; the detail replaces it, R1 compact/medium); **≥ 840 px**, two panes: list ~40%,
    detail ~60% (**amended 2026-11-30**: the detail is half the width held to 416–672 px, the list the
    rest, and the list is a table from 600 px of its own width — log `2026-11-30-table-at-desk.md`),
    **non-modal**, the selected row highlighted, `j`/`k` or ↑/↓ to move, `Esc` to clear.
  - **Superseded 2026-11-30 (owner: "the same solution as Ask AI, the way Samsara solves this column"):**
    from a 1280 px WINDOW the open line is a column docked at the window's right edge, full height,
    pushing the page — Ask AI's column, `SideColumn` (`sideColumns.ts` holds the breakpoint, the stored
    width and the inset both columns share); nothing open, no column, so nothing opens by itself any more.
    Below 1280 px, the drawer. `ListDetailLayout` is gone; its keys are `useListKeys`. Contract §6.2a;
    log `2026-11-30-side-column.md`.
  - Why the content and not the window: the sidebar takes 272 px (60 collapsed), so a 1024 px window
    has a medium-sized content area. R1's thresholds apply to the space the layout actually gets.
  - The two-pane primitive is `ListDetailLayout` in `@silvicom/ui` (lane D), so the next queue page
    (Anomalies, Inspections) adopts it without copying.
- **D-WD32. On a phone the detail is a full-screen pane, not a 350 px drawer.**
  - App-wide: below 600 px of viewport `SlideOver` becomes full width, with no scrim strip (M11).
  - The sheet keeps its header Close and closes on the system Back, because the open line is already
    in the URL (`?open=`), so Back pops it (R3). That is verified in the standalone window on Android
    (back gesture) and iOS (edge swipe), M15.
  - No swipe-down-to-close: R3 says don't rely on it, and a full-screen pane with a scrolling body would
    fight it.
- **D-WD33. One primary action, in a pinned footer.** Actions move to `#footer` (contract §6.2,
  M12), pinned while the body scrolls. The footer carries:
  - **one primary**, the next step for the line's state: *New* → **Called driver**; *Warned again* →
    **Called driver**; *Called / Sent to shop* → **Close — fixed…**; *Looks fixed* → **Close — fixed…**;
  - **one secondary**: *No answer* (or *Sent to shop* once called);
  - a **More** menu (`KebabMenu`) for the rest: Take it/Assign, Snooze, Sent to shop, Close — not a
    problem, Note.
  - Why: R7. A set-apart key action is found up to 4× faster. Five equal buttons wrap into three rows at
    390 px. The footer spans the screen's centre band, not a corner (R5).
  - "Close…" replaces the body with the outcome step (D-WD24) instead of stacking a second sheet (R2,
    contract §6.2 "replace body").
- **D-WD34. No swipe actions in v2.** Every act is a visible control (R4). Swipe can come later only as
  a second path for *Take it*, with its visible twin kept.
- **D-WD35. The installed window on a PC or Mac gets its title bar back for the app.**
  - The manifest gains `display_override: ["window-controls-overlay"]`; `display: standalone` stays
    the fallback (R10).
  - In `display-mode: window-controls-overlay`, `AppShell`'s sticky header (search / ⌘K, bell, profile)
    sits in `env(titlebar-area-*)`. The empty part of the bar is a drag region (`app-region: drag`);
    controls are `no-drag`. Layout updates on `geometrychange`.
  - Gains about 32–40 px of height, plus a native-looking window on Windows (Edge, Chrome) and macOS
    (Chrome, Edge). Safari's "Add to Dock" and every phone ignore it (R10), so nothing changes there.
  - The person can switch back to a classic title bar from the window menu, which is the undo.
- **D-WD36. No glass, solid surfaces.** No `backdrop-filter` imitation of Liquid Glass (R8). Modern
  here means R7's emphasis, R1's adaptive panes, R5's centre-band actions, and motion that honours
  `prefers-reduced-motion` (already the shell's rule). Where an existing surface is translucent, it
  turns opaque under `prefers-reduced-transparency`.
- **D-WD37. Every page in a standalone window has an in-app way back.** Contract §9 rule 5 already
  gives the shell's Back below `md`. Lane D's audit (D-WD38) checks it at **every** width in standalone
  mode: an installed window on a Mac has no browser Back either (M15).
- **D-WD38. Measured on nine viewports, two of them touched, and on four real devices.**
  - Automated, in `e2e-apply` (stubbed API, CI's `typecheck-build` job): 360×780, 390×844, 430×932,
    768×1024 touch, 834×1194 touch, 1024×768 touch, 1280×800, 1440×900, 1920×1080.
  - At each it asserts: no horizontal overflow of the page; every target ≥ 48 px when touched (contract
    §9 rule 1 measurement, reusing `tapTargets.spec.ts`'s `measure`); the primary action visible
    without scrolling in an open line; one pane below 840 px of content, two above; Back/Esc closes
    the detail and restores the list's scroll and selection.
  - By hand, once per lane-C/D PR train: the Samsung tablet (adb recipe), an iPhone in the Home Screen
    app (owner), Chrome-installed on a Mac, and Edge-installed on Windows.
  - Lane D then runs the same overflow + target pass over **every routed page** against staging as
    the staging admin, read-only (one `/` crawl of `routeTable`). The findings become batches; this
    plan does not pretend 140 lists are fixed in one PR.

### Later (lane E, after C2; not started in parallel now)
P-WDA10 escalation (needs D-WD24's codes), P-WDA11 training from a line (`training` module, 0
assignments today), P-WDA13 Samsara coaching sessions (needs *Read Coaching*, Q-WD15), P-WDA14
roadside inspections as a source (1,452 rows), P-WDA15 CSA strip (R11), P-WDA16 weekly desk report
(replaces WD7's hand count), P-WDA12 FleetPal work order (waits on the shop managers' lists ~12-04),
new signal rules (TPMS `tireCondition`, DEF, coolant; R12).

## 4. Parallel chats — lanes, files owned, order

### 4.1 Who owns which files
A chat **edits only its lane's files**. A file two lanes need has one owner. The other lane asks in its
PR body and waits, never edits it.

| Lane | Owns (edits) | Reads, never edits |
|---|---|---|
| **A · Data** | `apps/api/src/modules/samsara/warnings/**`, `apps/api/src/modules/followups/evaluate.ts` (+ test), `packages/shared/src/followUpRules.ts` (+ test), migration **A1**, `supabase/tests/warning-desk*.test.mjs` | everything else |
| **B · Workflow backend** | migration **B1**, `apps/api/src/modules/followups/{routes/**,lines.ts,access.ts,ruleViews.ts}`, `packages/shared/src/followUpContract.ts` (+ test), new `supabase/tests/warning-desk-v2.test.mjs` | `followUpRules.ts` (A's) |
| **C · Desk UI** | `apps/web/src/features/followUps/**`, `apps/web/src/pages/FollowUp*.vue`, `apps/web/e2e-apply/followUps*.spec.ts`, `apps/web/e2e-apply/fixtures/followUps*.ts` | `stubApi.ts` (shared by every spec: C adds its stubs in its own fixture file, imported by its specs), `@silvicom/ui` (D's) |
| **D · Shell & installed app** | `apps/web/src/components/SlideOver.vue`, `packages/ui/src/**` (new `ListDetailLayout`), `apps/web/src/layouts/**`, `apps/web/index.html`, `apps/web/public/manifest.webmanifest`, `apps/web/src/style.css`, `scripts/check-phone-rules.mjs`, `docs/DESIGN-SYSTEM-CONTRACT.md` §6/§9, `docs/plans/messaging/INSTALLED-APP-PLAN.md`, `apps/web/e2e-apply/viewports*.spec.ts` | `features/followUps/**` (C's) |

Shared generated or baseline files (`supabase/schema.generated.sql`, `scripts/*baseline*.json`,
`graphify-out`) are touched only by the PR whose change regenerates them. On a rebase they are
regenerated, never hand-merged (memory: migration number race).

### 4.2 The order, and why each wait exists

```
A1 ─────────────► A2
   (no wait)        (call scripts, D-WD28)
B1 (after A1 merged: next migration number) ─► B2 (after B1 on staging: column + reader in two merges)
D1 (no wait) ─► D2 (no wait) ─► D3 (after C1+C2 merged: audit)
C1 (after D1 merged: uses ListDetailLayout + full-screen SlideOver) ─► C2 (after B2 merged)
```

| PR | Lane | Content | Waits on | Why |
|---|---|---|---|---|
| **A1** | A | D-WD19 key + D-WD20 cleanup migration + tests (recorder: today's re-reads → one row; a finished day → one row; migration matrix: dupes gone, actioned lines untouched) | — | Removes 45% of the desk's lines; first, because every later measurement is wrong until it lands |
| **A2** | A | D-WD28 call scripts in the catalogue (+ `ruleViews` exposes them, read-only field) | A1, Q-WD14 wording | |
| **B1** | B | Migration 0665: `follow_ups.due_at`, `snoozed_until`/`snoozed_at`/`snooze_reason`, `outcome_code` (CHECK: its family is the outcome); `follow_up_actions` records what each act set; actions `snoozed`, `unsnoozed`; **one door `act_on_follow_ups`** for one line or 200 (all or nothing). 0653's `transition_follow_up` kept one release, dropped after B2's reader is live (**B3**). PGlite matrix | **A1 merged** | Two migrations from two chats race for one number (memory). B takes the next number after A1's is on main. Nothing reads the new columns in B1 (`lint:migration-ordering`) |
| **B2** | B | API: list returns `dueAt`, `snoozedUntil`, `outcomeCode`, `canReach` (derived), group-by-driver, closed history per subject; actions endpoint accepts assignee / due / outcome / snooze; bulk endpoint; contract | B1 applied on staging | A column and its first reader ship in two merges (hard rule) |
| **D1** | D | `SlideOver` full width < 600 px (D-WD32); `ListDetailLayout` (container query, keyboard, URL-driven selection) in `@silvicom/ui` with tests; contract §6/§9 text | — | 87 drawers change at once on phones: one PR, browser-checked at 390 on 5 sample drawers |
| **D2** | D | D-WD35 window-controls overlay (manifest + `AppShell` header in title bar + drag regions + `geometrychange`); D-WD36 reduced-transparency; `viewports.spec.ts` for the shell (D-WD38 matrix, shell only) | — | |
| **C1** | C | No API change: footer with primary-by-state + More (D-WD33), links out (D-WD29 routes; history waits B2), two-pane via `ListDetailLayout` (D-WD31), full-screen on phone, `followUps.viewports.spec.ts` (D-WD38 on this page) | **D1 merged** | |
| **C2** | C | Today / All / By driver / Snoozed / Closed views (D-WD27, D-WD26), Take it + assignee (D-WD22), call back (D-WD23), outcome step (D-WD24), snooze (D-WD25), bulk (D-WD30), history on unit (D-WD29) | **B2 merged** | Needs B2's fields |
| **D3** | D | App-wide overflow + target crawl on staging (D-WD38); findings list in INSTALLED-APP-PLAN; first fix batch | C1 + C2 merged | Measures the finished desk too |

Earliest safe start, today: **A1 and D2 in two chats; D1 once #2721 is merged (§6a).** B1 starts when A1 merges (expected same
day: A1 is small). C1 starts when D1 merges. Lane E is not opened until C2 is on staging.

### 4.3 The routine each chat runs (standing owner rules, restated so each fresh chat sees them)
- Its own worktree: `git worktree add ../FG-wd-<lane> -b claude/wd2-<lane>-<step> origin/main`.
  Never the shared checkout (memory: parallel chats share a tree).
- Before every push and merge: `git worktree list`, `git branch --show-current`,
  `git log --oneline origin/main..HEAD` (only your commits), `gh pr list --state open`, and for a
  migration `git ls-tree --name-only origin/main supabase/migrations/ | sort | tail -1` (compare
  the **name**).
- Targeted tests while coding, one `ci:local` per PR, CI is the full gate. Owner's standing rule:
  **"merge when CI is green"**. PR title written for the release notes, body under the template's
  four headings.
- Progress notes go in **one file per entry** under `docs/plans/maintenance/warning-desk-v2-log/`
  (`2026-11-28-A1.md`…), never into this file's body. Two chats appending to one log conflict.
- A finding outside the lane's files is written into its log entry for the owning lane, not fixed.

### 4.4 Kick-off message per chat (paste as the first message)
- **Lane A:** "Build WARNING-DESK-V2-PLAN lane A, step A1 (D-WD19, D-WD20), then A2 when Q-WD14 is
  answered. Own only lane A's files (§4.1). Follow §4.3. Merge when CI is green."
- **Lane B:** "Build WARNING-DESK-V2-PLAN lane B: B1 once A1 is on main (check §4.3's migration name),
  then B2 once B1 is applied on staging. Own only lane B's files. Merge when CI is green."
- **Lane C:** "Build WARNING-DESK-V2-PLAN lane C: C1 once #2721 and D1 are on main (§6a), C2 once B2 is on main. Own
  only lane C's files. Measure D-WD38 on the Follow-ups page. Merge when CI is green."
- **Lane D:** "Build WARNING-DESK-V2-PLAN lane D: D2 now, D1 once #2721 is on main (§6a), D3 after C2. Own only lane D's
  files. Merge when CI is green."

## 5. How each step is proven (in addition to the gates)

| Step | Proof |
|---|---|
| A1 | Recorder test: three hourly re-reads of today + yesterday's final ⇒ 2 rows. Matrix: migration on a seeded copy keeps one row per driver-day and keeps any line with an action. **Production after release:** `hos_unsubmitted` rows = distinct driver-days (M4's 2,393 → ≈ 493); open HOS lines ≈ M6 at the rule in force |
| B1 | Matrix: every action × status; set RPC all-or-nothing (one stale version ⇒ nothing written); outcome family ⇒ `outcome`; snooze ends on urgent |
| B2 | `routes.test.ts`: org-scoped (`expectOrgScoped`), Route-only caller cannot bulk-act on a safety line (404), assignee must hold the screen |
| C1/C2 | `followUps.viewports.spec.ts` at D-WD38's nine sizes; unit tests for the state → primary-action map and the Today grouping; owner's look on staging |
| D1/D2 | `viewports.spec.ts` (shell); 5 sample drawers at 390 px; WCO checked installed on Windows Edge and Mac Chrome (screenshot per OS in the PR) |
| WD7 (existing) | 14 days after C2 ships to production: per rule opened vs §1.6, median New → first call, % closed per `outcome_code` family, % warned again after the call |

## 6. Questions — ruled 2026-11-28 ("as recommended")

| # | Question | Ruling | Where it lands |
|---|---|---|---|
| **Q-WD13** | How big a habit must "logs not certified" be before someone calls? | **5 days in 7** (≈ 33 drivers, M6). Revisit at WD7 | A1: `hos_unsubmitted` `thresholdCount: 5` |
| **Q-WD14** | Who writes the call scripts (D-WD28)? | **Claude drafts from the rule and Samsara's own wording; the safety manager approves** in one review | A2 ships the drafts, and its PR body asks the safety manager for that review. A correction is a catalogue edit |
| **Q-WD15** | Does the Samsara token carry *Read Coaching*? | **Check it before P-WDA13; add the read scope if it is missing** (it widens nothing writable) | Lane E's first step: one `GET /coaching/sessions/stream` with the production token. If 403, the owner adds the scope in Samsara |
| **Q-WD16** | Who is the desk person? | **Until a name is given, the first person to "Take it" owns the line** (D-WD22). No default assignee is stored | C2 / B2 as written. A default assignee is added when the owner names someone |
| **Q-WD17** | Shared logins such as "Mechanic On The Road" | **(a) A roster flag that marks a record as not a person, and the desk skips it.** A name list in the desk would be a workaround | New step **A3** (lane A + roster): `drivers.is_shared_login` (migration), the roster's subject reader returns it, `evaluateFollowUps` skips a driver subject so flagged, and the driver page gets a switch. A3 follows B1's migration number |

## 6a. Another chat's PR on the same files (found 2026-11-28)

**#2721** (`claude/small-screen-page-audit`, open) changes the drawer: its row of action buttons becomes one
decision form (`AppDecisionForm` in `@silvicom/ui`: choose what you did, choose the outcome, note, Save).
It also edits `DataTableCards`, `FilterBar`, `packages/ui/src/index.ts`, `FollowUpDrawer.vue` and
`followUpRows.ts`. Those are lane C's and lane D's files. So:
- **C1 and D1 start after #2721 is merged**, and branch from the main that carries it.
- **D-WD33 builds on #2721's form and does not undo it.** The form moves into the pinned footer, and its
  "what you did" choice **opens preselected on the next step for the line's state** (New → Called
  driver, Looks fixed → Close — fixed). The key act is then one tap on Save, which is R7's point,
  reached through the owner's form instead of a second set of buttons. D-WD24's outcome codes become the
  form's outcome list. The "More" menu is dropped: the form already holds every act.
- Lanes A and B touch none of #2721's files.

## 7. Log
Entries live in `warning-desk-v2-log/` (§4.3), one file each.
