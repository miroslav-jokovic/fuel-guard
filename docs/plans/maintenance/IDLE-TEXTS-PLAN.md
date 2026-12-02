# Idle texts — a text to the driver when a parked truck idles 15 minutes for no reason · 2026-11-30

**Status:** plan; **owner ruling 2026-11-30: §6a "as recommended"** (the recommendations re-made for the goal of LESS idling). IT1 and IT2 merged; IT3 built (Watch: nothing is sent). Decision IDs **D-IT1–D-IT12**, questions **Q-IT1–Q-IT9**.
Builds on the warning desk (`WARNING-DESK-PLAN.md`, `WARNING-DESK-V2-PLAN.md`), the idle engine
(`docs/plans/fuel/FUEL-SAVINGS-AND-IDLE-ENGINE-PLAN.md`), and the driver texting line (D-TR19, 0666 `driver_text_numbers`).

**The ask (owner, 2026-11-30):**
- Samsara already has idling alerts. Bring them into our system, and use our database to text the driver on that truck automatically when a parked truck idles more than 15 minutes.
- Build it now. A setting turns texting on once the driver number (+1 877 503 0525) is approved.
- It must be reliable and precise. Our system decides, and a driver is never texted for idling that has a reason: waiting at a pickup or delivery, a traffic light, or a 30-minute break.

## 1. Measured (production, read-only, 2026-11-30 ~21:00 UTC)

| Fact | Number | How |
|---|---|---|
| Samsara alert "Silvicom \| Unproductive Idling \| Driver App" | trigger 1019, **15 min**, all trucks; already pushes the driver-app message *"…please shut it off"* | `GET /alerts/configurations`. Created 11-30 02:28Z, changed 15:55Z |
| Samsara alert "Excessive Idling Alert – Temp (50–78 degrees)" | trigger 1019, **30 min**, e-mails/pushes the office; 362 incidents in 7 days (52/day) | same; the 50–78 °F band is not in the API's trigger, so it lives in Samsara's UI or the name only |
| Neither alert is collected by us today | the desk turns trigger 1019 off by default (`followUpRules.ts` `OFF_BY_DEFAULT`: "idling — the idle module's") | `samsara_warnings` has no idle incidents |
| **How quickly the 15-min alert can be read** | an OPEN incident appeared in `/alerts/incidents/stream` **16.2 min after its `happenedAtTime`** (one live sample, polling each minute); `happenedAtTime` ≈ when idling began | 25-min poll |
| **What the 15-min alert misses** | 15:56–17:20Z: Samsara's own idle report (`idle_events`) has **23** episodes ≥ 15 min, not PTO. The alert fired for **3** of them (678, 671, 656). It missed 685 (76 min), 688 (41), 675 (39), 731 (36) and 663 (31) | matched by truck and start time |
| An incident's "resolved" is not the end of idling | 678: incident 16:08–16:41, idle report 16:06–17:01 | same |
| Fleet idle episodes ≥ 15 min, parked, not PTO | **~299/day** on ~111 trucks; mean 98 min; 84% of all idle hours | 13 full days of `idle_events` |
| …of which start 9 am–8 pm CT / 9 pm–6 am CT | ~155 / ~86 per day | same |
| …within 800 m of a stop of the truck's own load, in that stop's window | **6%** (260 of 4,108) | `load_stops` × `loads.vehicle_id`; 92% of episodes have a load on that truck within ±2 days, so this is coverage, not a gap |
| …in Samsara geofences | 29 "riskZone", 8 "yard", 4,073 none | `idle_events.geofence_types`: our addresses are not tagged, so geofences cannot judge |
| …classified `justified` (no APU and air below 20 °F or above 85 °F) | 61 of 4,118 (1.5%) | `classifyIdleEvent` |
| Live engine state on our side | 247 of 247 trucks carry the ECU's own On / Idle / Off (`vehicle_positions.engine_state`, 0394), read every 5 s; 17 trucks Idle at 21:00Z | `vehicle_positions` |
| Live HOS duty status | every driver, every 5 minutes (`driver_hos_clocks`): 975 off duty, 65 driving, 58 sleeper, 51 on duty | `driver_hos_clocks` |
| Load stops with coordinates / McLeod arrival / departure | 1,625 / 1,309 / 1,306 in 14 days; dwell p50 60 min, p90 180 min | `load_stops` |
| Drivers who can be texted | 189 of 196 active have a phone; **0** have agreed (`driver_text_numbers`) | consent table |

**What the numbers say.**
- Samsara's 15-minute alert is fast enough: about a minute behind the moment it fires.
- But it fired for 3 of 23 real episodes, and its "resolved" is not when idling stopped.
- A text that depends on it alone would reach about one idling driver in eight. A gate built on it would be precise about the wrong set.
- So the alert comes in as **evidence and a second trigger**. The episode itself, and the decision to text, come from the engine state we already read every 5 seconds (D-IT1).

## 2. Research the decisions rest on

- **Samsara engine states** (`/fleet/vehicles/stats?types=engineStates`): Off / On / Idle, where Idle means engine running and the vehicle not moving, from the ECU. Each state carries its own time. We store the newest state with its start time (`engine_state_at`), so "Idle since" is read, not guessed.
- **Samsara alert incidents** (`/alerts/incidents/stream`): incident keyed by `incidentUrl`; vehicle and driver in `conditions[].details.engineIdle`. A driver is missing on some incidents (4 of 22, measured).
- **Texting rules already in force** (D-TR19, `smsQuietHours.ts`): a text only between 9 am and 8 pm in the driver's local time, or 1–6 pm CT when the zone is unknown; STOP ends, HELP answers, consent recorded per number.
- **Carrier filing** (toll-free verification 927fc6df…, use case "Career Training"): the filing describes training links. Sending operational alerts from a number filed for training is the classic cause of carrier filtering and suspension. The filing is still "Waiting For Telnyx", so it can be amended before approval (D-IT10).

## 3. Decisions

### What an idle episode is (D-IT1–D-IT3)

- **D-IT1. Our engine state is the episode; Samsara's alert is evidence.**
  - An episode starts when a truck's live engine state turns Idle with speed 0. It is keyed by truck plus `engine_state_at`, so one stop is one episode however often we look.
  - It ends when the state leaves Idle or the truck moves more than 150 m.
  - A Samsara idle incident for the same truck and time is attached to the episode: its link, its driver, the minute it fired. A Samsara incident with no live episode (our feed was stale) opens one, so neither source can hide an episode from the other.
- **D-IT2. A one-minute detector in the scheduler, `general` lane.**
  - It reads the 5-second position table, not Samsara, so it adds no Samsara calls.
  - It runs every minute beside the positions tier, in exactly one process (`docs/WORKER-DEPLOYMENT.md`).
  - Like the positions tier, it writes no job-ledger row per tick. Its freshness stamp is the newest episode check.
- **D-IT3. One table, `idle_episodes` (new, RLS on, no client policies).**
  - Columns: truck, driver (Samsara id and our id), start and end, start point, last check, minutes idle, Samsara incident link.
  - The decision: `watching | would_text | texted | held`, with the held reason and the evidence behind it, and the SMS message id.
  - Evidence of a decision; corrections are new rows, as with every evidence table.

### The precision gate — "our harness in control" (D-IT4–D-IT6)

- **D-IT4. A text goes out only when EVERY check passes. A missing fact HOLDS; it never sends.**
  - One pure function, `idleTextDecision(facts) → { send } | { hold: reason }`, in `@silvicom/shared`, with a test per reason. Each held episode shows its reason on the Idling tab.

  | # | Check | Evidence | Held as |
  |---|---|---|---|
  | 1 | Idle 15 min straight: state Idle since `engine_state_at`, speed 0 at every check, within 150 m of where it stopped | `vehicle_positions` | — (still counting) |
  | 2 | Our data is fresh: position sampled ≤ 2 min ago | `sampled_at` | "No live data from the truck" |
  | 3 | Not at a pickup or delivery: no stop of this truck's current or next load within 800 m, in the stop's window (arrival − 6 h … departure + 2 h), and no McLeod arrival without a departure there | `loads`, `load_stops` | "Waiting at a pickup or delivery" |
  | 4 | Not in a break (rule in Q-IT1) | `driver_hos_clocks`, ≤ 10 min old | "In a 30-minute break" / "HOS status unknown" |
  | 5 | Weather does not justify it: the idle engine's own rule (`classifyIdleEvent`): a truck with no APU in air below 20 °F or above 85 °F is justified | air temperature read for that one truck at decision time | "Extreme temperature" / "Temperature unknown" |
  | 6 | Not working equipment: PTO off | Samsara stats for that truck | "PTO running" |
  | 7 | Not at our own yard or shop (Q-IT3) | the yard list | "At our yard" |
  | 8 | We know who is driving: the driver HOS has on this truck now, agreeing with the Samsara incident's driver when there is one | `driver_hos_clocks`, incident | "No driver on the truck" / "Drivers disagree" |
  | 9 | We may text them: phone on the roster, consent recorded and not stopped, quiet hours allow it | `drivers`, `driver_text_numbers`, `canSendSmsAt` | "No phone" / "No consent" / "Quiet hours" |
  | 10 | Not too many: one text per episode; at most one per driver per 2 h and 4 per day | `idle_episodes` | "Already texted" |

  - Traffic lights and creeping lines fail check 1: they never reach 15 minutes still and in one place.
  - Fueling with the engine on is not excused (Q-IT4).
- **D-IT5. Re-check at the moment of sending.** Seconds before the send, the live state is read again. If the engine is off or the truck has moved, nothing is sent and the episode says "Stopped before the text".
- **D-IT6. Derived, not restated.**
  - Temperature rule and APU flags: the idle engine's `classifyIdleEvent` and `vehicles.has_apu`.
  - Quiet hours, consent and STOP: the driver line's.
  - Stop windows: the dispatch board's stop reads (`truckLoadPlanReads`).
  - A second copy of any of these is a workaround (CLAUDE.md).

### Turning it on (D-IT7–D-IT9)

- **D-IT7. A setting in Settings › Notifications: "Idle texts to drivers — Off / Watch / On". Default Watch once built.**
  - Watch runs the same detector and gate and records "would text" with the message it would have sent; nothing goes to a phone.
  - On sends. Off stops detection.
  - The switch is audited. On is refused while the driver line is not configured on the server (`smsConfigured(env, "drivers")`).
- **D-IT8. The text** (English; Q-IT6 for Spanish), naming the carrier and STOP as the carriers require:
  *"Silvicom: truck 816 has been idling 15 min while parked. If you don't need the engine, please turn it off. Reply STOP to end."*
- **D-IT9. Proof before On.**
  - Watch for 7 days. The Idling tab shows every episode, its decision and its evidence.
  - The owner or the safety manager reviews 30 "would text" and 30 "held". The target is ≤ 1 in 20 would-texts that the reviewer calls wrong.
  - Compare the three sources daily: our episodes, Samsara's idle report and Samsara's alert. Each miss is named in the log.
  - On is switched only after that review and the carrier approval.

### The number and consent (D-IT10)

- **D-IT10. One driver number, filed for both.**
  - Amend the pending toll-free verification to cover "driver operations alerts (idle engine reminders) and safety training links", with this sample message added.
  - Bump the consent to a new version that names operational texts (`DRIVER_TEXT_CONSENT` v2026-12). Consents recorded before it re-ask at the next send (today there are none).
  - The `/sms-terms#driver-texts` section names idle reminders.

### The Idling tab (D-IT11–D-IT12)

- **D-IT11. Follow-ups gets an "Idling" tab.**
  - It lists today's and past episodes: truck, driver, place, started, minutes, decision ("Texted 2:14 pm", "Held: waiting at a delivery", "Would text"), and the Samsara link.
  - Same table, filters and right-hand column as the other tabs.
  - A new category, `idling`, needs a migration on the category check (0654's pattern).
- **D-IT12. A follow-up line to CALL opens only when the text did not work (Q-IT5):** still idling 30 min after the text, or 3 texted episodes for one driver in 7 days.
  - Every episode becoming a line would put ~299 a day on a desk built for ~22.

## 4. Steps (one PR each, in order)

| Step | What | Waits on |
|---|---|---|
| **IT0** | This plan | — |
| **IT1** | `idleTextDecision` (pure, `@silvicom/shared`) + its contract + a test per hold reason | Q-IT1–Q-IT4 |
| **IT2** | Migration: `idle_episodes` (new table, RLS) + the `idling` category | IT1 |
| **IT3** | Detector tier (1 min, general lane), episodes written, Watch only; Samsara idle incidents ingested and attached (their desk rule stays off) | IT2 in staging |
| **IT4** | Idling tab on Follow-ups | IT3 |
| **IT5** | Setting Off / Watch / On + the send path (D-IT5 re-check, D-IT7) + consent v2 + terms section | IT3; Q-IT6 |
| **IT6** | 7-day Watch review (D-IT9), then the owner switches On | carrier approval |

The schema ships before its first reader, in a separate merge (`lint:migration-ordering`).

## 5. What this does not do

- It does not change Samsara's alerts. The driver-app message Samsara sends at 15 min stays unless the owner turns it off (Q-IT7).
- It does not score drivers. Idle scores stay the idle engine's.
- It does not text at night (quiet hours). Night idling is on the tab for the morning.

## 6. Questions for the owner

- **Q-IT1. The 30-minute break.** A break shows in HOS as off duty or sleeper, and a driver often idles through it.
  - (a) No text while HOS says off duty or sleeper, until the stop has lasted 35 min; then the normal rule.
  - (b) Never text a driver who is off duty or sleeper.
  - (c) Ignore duty status.
  - **Recommend (a):** the break is excused, and an hour of idling "on break" is not.
- **Q-IT2. Waiting at a pickup or delivery:** excuse it however long, or text after a limit (e.g. 2 h at the dock)? **Recommend:** excuse it, but show it on the tab so the office sees long dwell.
- **Q-IT3. Our yards and shops:** which addresses (terminal, shop)? Excuse idling there? **Recommend:** excuse it; the shop warms engines.
- **Q-IT4. Fuel stops:** text a driver idling 15+ min at a fuel island? **Recommend:** yes; fueling does not need the engine on.
- **Q-IT5. When a call line opens:** still idling 30 min after the text, or 3 texted in 7 days, or both? **Recommend:** both.
- **Q-IT6. Language:** English only, or English + Spanish in one text? **Recommend:** English now; Spanish once the roster records a driver's language.
- **Q-IT7. Samsara's own driver-app push at 15 min:** keep it as well, or let our text replace it? **Recommend:** keep it, and send our text at **20 min** so the app message gets 5 minutes to work first.
- **Q-IT8. Temperature band:** the idle engine's 20–85 °F, or the 50–78 °F in the 30-min alert's name? **Recommend:** 20–85, the idle engine's rule, so the tab and the fuel report agree.
- **Q-IT9. Amend the carrier filing** (D-IT10) for driver operations alerts? **Recommend:** yes, now, while it is still pending.
- **Q-IT10. A short "On" inside one stop** (asked 2026-12-01, from production): Samsara's engine state flips Idle → On → Idle when a parked truck creeps a few feet or the driver revs — truck 781 was On for 31 seconds at 17:43Z, 646 for 4 minutes, 675 for 4 minutes, all standing still. Each flip starts a NEW stop, so the 20-minute clock starts over and the driver who keeps idling there is texted later than the rule says. (a) keep it: a stop is one unbroken Idle (today, D-IT1); (b) one stop across an On of under 5 minutes that did not move the truck more than 150 m. **Recommend:** (b), measured first in the Watch week: count the stops that (b) would join.
- **Q-IT11. The first minute's wrong rows in production** (2026-12-01 18:46–18:49Z): three stops opened from silent trucks' last rows (563 "idling 107,830 min", 723, 742; no text decided for any), and four Watch "second" texts decided a minute after their "first" (675, 699, 706, 781). Nothing reached a phone. (a) leave them; the week's review reads around them; (b) delete the three stops, and the four "second" rows (`idle_texts` is append-only: its delete is an explicit audited act). **Recommend:** (b) once the fix is in production, so the Watch week (D-IT9) starts from rows that are all true.

## 6a. Rulings (owner, 2026-11-30: "as recommended", aimed at lowering idling)

Measured first (13 days, parked idle ≥ 15 min, not PTO): ~511 idle h/day; **67%** of those hours are in stops of 2 h or more; 20% are in a stop's first 20 min; 48% start 9 am–8 pm CT; **98%** of hours are at 20–85 °F and only **52%** at 50–78 °F.

| Q | Ruling | Why, for less idling |
|---|---|---|
| Q-IT1 | Off duty or sleeper excuses the first **35 min** of a stop only | "Never while resting" would excuse the overnight idling that is most of the 67% |
| Q-IT2 | A stop of the truck's own load excuses the first **60 min**, then the normal text | dwell p50 is 60 min, p90 180 min; the engine is not needed for a 3-hour dock wait in mild weather |
| Q-IT3 | Our yards (Samsara addresses tagged `yard`: 1301 Armitage Ave, Melrose Park; 70 Airport Rd, Elgin) excuse **30 min** | warm-up and pre-trip; a yard is tagged in Samsara, not in code |
| Q-IT4 | Fuel stops get no excuse | fueling does not need the engine |
| Q-IT5 | A **second text at 60 min** (at most 3 per stop with the evening one); a call line at 30 min after the second text, or 3 texted stops in 7 days | the long stops hold the hours |
| Q-IT6 | English now; Spanish in the same text once the owner confirms a meaningful share read Spanish better | — |
| Q-IT7 | Keep Samsara's 15-min app message; our first text at **20 min**; the Watch week counts stops that end between 15 and 20, and the text moves to 15 if the app message does little | 5 min × ~299 stops ≈ 25 idle h/day is the price of waiting |
| Q-IT8 | **20–85 °F** (the idle engine's rule); plus no text to a driver in the **sleeper below 35 °F in a truck with no APU** | 50–78 °F would excuse 48% of all idle hours |
| Q-IT9 | Amend the pending carrier filing now | — |
| added | An **evening text** in the last 15 min of the texting window to a stop idling past 20 min | half the idle hours start outside 9–20, where no text may go |

The gate is `packages/shared/src/idleTexts.ts` (`idleTextDecision`), pinned by `idleTexts.test.ts`, every hold reason with its own case.

## 7. Log

- 2026-11-30 — plan written from the measurements in §1 (read-only production queries and a 25-minute live poll of Samsara's incident stream).
- 2026-11-30 — owner ruled §6a "as recommended". IT1 built: `idleTextDecision`, 23 hold reasons, 18 tests; mutation-checked (removing the stop, break, weather, quiet-hours or consent check each fails a test).
- 2026-11-30 — IT2 merged (#2832): migration 0677, applied to staging.
- 2026-12-01 — IT3 built: the minute detector (`orchestration/idleTexts.ts`, `general` lane), Watch only. Pure half in `@silvicom/shared` `idleTextsDetect.ts` (episode open/continue/end, the row's decision, and each raw fact turned into the gate's), pinned by `idleTextsDetect.test.ts`; the tick by `orchestration/idleTexts.test.ts` (mutation-checked: dropping the Watch consent rule fails it). Measured first (production, read-only, 2026-12-01 ~14:00Z), and five calls the plan had not made, each failing closed:
  - **Live facts come from live stats, not `/idling/events`.** That endpoint lists an idle only once it has ended (newest of a day's 200 events ended 19 h before; none in the last 90 min while 27 trucks idled). Air temperature is `ambientAirTemperatureMilliC`, fresh for 23 of 25 idling trucks; a reading older than 30 min is unknown and holds.
  - **PTO: a truck with no PTO input has PTO off.** None of 254 trucks reports any auxiliary input, and Samsara's own idle report said `ptoState: inactive` for all 200 events of the day. Holding "unknown" would hold every stop in the fleet; a truck wired later reports its input by name and that decides (`ptoFromAuxInputs`).
  - **Watch judges as if the number had agreed.** No driver number has driver-line consent yet (it waits on D-IT10's filing), so judged for real every Watch episode would stop at "no consent" and D-IT9's review would have nothing to read. In Watch a number with no consent counts as agreed, a STOP still holds, and the `idle_texts` row keeps the phone only when the consent is real (0677's own comment). On mode (IT5) judges the real consent.
  - **New hold `two_drivers`:** a team truck (two drivers logged in) is held; which one idles it is not a fact we have. **A stop with no coordinates** excuses only when McLeod says the truck arrived and has not left.
  - **Per-driver day = the last 24 hours**, not the calendar day: it can only hold a text the calendar would have let go.
  - Episodes are recorded from 15 min (Samsara's threshold) so the Watch week can count stops ending 15–20 (Q-IT7). Samsara's idle incidents (trigger 1019, both configurations) are collected by the warning desk's existing pass as evidence only — their rule stays off, so no follow-up opens — and attached to the episode they fall in; `samsara_warnings`' budget 400 → 1,500 rows/day for them.
- 2026-12-01 — IT4 built: Follow-ups › **Idling** tab (`features/followUps/IdleEpisodesTab.vue`), served by `GET /api/idle/episodes` (`idle/idleEpisodeReads.ts`, contract `idleEpisodesContract.ts`). Today (the carrier's calendar day) or the last 7 days; each stop with truck, driver, phone, when it started, a map link, minutes, the decision and its reason in the gate's own words, how it ended, and Samsara's alert link. Watch says plainly that nothing is sent. Gate: the desk's own screen (`maintenance.follow-ups`, with the section read from its catalogue entry), so Route follow-ups never shows it and a person the Permissions page turned the desk off for does not see it (pinned in `FollowUpsPage.test.ts`, mutation-checked). **No migration and no `idling` follow-up category in IT4:** a stop is listed, not opened as a line (D-IT12); the category and its migration ride with the call lines, which need sent texts (IT5) to judge "the text did not work".
- 2026-12-01 — **D-IT10's filing was rejected and is being refiled.** Telnyx rejected toll-free verification 927fc6df… at 15:16Z: "Verbal Consent Script Must Be Provided for Approval" (the filing described the office's verbal opt-in but not the words said). Owner ruled it fixed properly and refiled with Q-IT9's scope. Built: `@silvicom/shared` `driverTexts.ts` holds the script (`driverTextVerbalScript`) beside the consent, link text and HELP answer (moved out of `trainingContract.ts`). The script names the carrier, training links AND idle-engine reminders, frequency, cost, STOP/HELP, "not a condition of your job" and the terms address, and asks the question last. It is printed on the office's Send box ("Read this to them first, word for word") and on `/sms-terms#driver-texts`, which also names idle reminders and the per-day cap. `DRIVER_TEXT_CONSENT` → `driver-texts-2026-12-01`, naming the script and idle-engine reminders; production held 0 `driver_text_numbers` rows (read 2026-12-01), so nobody is re-asked. The filing is PATCHed from the same function once the terms page is in production.
- 2026-12-01 — **Accuracy audit of the first production minutes** (IT3/IT4 released; 11 stops and 9 Watch texts in the first 4 minutes, read-only). Every `idle_since` matched Samsara's own engine-state history to the second (`/fleet/vehicles/stats/history`, 9 trucks). Five defects found and fixed in one merge:
  1. **Silent trucks opened stops.** A truck whose gateway went quiet keeps its last `vehicle_positions` row, so 563 (silent since 2026-09-17) opened as idling 107,830 minutes. An episode now opens only on a sample as fresh as the gate requires (`POSITION_FRESH_MS`).
  2. **"Second" one minute after "first".** The second text was due at 60 minutes of idle, measured from idle start alone; a truck first judged past 60 minutes got both a minute apart. It now also waits 40 minutes after the stop's previous text (`IDLE_TEXT_SECOND_GAP_MIN`, the 20 → 60 gap).
  3. **GPS jitter ended a stop.** Truck 699 reported 0.4 mph by GPS while parked and its stop ended "Drove off". "Moving" is now the live map's rule (`STOPPED_SPEED_MPH`, above 3 mph); distance still catches a real move.
  4. **A wrongly ended stop could not come back.** The episode is keyed by its idle instant, so the same instant could not open again. A stop ended by a gap in the data now resumes when the truck is back, idling from the same instant at the same place (`resumesEndedEpisode`).
  5. **HOS lost ~150 drivers a minute.** `driver_hos_clocks` holds 1,151 rows and PostgREST answers 1,000, so a random ~150 were missing each read: 646 and 662 were held "No driver on the truck" with Reginald Jones and Tyler Edwards logged in. Both HOS reads page now — **this also fixes the dispatch board**, which showed those drivers without clocks.
  Polish, to read as the desk beside it: the house date filter (From/To, up to 31 days) replaces Today / Last 7 days, the desk's counts line ("Would text 6 · Held 4"), "Still idling" under a running stop, a Driver column, and no phone link in the card title (on a phone the title's link covers the card, so a tap on a stop rang the driver). Open: Q-IT10 (one stop across a short On), Q-IT11 (the first minute's wrong rows).
- 2026-12-01 — **Owner ruled Q-IT10 and Q-IT11 "as recommended".**
  - **Q-IT10 (b), built.** The measurement the ruling asked for was taken from Samsara's own history instead of waiting a week (`/fleet/vehicles/stats/history`, all 175 reporting trucks, last 24 h): 277 stops under the old rule, 94 of them one stop split by 259 short Ons (median 2.5 min, 90th percentile 4.3 min), and 32 that never reached 20 minutes in any one piece, so no driver would have been texted for them. An On under `IDLE_BLIP_MAX_MIN` (5) with the truck within 150 m now keeps the stop (`episodeStep` → `pause`): the minute is not judged or recorded, the stop keeps its first idle instant. A blip a minute saw is timed by Samsara's two instants; one no minute saw is bounded from the last minute that saw Idle on a live sample, shortened by `POSITION_FRESH_MS`, so it never joins an On that could have reached 5 minutes. `last_checked_at` now advances only on a live sample, which that bound needs.
  - **Q-IT11 (b) not carried out, and why.** Measured before deleting (production, read-only): the wrong rows were still being added while the fix waits for its release (early "second" texts 4 → 5 in an hour; "No driver" holds from the HOS cap every minute), so deleting a list now would not leave a clean week. And `idle_texts` refuses every DELETE by its own trigger (0677, the evidence rule): removing rows means switching off an append-only guard on production by hand. Instead **the Watch week (D-IT9) starts at the release that carries #2856**, and the review reads only rows decided after it; the earlier rows stay as the record of what the first version decided. They fall out of the tab's default Today view on their own.

- 2026-12-01 — **IT5, first merge: the switch and the send.** Settings › Notifications gets **Idle texts to drivers — Off / Watch / On** (`IdleTextsSwitch.vue`, `GET/PUT /api/idle/text-settings`, gated as that screen: `settings: manage` + `admin.settings.notifications`). Every change is audited (`settings.idle_texts_saved`, old and new mode). **On is refused (409) while the driver number is not set up on the server**, and the `TELNYX_DRIVERS_*` settings go on only once Telnyx approves the refiled verification (refiled 2026-12-01 18:58Z). So the switch cannot get ahead of the carriers' approval, and the card says why On is closed. On sends from the minute tick (`orchestration/idleTextsSend.ts`):
  - **The real consent** is checked (Watch's "as if agreed" rule applies to Watch only).
  - **The D-IT5 re-check:** seconds before the send, Samsara is asked live (`readVehicleNow`). An engine no longer idling, a truck gone, or a fix older than 2 min holds the stop as "Stopped before the text". A failed live read holds it as "No live data".
  - **One way out:** every text goes through the driver line's `send`, the same consent, STOP and hours checks as the office's training texts.
  - **Failures are recorded** as `failed` with the line's reason, and the stop is held "The text could not be sent". A failed kind is spent: it is never retried into a duplicate message.
  - Consent v2 and the terms section were already done by D-IT10's refile (`driver-texts-2026-12-01`).
  - Still to come in IT5: the `idling` follow-up category (migration, its own merge), then the call lines of D-IT12 (needs real sent texts to judge "the text did not work").
- 2026-12-01 — **Idling tab: the row carries the colour, not a badge** (the office's feedback on the release; then the owner: "the same colours as the badges, soft and see-through"). The decision badge is gone; the whole row wears its badge's colour at 60% (Would text blue, Texted green, Held orange, Idling plain), and red over any of them when the truck is still idling `IDLE_CALL_AFTER_TEXT_MIN` (30, D-IT12's mark, now a shared constant the call lines will read) after the first text that reached — or in Watch would have reached — the driver; a stop that ended never turns red. The decision stays in words; a red row says its reason; the counts line above the list is the key, each count a badge in its rows' colour. The tint is the shared table's (`rowTone`, contract §4.2), so a phone's card is coloured as the desk's row is.
