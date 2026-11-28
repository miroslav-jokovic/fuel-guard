# Warning desk (Follow-ups) — audit and proposals · 2026-11-28

Audit of what shipped under `WARNING-DESK-PLAN.md` (WD1–WD6, D-WD18), read from `origin/main` at
`04bed0d30` and measured on the production database (read-only), on day one of real use
(the first production tick ran 2026-11-27 11:59 CT). Proposal IDs are **P-WDA**; none is decided.

## 1. What is built

| Layer | What it does | Where |
|---|---|---|
| Collector | Every 5 min reads six Samsara sources (alert incidents, safety events, DVIR defects, trailer ATIS lamp, engine lamps, HOS violations) into one table, `samsara_warnings`, and keeps them 90 days | `modules/samsara/warnings/`, `orchestration/warningDesk.ts` |
| Rules | 8 fixed rules + one per Samsara alert configuration. The default is worked out from Samsara's trigger type, and only an admin's change is stored | `packages/shared/src/followUpRules.ts`, `follow_up_rules` |
| Evaluator | Groups repeats into one open follow-up per (rule, truck/trailer/driver) and opens it at the rule's Nth warning. "Looks fixed" and "warned again after the call" are worked out when the line is shown | `modules/followups/evaluate.ts` |
| Status | New → Driver called → Sent to shop → Closed (fixed / not a problem). Status changes only through one database function (RPC), and the action log can only be added to | `transition_follow_up` (0653) |
| Screens | Maintenance › Follow-ups, Loads › Route follow-ups (same page, Route only), Settings › Follow-up rules (admin) | `FollowUpsPage.vue`, `FollowUpDrawer.vue` |
| Drawer | Who to call + `tel:` link, warnings grouped by day, dashcam video fetched fresh from Samsara, Out of route map, truck fault codes, history | `features/followUps/` |
| Bell | Urgent lines ring everyone holding the screen | `warningDeskBell.ts` |

**The engineering is sound.** Access is split correctly per screen and category (a dispatcher gets 404
on safety lines). Repeats never stack up as separate lines. Video is never stored. Wherever the
driver's name is a guess (trailer pairing), the page labels it as one. Tests cover the evaluator,
the routes, the bell and the database function.

## 2. What production shows on day one (measured 2026-11-28)

| Fact | Number |
|---|---|
| Open follow-ups | **227** (plan expected ≈ 88 backlog + 22/day) |
| …of which "HOS — logs not submitted" | **102 (45%)**, carrying 2,312 warnings |
| Actions anyone has taken | **0** |
| Rules an admin has changed | **0** |
| Drivers with open lines under 2 or more different rules | **32** |
| Drivers with a phone on file | 192 of 195 active |
| Urgent (red STOP lamp) | 3 |

### Finding A — a real bug: HOS "logs not submitted" is counted about 5×
2,393 `hos_unsubmitted` warnings come from only **493 distinct driver-days**. Each warning's key is
`driver:type:<start>` (`warningRows.ts` `hosViolationRow`). For unsubmitted logs Samsara returns a
start time that moves with every hourly re-read (e.g. 19:02, 20:02, 21:03 on 11-25), so each re-read
looks like a new warning. That is why every one of these lines shows "31 times" and why the daily
counts jumped from ~20 to 940–1,158 on 11-25 and 11-26.
**Fix:** for `unsubmittedLogs`, build the key from `day.startTime` alone, and clean up the duplicates
with a set-based delete of the extra rows (`samsara_warnings` is staging, not evidence). Once fixed,
the HOS rule probably opens ~40 lines/month, as the plan predicted, not 102 in a day. **Do this first.**

### Finding B — the desk is not being worked yet
No actions and no rule changes in the first ~30 hours. That could just be day one. But a 227-line
desk that opens to a wall of identical "31 times" HOS lines is easy to give up on. Fixing Finding A
plus P-WDA1/2 below is what makes it usable.

### Finding C — one driver, many lines
32 drivers have open lines under two or more rules (e.g. tailgating + HOS + their truck's defect). The
person calls about one line and doesn't see the others, so they either call the driver three
times or close two lines without knowing.

### Finding D — known gaps in the code
- **No one owns a line until they act.** The database function knows `assigned`, but no button
  writes it. "Mine" only shows lines you already touched.
- **"No answer" leaves nothing to come back to**: no "call again at", no due date, no ageing.
- **Closing records only fixed / not a problem.** Nothing says *what was done* (coached, warned,
  part replaced, retraining assigned), so WD7's measurement can't learn which actions work.
- **"Sent to shop" doesn't reach the shop.** No FleetPal work order, and no link back from one.
- **No links out**: the driver's profile, the truck page, the load, the driver's safety score, are all
  one click away elsewhere in the product but not linked from the drawer.
- **No bulk action** (close 30 DVIR lines Samsara already shows resolved, reassign a batch).
- **No desk metrics**: WD7 plans to count opened per rule, time to close and % "not a problem" by
  hand after 14 days.
- Shared logins like "Mechanic On The Road" open driver lines nobody can call.

## 3. Proposals — UI / UX

- **P-WDA1. A "Today" view as the default.** Three short groups instead of one long list:
  *Needs a call now* (urgent/high, plus warned again after the call), *Call back* (no answer, or due
  today), *Confirm & close* (looks fixed). The full list stays one tab away. Each group heading shows
  its count and the oldest untouched age ("3 waiting, oldest 6 h").
- **P-WDA2. A driver view: one row per driver.** Group the open lines by the person to call. The
  drawer shows every problem on that driver and their truck and trailer, so one call covers all of
  them and one "Called driver" records it on each line. This is the biggest saving in time per call.
- **P-WDA3. Claim and assign.** A "Take it" button on the row and an assignee picker in the drawer
  (users who hold the screen, from `surfaceHolders`, not a hand-written list). "Mine" then means
  something from the first minute.
- **P-WDA4. Call back at.** "No answer" offers *in 1 h / this afternoon / tomorrow morning*, which
  stores a due time. The line comes back to *Call back* at that time, and a second "no answer" after
  24 h raises it to the safety manager.
- **P-WDA5. Structured outcome on close.** Pick one: *Coached on the call · Verbal warning · Assigned
  training · Part replaced · Repaired on the road · Data error · Driver disputes it*, plus the note.
  This feeds WD7's measurement and the driver's file.
- **P-WDA6. A call script per rule.** A two-line "what to say / what to ask" card in the drawer per
  rule kind (ATIS: "Pull into the next safe stop, check tire X, send a photo"; HOS unsubmitted: "Certify
  yesterday's log in the ELD app"). It lives in the rule catalogue, so the admin can edit it. New
  desk staff are productive on day one.
- **P-WDA7. Links out of the drawer**: driver profile, truck/trailer page, current load, driver's
  safety score and past closed follow-ups ("3rd ATIS line on this trailer in 60 days"). Repeat
  history is what tells the person "this is not a one-off".
- **P-WDA8. Bulk select** on the list: close as fixed (with one note), assign, mark called.
- **P-WDA9. Snooze / mute a subject** for N days with a reason (truck in the shop, driver on home
  time). This stops lines reopening about a unit everyone already knows is down.

## 4. Proposals — more advanced (full picture)

- **P-WDA10. Escalation ladder for a repeat offender.** The same driver and rule closed and reopened ⇒
  the next line opens one severity higher and names the previous outcome ("Coached 11-12, again
  11-28"). Third time ⇒ goes to the safety manager. This is what turns calls into behaviour change.
- **P-WDA11. Close the loop with Safety Training (already built).** "Assign training" on a safety
  line picks the matching film (following distance → MODULE-04). The line stays open until the quiz is
  passed. Uses `training` module assignments (0 assignments in production today). Texting the link
  still waits on Q-TR9, but the portal link can be read out on the call.
- **P-WDA12. "Sent to shop" creates the work order.** It goes to FleetPal (the live API has work-order
  writes, per memory `fleetpal-api-facts`), and closing the work order marks the line "looks fixed". Waits
  on the shop managers' task lists (~12-04, Q in WD plan §7).
- **P-WDA13. Read Samsara's coaching sessions.** `GET /coaching/sessions/stream` (scope *Read
  Coaching*) gives due dates, coach and status. Show "coached in Samsara on 11-29 by X" on the line,
  and let a safety line auto-suggest closing when Samsara marks it coached. It's read-only, so it
  stays within D-WD8. Check that the token has the scope first.
- **P-WDA14. Roadside inspections as a source.** 1,452 inspection rows are already in
  `roadside_inspections`. Nationally, brakes (41% with 20%-defective) and tires (21%) are the top
  out-of-service vehicle violations, and HOS is the top driver one (CVSA Roadcheck 2025). Rule:
  a vehicle violation on a unit that already had an open/closed desk line on the same system, or any
  out-of-service order, opens a line. This connects "we were warned" to "we got cited".
- **P-WDA15. CSA view of the desk.** Tag each rule with its BASIC (Unsafe Driving, HOS, Vehicle
  Maintenance) and show a strip: open lines per BASIC, lines closed this month, top 10 drivers by
  points-at-risk. Unsafe Driving and HOS intervene at 65%, Vehicle Maintenance at 80%, and carriers
  over those thresholds crash far more often (FMCSA). That's the business case the owner can read.
- **P-WDA16. Weekly desk report** (email or Fleet overview card): opened vs closed per category,
  median time to first call, % warned again after the call (did calls work?), % "not a problem" per
  rule (> 50% ⇒ raise N, as WD7 says). This automates WD7's measurement.
- **P-WDA17. Pre-trip / pre-inspection sweep.** Before CVSA Roadcheck week (May) and Brake Safety
  Week (Aug), add a one-click "every unit with an open tire, brake, light or lamp line" list.

## 5. Signals we have and do not use yet

| Signal | Where it is | Use on the desk |
|---|---|---|
| Trailer TPMS / `tireCondition` (pressure + temp per tire) | Samsara Readings API; catalogue entry only (WD plan §7) | Low-pressure / hot-tire rule per trailer: tires are 21% of out-of-service violations |
| DEF level, coolant temp, battery voltage trends | Samsara vehicle stats feed | Low DEF ⇒ derate risk; high coolant ⇒ shop before failure |
| Driver safety score + efficiency | Already synced (`performance/driverScoreSync.ts`) | Show the score on the driver line; rank the call order |
| Roadside inspections | `roadside_inspections` (1,452 rows) | P-WDA14 |
| Safety training films + quizzes | `training` module (built, unused) | P-WDA11 |
| "Chat about this" | `messaging/chatAbout.ts` | Talk to the shop/dispatcher about a line without leaving it |
| FleetPal work orders | `fleetpal` module | P-WDA12 |
| Telnyx SMS | `messaging/alertContacts.ts` | "Text driver" once Q-TR9 (consent) is answered |
| Driver-facing camera | Samsara `MEDIA_INPUT_SECONDARY`, always empty on our cameras | Owner question: are driver-facing cameras installed/enabled? Mobile use and drowsiness detection need them |
| Dead "Harsh Event" webhook | Samsara alert config (WD0) | Still an owner action in Samsara |

## 6. Recommended order

1. **Finding A fix** (HOS key + clean-up of the duplicates). Small, and it removes 45% of the lines.
2. P-WDA3 claim/assign + P-WDA4 call back + P-WDA5 structured outcome. One PR, small schema
   (`due_at`, outcome code). Makes the desk workable.
3. P-WDA2 driver view + P-WDA7 links + P-WDA1 Today view: the UX step.
4. P-WDA16 weekly report (automates WD7), then P-WDA10 escalation + P-WDA11 training.
5. P-WDA14 inspections, P-WDA15 CSA strip, new signal rules (TPMS, DEF, coolant).
6. P-WDA12 FleetPal work order, after the shop managers' lists.

Owner questions: who is the dedicated desk person (to grant the screen and make "Mine" theirs)? Are
driver-facing cameras installed? Does the Samsara token have *Read Coaching*?

## Sources
- [CVSA 2025 International Roadcheck results](https://cvsa.org/news/2025-roadcheck-results)
- [FreightWaves — 2025 Roadcheck](https://www.freightwaves.com/news/cvsas-2025-international-roadcheck-puts-fleets-under-the-microscope)
- [ATRI Critical Issues 2025 (PDF)](https://connect.ncdot.gov/resources/BUILD2026-I77Surry/Documents/ATRI-Top-Industry-Issues-2025.pdf)
- [CCJ — FMCSA study: BASICs above threshold vs crash rate](https://www.ccjdigital.com/business/article/14928860/fmcsa-stands-behind-csa-scoring-in-study-that-counters-recent-gao-report)
- [FMCSA SMS methodology](https://csa.fmcsa.dot.gov/documents/smsmethodology.pdf)
- [Samsara — safety events stream](https://developers.samsara.com/reference/getsafetyeventsv2stream) · [Samsara Readings](https://developers.samsara.com/docs/readings) · [Samsara vehicle stats feed](https://developers.samsara.com/reference/getvehiclestatsfeed) · [Samsara sessions/coaching OpenAPI copy](https://apis.io/apis/samsara/samsara-sessions-api/)
