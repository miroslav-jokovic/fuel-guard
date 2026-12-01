# Samsara Driver app training — screen-recorded lessons with tap-the-screen quizzes

Status: ANSWERED 2026-11-30 (§7a) — pilot L1 in production.
Builds on: `SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS-2026-11-24.md` (portal, texted link, D-TR1..19) and
`SEGMENT-QUIZ-2026-11-25.md` (segment stops, D-TR13..17). Nothing here replaces either; it adds one
lesson source (screen recordings) and one question kind (a tap on a screen).

## 1. The ask

The owner (2026-11-30): a set of training videos for the Samsara Driver app, where the quiz is not
only multiple choice — the driver taps on a simulated screen, so we test whether they can actually
do what they watched. Enterprise grade. The task list is the owner's document "Samsara Tasks"
(16 items, §3), and it includes vehicle selection.

## 2. What was measured on the tablet (2026-11-30)

Device: Galaxy Tab A9 (SM-X115, Android 16), USB, adb authorised. Samsara Driver app
`com.samsara.driver` **2643.100.533255**, signed in as the Orientation/Safety account
("Safety T.", trailer 530109 assigned, no vehicle, Off Duty).

| Question | Answer |
|---|---|
| Can the screen be recorded? | Yes — `adb screenrecord`, H.264, native resolution. Samsara sets no secure-window flag on the screens tried (Assignments, Home, Inbox, Routes, You, Duty status). |
| Can a tap target be read instead of drawn? | Yes — `uiautomator dump` gives every element's bounds, and Samsara ships **stable test ids** on them (`action-button-hos`, `action-button-assets`, `driver-assignments-page-select-shipping-id-row`, `global-floating-bottom-nav-tab-Inbox` …). A quiz target is the element's id + bounds at capture time. |
| Can the app be driven from the Mac? | Yes — `input tap` on an element's centre, found by its id (`tapid.sh`). A take is a script, so it can be re-shot identically when Samsara changes. |
| Orientation | The tablet rotates (Android 16 ignores app locks on ≥600 dp). The same session produced landscape and portrait screens. Every take must pin rotation (§7 Q-ST3). |
| Traps found | BACK on Samsara's Home leaves the app. Tapping **Status** opens the duty-status picker with a live **Save** — a stray tap there writes a legal ELD record (§4). |

## 3. The 16 tasks, as lessons

Grouped into six lessons so each film stays short (target 3–5 min, one stop per task, D-TR13 rules):

| Lesson | Tasks from the document | Recorded live, or simulated? |
|---|---|---|
| L1 Start of shift | Checking their name is on Samsara · Entering truck · Entering trailer · Entering BOL (Shipping ID) · Pin vehicle to the device | Live on a parked yard truck (Q-ST2) |
| L2 Duty statuses | Statuses · Logging out | Off/On/SB live on the training account; **Driving and auto-driving simulated** (needs a moving truck) |
| L3 Hours | Hours (clocks: drive, shift, cycle, break) | Live (read-only) |
| L4 Logs | Checking trailer and BOL on logs · Changing logs (edit) · Certifying logs | Live on the training account (Q-ST1) |
| L5 Roadside inspection | Sending logs to police — with and without the PIN | Inspection-mode screens live; **the final "send to FMCSA" step simulated, never sent** |
| L6 Trip | DVIR (truck and trailer) · Documents · Accepting the load · Navigation | DVIR up to the signature live, submit only as "no defects" on a test unit (Q-ST4); load needs a test route (Q-ST5) |

## 4. What a real tap does — the safety line for recording

Samsara on this account is production Samsara. Some taps are records, not demonstrations:

- **Duty status, log edits, certification** create or change ELD records for "Safety T." in the
  org's Samsara. Acceptable only if that account is a non-driving training account (Q-ST1); they
  will also appear in anything that reads Samsara HOS for every driver.
- **Vehicle selection** makes Safety T. the driver of that truck in Samsara. If the truck moves
  while assigned, its drive time is attributed to Safety T. Use a parked yard truck and unassign at
  the end of each take (Q-ST2).
- **DVIR with a defect** opens a real maintenance item. Takes submit "no defects" only, on a unit
  the shop agrees to (Q-ST4); the defect path is shown up to Submit and then simulated.
- **Send logs to FMCSA (eRODS)** is an outbound transfer to the government. Never performed; the
  last screen is a simulation built from the real confirm screen.

Rule for every take script: it may not tap an element whose id is on a deny-list (Save on duty
status, Submit on DVIR, Send on transfer) unless the take is explicitly marked as a live write.

## 5. Production method

1. **Capture** — a take script per lesson drives the app by element id, records with
   `screenrecord`, and at each step saves a clean screenshot + the UI dump (ids and bounds) + the
   tapped point. Rotation pinned, notifications silenced, the tablet's own status bar cropped.
2. **Edit** — `ffmpeg`: crop to the app, zoom toward the tapped element, a tap ring where the finger
   lands, burned-in step captions; English voice-over (Q-ST6) and Spanish captions/voice. Chapters
   come from the take script's step times, so they are derived, not typed.
3. **Quiz screens** — from the same take: the screenshot is the question, the tapped element's
   bounds are the right area. Nothing is drawn by hand.
4. **Publish** — through the existing training loader and Storage bucket (D-TR1), staging first.
   Screens of company Samsara data never go into the repo (it is public); they live with the films.
5. **Re-shoot on Samsara updates** — each lesson stores the Samsara app version it was shot on; a
   version change re-runs the take scripts, and a missing element id fails the take instead of
   producing a wrong quiz.

## 6. The new question kind — a tap on a screen

Today a question is multiple choice only (`trainingQuestionSchema.choices`, 2–5). Added:

- **Tap** — a screenshot, a prompt ("Add your trailer"), and one or more right areas as
  rectangles in image-relative coordinates (0–1), each padded to at least 48 dp so a correct
  finger is not refused for being a few pixels off.
- **Tap flow** — 2–5 tap steps in order; a right tap shows the next real screen, like using the
  app. A wrong tap ends the question (no reveal — D-TR15 still holds: the segment replays and the
  other version is asked).
- **Stored per answer**: the tapped point and time, so the office can see *where* a driver tapped,
  not only right/wrong.
- Cost: a migration (question kind + image + areas), the shared contract, the portal renderer
  (one `<img>` + hit test, works offline once loaded — images are tens of KB, D-TR4 holds), the
  office question editor showing the areas. Tap and multiple choice can mix in one stop.

## 7. Open questions (owner)

- **Q-ST1 — Is "Safety T." a training-only account?** It shows 34 uncertified logs and a harsh-brake
  review, so it has history. Recommendation: yes, keep it training-only and accept that status/log/
  certify takes write records on it; otherwise create a dedicated "Training Driver" in Samsara.
- **Q-ST2 — Which truck may the training account select?** A parked yard unit, unassigned at the
  end of each take. Recommendation: one named spare truck for all takes.
- **Q-ST3 — How are tablets mounted in the trucks: landscape or portrait?** The films and quiz
  screens should match what drivers see. Recommendation: landscape if mounted on the dash.
- **Q-ST4 — DVIR:** which truck and trailer may receive "no defects" DVIRs from takes, and does the
  shop want the defect path shown live (one real item opened and closed by them) or simulated?
  Recommendation: simulated after Submit.
- **Q-ST5 — Accepting the load:** do drivers receive loads as Samsara routes/dispatch? If yes,
  someone in dispatch creates one test route for Safety T. on the recording day.
- **Q-ST6 — Voice:** synthetic voice (consistent, re-recordable when Samsara changes) or a person
  from the office? Recommendation: synthetic, English + Spanish.
- **Q-ST7 — Who signs off the content?** Same as the safety films: a safety person reviews each
  lesson's steps and quiz before production.

## 7a. Owner's answers (2026-11-30)

- **D-ST1 (Q-ST1)** — "Safety T." is training-only. Takes may write status, log, certify and
  Shipping-ID records on it.
- **D-ST2 (Q-ST2)** — takes use truck **649**. Every take that selects it unselects it at the end,
  so no drive time from 649 can be attributed to the training account.
- **D-ST3 (Q-ST3)** — films and quiz screens are **portrait**. Takes pin rotation
  (`accelerometer_rotation 0`, `user_rotation 0`) and restore it afterwards.
- **D-ST4 (Q-ST4)** — DVIR policy changed: drivers file a DVIR **only when they have a defect to
  report**, no longer every day. L6's DVIR part therefore teaches "report a defect" (truck and
  trailer), not a daily inspection, and must not imply a daily duty. Submitting a defect opens a
  real maintenance item, so the take is live up to Submit and the confirmation is simulated (§4),
  unless the shop asks otherwise.
- **D-ST5 (Q-ST5)** — loads come through Samsara today, but the Silvicom 360 driver app replaces
  that in ~3 weeks (around 2026-12-21). A Samsara lesson on accepting loads would be obsolete about
  when it went live (production + owner review ≈ 1–2 weeks), so **"Accepting the load" is not
  produced**; load acceptance is taught in the Silvicom 360 app's own training. Navigation is
  produced only if drivers keep using Samsara navigation after the switch (Q-ST8).
- **D-ST6 (Q-ST6)** — narration on Higgsfield `seed_audio`, the same as the safety films: the
  Grady preset (`e2a2d2e6-…`, D-35 in Silvicom-360-Videos), `speech_rate -1`, 48 kHz WAV, 0.2
  credits a line. Spanish: Q-ST9.
- **D-ST7 (Q-ST7)** — the owner reviews each lesson's content before production.

New open questions:

- **Q-ST8** — after the switch to the Silvicom 360 app, do drivers still use Samsara for
  navigation? If not, Navigation goes the same way as loads.
- **Q-ST9** — Spanish: Spanish narration (a Spanish preset voice, auditioned before use), or
  English narration with Spanish captions? Recommendation: captions first, since they cost no
  credits and don't need a second voice review.

## 8. Order of work

1. Owner answers §7.
2. Pilot = **L1 Start of shift**: one film + 5 stops, at least one tap flow (select truck → pick
   unit → Done). Owner judges it on a phone.
3. Tap question kind built (migration, contract, portal, office) — two merges per
   `lint:migration-ordering`.
4. L2–L6 recorded, reviewed, published on staging, then production by the loader.

## 9. Progress log

**2026-11-30, first walk of L1 on the tablet (portrait).** Assets sheet → Vehicle → the list
(Suggested "Nearby" + Other Vehicles (78)) → 649 → **Confirm Vehicle Selection** ("Incorrect
vehicle selection will cause inaccurate driver logs") → Confirm. Samsara then raised a blocking
**"Unclaimed drive time"** prompt (649 has unassigned driving segments) with only "Review
Segments". It was not opened: claiming segments that are not the training account's would
falsify a log. After an app restart, Safety T.'s status read **D / Driving** — 649 was moving, so
Samsara put its driving on the training account. 649 was left with **Leave** (Select Vehicle →
the current vehicle → Leave) about four minutes later, and the status returned to Off Duty.

Consequences:
- **Record to correct:** a Driving segment of about 4 minutes (≈12:46–12:50 local, 2026-11-30) on
  "Safety T." that belongs to whoever was driving 649. An office user with HOS edit rights
  reassigns it in the Samsara dashboard. A driver-side edit is not the fix, and takes do not
  touch it.
- **D-ST2 amended:** a take may select a truck only after its live state is checked as parked
  (engine off, speed 0) right before the take. 649 was moving at 12:46, so it is not a training
  truck unless it is parked for the session (Q-ST10).
- **Lesson content found:** the confirm screen, the "Leave" button (how a driver comes off a
  truck) and the unclaimed-drive-time prompt ("claim only what is yours") are all L1 material.
  The prompt needs a simulated screen: on a live truck it comes with real segments.

- **Q-ST10** — which truck is parked and stays parked during recording sessions? Or can 649 be
  kept parked for one session?

**2026-11-30, owner's second answers.**
- **D-ST8 (Q-ST8)** — the Silvicom 360 app gets its own navigation, so **Navigation is not
  produced** for Samsara. With D-ST5, L6 becomes "Report a defect (DVIR) + Documents".
- **D-ST9 (Q-ST9)** — **English only**: no Spanish narration and no Spanish captions.
- **Q-ST10 → 649 again.** 649 was still driving at 12:53 (57 mph, engine on), so the vehicle
  steps of L1 wait until `tools/parked.mjs 649` passes. A watcher polls it. Everything in L1 that
  needs no vehicle is recorded first.

**2026-11-30, L1 screens mapped without a vehicle** (screens and dumps in
`~/Projects/Silvicom-360-Samsara-Training/scout/`, outside the repo):
- Home → **Assets** sheet (`action-button-assets`): Vehicle · Trailers / the trailer · Shipping IDs.
  With nothing attached, Home reads "Add vehicles, trailers, shipping IDs".
- **Trailer:** the × asks "Remove 530109? It's OK to remove a trailer if you are dropping it off."
  Select Trailer has Bobtail / no trailer · Deselect all trailers · Suggested · Other · Search →
  Continue. 530109 was removed and put back; the account is as it was.
- **Shipping ID:** a free-text page with suggestions ("12345") and Save. Not saved.
- **Pin vehicle to device:** Settings (gear) → "Pin vehicle to device", which reads "You don't
  have a vehicle selected" until a vehicle is on, so it waits for 649.
- **Vehicle:** list → Confirm Vehicle Selection (unit, make/model, "Incorrect vehicle selection will
  cause inaccurate driver logs") → Confirm; coming off is the vehicle row → **Leave**.
- **Samsara updates over the air:** the Play package is 2643.100.533255, but Settings shows
  2643.101.566665 a few minutes after an update. Freezing Play updates does not freeze the
  screens, so each take records the version Settings shows, and the quiz screens are re-checked
  against it before a lesson ships.

**2026-11-30, D-ST10 — the training truck is 683** (owner: "use a truck that is parked in the
shop"). Chosen from our data: FleetPal open work orders (70) joined to Samsara's live stats, keeping
trucks with speed 0, engine off, at the Melrose Park yard. 683 has been off since 2026-11-25 17:05Z,
has WO #5360 "abs and also pm service" open since 2026-09-23, and no driver assigned in the last 7
days. 821 (also parked, at the yard) was passed over because "New truck preparation" means the shop is
working on it now. Still binding: `tools/parked.mjs 683` passes right before each take, and every take
ends with **Leave**. If the ABS repair finishes, the shop may test-drive it, which is why a take never
leaves it selected. Selected 13:05–13:07 for mapping, with no unclaimed-drive-time prompt and the
status unchanged, then left. Pin screen mapped: "Lock this Device to Current Vehicle — … (683) for
all drivers who login on this device", a switch, left off.

**2026-11-30, L1 pilot built** (owner: "proceed as proposed and solve the open questions based on
analysis").
- **Open questions resolved:**
  - Wrong name on the home screen → sign out and sign in as yourself, and call the office if you
    can't. 49 CFR 395.8(e)(1): no false report of duty status.
  - Shipping ID → the BOL number, or the shipper's name and commodity. 49 CFR 395.8(d)(11). Our own
    logs for Nov 27–29 have one on only 47 of 96 driver-days, and the entries are mixed.
  - Pin → tablets follow the driver (D-DE1), so the lesson teaches turning the lock off before
    changing trucks.
- **Take** `takes/L1-20261130-132644` on 683: the parked check passed, segments 1–5 recorded, the lock
  was turned on and off, then **Leave**. The account ends Off Duty with no vehicle, trailer 530109,
  and Shipping ID 1234567 on the training log.
- **Film** `output/L1-start-of-shift-v1.mp4`: 2:47, 3.4 MB, 800×1226. Fira Sans titles in the
  safety-film palette, and an orange ring on each tapped element for 1 s before its tap. Ring boxes
  come from the take's UI dumps. Ring times come from measuring where the element's own area changes
  in the clip.
- **Narration:** 12 Grady lines (≈2.6 credits, plus 0.6 for retakes), each checked by transcribing it
  with whisper-large-v3-turbo.
- **Pilot page** `pilot/index.html`: the film pauses after each part; 15 questions (10 tap, 2 of them
  two-tap flows, 5 multiple choice); a miss replays the part and asks only what was missed; results
  show where each tap landed. 457 KB of question screens. Tested in WebKit at 390×844 (tap right,
  MC wrong, tap missed, replay from the part's start, re-ask) with no page errors.

Traps found (each is now handled in the tools):
- `screenrecord` writes frames only when the screen changes, so a cut must not be re-zeroed with
  `PTS-STARTPTS`.
- The Higgsfield CLI's printed URLs include the voice's preview clip, so the audio comes from the
  job's `result_url` (`tools/vo-line.sh`).
- Seed-audio can add a stray word at the start of a line ("and your tablet…").
- The Samsara button reads "Select 1 trailer", not "Continue", once a trailer is picked.

Next: the owner judges the pilot. Then the tap question kind (§6) is built into the portal — the
migration first, then the code (`lint:migration-ordering`) — and L1 is published on staging,
followed by L2–L4.

## 10. Same platform as the safety films, plus a practice Samsara (owner, 2026-11-30 evening)

The owner: "check training videos we already have … match flow and settings and everything else for
questions … same platform for distribution … this will be the second course, Samsara Course … maybe
create an interactive Samsara page where drivers in a practical exercise click on buttons and
simulate real work in Samsara? Analyze and let's see whether we can build this training like that."

### 10.1 What "the same platform" means, checked against the code

| Safety films today (rule, where it lives) | Samsara Course |
|---|---|
| A course is an ordered list of films; each opens when the one before is passed (`training/course.ts`, D-TR7) | Course "Samsara Course": L1 Start of shift → L2 Duty statuses → L3 Hours and logs → L4 Roadside, DVIR, documents |
| A segment = a chapter with questions; **3 points per segment** (`SEGMENT_POINTS`), all must be right (D-TR14) | Unchanged — L1's pilot already has 5 segments × 3 points |
| **2 versions per point** (`POINT_VERSIONS`); a miss replays the segment and asks the OTHER version, with no reveal (D-TR15) | **The pilot has one version per point.** L1 needs 15 more questions before it can be published (`publishBlockers` refuses otherwise) |
| The film carries on by itself, cannot be moved, resumes 3 s before where it stopped (D-TR20) | Unchanged — the pilot page's own player is replaced by the portal's |
| Texted link `/t/<token>`, office Send / Progress, Storage bucket, loader `scripts/training-load.mjs` reading a question bank document | The same. The loader reads a second bank (a Samsara bank document) the same way |
| Questions are multiple choice only (`trainingQuestionSchema.choices` 2–5) | Needs the **tap** kind (§6). Without it, 10 of L1's 15 questions cannot be loaded |

So the Samsara course reuses everything and adds two things: the tap question kind (§6) and, if
approved, the practice step below.

### 10.2 The practice step: a working Samsara the driver uses for real, but on fake data

**Why it can't be the real app.** On this account the real app writes legal records: duty status,
certification, the FMCSA transfer, a DVIR's defect, and drive time from a moving truck (measured:
the 649 incident, §9). Samsara has no sandbox mode. Practising in the real app therefore means
practising on real logs. A replica is the only safe place to make mistakes.

**What the driver gets.** After the film's last stop, a task card, for example: *"You're taking
truck 683 with trailer 530109, BOL 7781234. Start your shift."* Below it, a phone-sized Samsara that
works:
- every button that exists on that real screen responds and leads to the real next screen; Back works;
- the driver can wander: open Team, back out, take a wrong turn and correct it, as in real life;
- text fields take real typing with the phone's own keyboard;
- the replica remembers state: the chosen truck, trailers, Shipping IDs, duty status and lock, so
  the home screen shows what the driver did.

The exercise ends when the replica's state matches the task. Hours, logs and inspection lessons get
their own tasks: "change to On Duty and add a remark", "certify yesterday's log", "show the officer
your logs and send them" (the send ends in a simulated confirmation).

**How it is built: captured, not drawn.** The same adb tooling as the films:
1. **Crawl.** A script drives the real app on the tablet. On every screen it saves the screenshot
   and the UI dump (every element's id, label and bounds), taps each safe element, and records which
   screen it led to. The result is a screen graph: screens × elements → next screen.
2. **Write actions are never crawled.** Save on duty status, Certify, Send, Submit a defect, Review
   segments / claim: the crawler stops at them (deny-list by element id). Their result screens come
   from the controlled takes (683 parked, Leave at the end), or are simulated from the real
   confirmation screen.
3. **State variants.** The home and assets screens are captured in each state the tasks need (no
   truck / 683 / 683+trailer / with a Shipping ID). Typed text is drawn over the field in the app's
   own font.
4. **Version check.** Each graph records the Samsara version shown in Settings. Samsara updates
   over the air (§9), so a re-crawl diff names the screens that changed, and a lesson is not
   republished until its graph is current.

**Scoring (proposed, in the D-TR14/15 spirit):**
- **Pass** = the task's end state is reached with no critical error. Wrong-but-harmless taps
  (opening Team, backing out) are allowed and counted, not failed: real use has them too.
- **Critical errors fail at once:** confirming the wrong truck, claiming unclaimed drive time,
  setting a status the task didn't ask for, sending logs when the task said only "show". A fail
  replays the film segment that teaches that step, then gives the **other version of the task**
  (different truck, trailer and BOL numbers), with no reveal (D-TR15).
- Stored per attempt: every tap (screen, point, time). The office sees *where* a driver went wrong,
  not only that they did.

**Weak signal (D-TR4).** A screen is ~25–35 KB as JPEG. L1's practice is about 20 screens ≈ 0.6 MB,
fetched while the film plays, so the practice opens instantly at the end even with no signal. The
renderer is an image, absolutely placed hit areas and one text input: a few KB gzipped, well inside
`lint:training-page`'s 100 KB budget (today ~9 KB).

**Limits, stated up front.**
- Animations are not reproduced; a screen changes like a slide.
- Long lists scroll as one tall captured image.
- Live numbers (HOS clocks, dates) are frozen at capture.
- Nothing that needs a moving truck can be crawled (the Driving screen, auto-duty changes). Those
  screens are captured once during a controlled moment, or left out.
- The replica shows Samsara's screens to our own drivers behind a per-driver token. It is never a
  public page.

### 10.3 Cost and order

| Step | What | Size |
|---|---|---|
| P1 | Tap question kind: migration (question kind, image, areas), shared contract + pure hit test, portal renderer, office editor showing the areas, attempts storing the tap point | ~1 day, two merges (`lint:migration-ordering`) |
| P2 | L1 second versions (15 questions) + the Samsara bank document + loader support for tap questions | ~½ day + owner review |
| P3 | Crawler + screen-graph builder (in the videos workspace, outside the repo, like the take scripts) | ~1 day |
| P4 | Practice step in the platform: table for the practice (graph JSON + assets in the training bucket), pure scoring in `packages/shared/training/practice.ts`, portal renderer, office preview, attempt log; the lesson counts as passed only when film stops AND practice are passed | ~2–3 days, two merges |
| P5 | Practice content per lesson: L1 Start of shift, L2 status + remark, L3 certify / edit, L4 roadside show-and-send | ~½ day each |

P1–P2 publish L1 as a normal lesson (film + stops) without waiting for P3–P5. The practice is
added to the lesson when P4 lands.

### 10.4 Open questions

- **Q-ST11 — Where does the practice go?** (a) After the film's last stop, required to pass the
  lesson; (b) instead of the tap questions; (c) a separate lesson at the end of the course.
  Recommendation (a): the stops check that the driver followed the film; the practice checks that
  they can do it alone.
- **Q-ST12 — The fail rule.** Recommendation as in 10.2: only critical errors fail; harmless wrong
  taps are counted, not failed; a fail replays the segment and gives the other task version.
- **Q-ST13 — Help inside the practice?** Recommendation: none beyond a "Start over" button, the
  same "no reveal" as D-TR15; the office sees the tap log.
- **Q-ST14 — Samsara pronunciation.** `output/SAMSARA-PRONUNCIATION-CHOICES.mp3` has four
  spellings, each after a count of beeps (1–4). v2 used option 2 ("Sum-sar-uh") until the owner
  picks one.

## 11. Build plan — the Samsara Course with tap questions and a practice Samsara (owner, 2026-11-30: "plan this flow and replica and build it to be really good and enterprise grade")

Owner's go covers §10's recommendations. **D-ST11:** the practice comes after the film's last stop and
is required to pass the lesson. **D-ST12:** only critical errors fail. **D-ST13:** no help beyond Start
over. Q-ST14 (pronunciation) is still open; option 2 is used until the owner picks.

### 11.1 One engine, two uses

A tap question and a practice are the same thing at two sizes: screens, hit areas on them, and
what each tap does. Building them as one engine means one renderer, one hit test, one tap log and one
set of tests, instead of two systems that drift apart.

- **Screen** — an image (captured, cropped to the app), its size, and its elements. An element is
  `{ id, box: [x1,y1,x2,y2] }` in screen pixels, read from the UI dump, plus what tapping it does:
  `go: <screen>`, `set: { key: value }`, `input: <field>`, `critical: "<reason>"`, or nothing.
- **Tap question** (`kind: 'tap'` on `training_questions`) — 1–5 steps, each `{ screen, target }`.
  A tap on the target goes to the next step; any other tap is a miss. It is scored and versioned
  exactly like a choice question (point, two versions, D-TR14/15).
- **Practice** (`training_practices`) — a whole screen graph plus **task versions**: each version
  is a start state, the text the driver reads ("You're taking truck 683 with trailer 530109…"), the
  goal state, and any per-version overrides (which truck row is right). Two or more versions are
  required, so a retry is a different task (D-TR15).
- **State** — a flat map (`vehicle`, `trailers`, `shippingIds`, `status`, `lock`, `screen`). A
  screen can have variants keyed by state ("home with 683", "home with nothing"), chosen by the
  engine. Typed text lives in state and is drawn over its field.
- **Pure engine** `packages/shared/src/training/sim.ts`: `step(def, state, tap) → { state, event }`
  where `event` is `none | move | input | critical | goal`. It has no DOM, clock or randomness, so
  the API re-runs a submitted tap log and decides pass or fail itself. **The page never tells the
  server it passed; the server replays the taps.**

### 11.2 Data model (one migration, merge 1)

- `training_questions`: `kind text not null default 'choice'` (`choice | tap`) and `steps jsonb`.
  The shape check becomes per kind: a choice question keeps 2–5 choices and an answer; a tap question
  has no choices or answer and 1–5 steps. `answer` loses NOT NULL. Existing rows are all `choice`
  and unchanged.
- `training_attempts.taps jsonb`: per question, the taps given (`[{s, x, y, ms}]`), so the office sees
  where a driver tapped. It is frozen with the attempt (the existing attempt guard).
- `training_practices` (new): `org_id, version_id, after_chapter, graph jsonb, tasks jsonb,
  source_app_version text, assets_prefix text`. It is frozen once its version is published (the same
  guard pattern as questions, TR010), and a version cannot be published with fewer than two tasks.
- `training_practice_runs` (new): `org_id, assignment_id, practice_id, task_no, started_at, taps jsonb,
  outcome (passed | failed), critical text, finished_at`. Append-only: a run can only be finished
  once, and never deleted (evidence, like attempts).
- RLS on every new table, with no client policies (the API uses the service role and org-filters every
  query). Screens go in the private `training-media` bucket under
  `<org>/<lesson>/<version>/sim/<sha256>.jpg`, served by signed URL like the films.

### 11.3 Authoring pipeline (outside the repo, in the videos workspace)

1. **Crawl** (`tools/crawl.mjs`). It drives the tablet, and at each screen saves the screenshot,
   the UI dump and the Samsara version from Settings. It taps each safe element in turn, records the
   edge (element → next screen), and returns with the in-app back arrow. A deny-list of write elements
   (Save on duty status, Certify, Send, Submit, Review Segments, Confirm on a vehicle not cleared by
   `parked.mjs`) is never tapped. The same screen is recognised by its element-id set, not its pixels,
   so a clock change is not a new screen.
2. **Compose** (`tools/compose-practice.mjs`). It turns the crawl and a short task file (start state,
   goal, critical elements, two or more task versions) into `graph` + `tasks` JSON and the images
   (JPEG q80, ≈30 KB each). Unreachable screens and dangling edges are build errors.
3. **Verify.** A headless run plays every task's correct path and its listed critical paths through
   the pure engine. The pack ships only if each one ends where it should.
4. **Load.** `scripts/training-load.mjs` gains `--practice <pack>` and uses the same office API as the
   page, so every check runs.

### 11.4 Driver's page (portal `/t/<token>`)

- After the last stop, a task card and the replica: one `<img>`, absolutely placed hit areas, and one
  native `<input>` over a field when it is tapped, so the phone's keyboard appears.
- Hit areas are padded to ≥ 44 CSS px. A tap on a dead spot does nothing, as in the real app. Back
  works where the real app has a back arrow.
- No reveal (D-TR15): after a critical error the page shows one sentence on what went wrong, replays
  the segment that teaches it, then serves the other task version.
- Weak signal (D-TR4): the practice's images are prefetched while the film plays, so the practice
  works offline once loaded. The tap log is kept in the page's outbox and sent with keepalive, like
  progress.
- Budget: the renderer and engine add ≤ 6 KB gzipped to the 100 KB `lint:training-page` budget.
- Accessibility: every element carries the label from the dump (`content-desc`/`text`), so a screen
  reader can name the buttons. Input is plain HTML with a label.

### 11.5 Office (Safety › Training)

- The question editor shows a tap question as its screen with the right area drawn, read-only. Tap
  questions come only from the loader (they are made from a take, not by hand).
- The practice preview plays each task version, with critical elements outlined.
- Progress: per driver, practice runs with the outcome, the critical reason, and the tap path drawn
  on the screens (where a driver went wrong).

### 11.6 Gate before production — permission to show Samsara's screens

The replica and the films show Samsara's own app screens to our drivers. Training our own drivers on
software we license is the ordinary purpose of such material, but the screens are Samsara's work and
their customer terms decide what we may reproduce. **Q-ST15:** the owner (or the Samsara account
manager) confirms that captured Driver-app screens may be used in our internal, login-gated driver
training. Until then, packs load on **staging only**. The loader refuses `--practice` with
`--target production` without `--samsara-ok`. The screens are never public: each asset is behind a
per-driver signed URL, and nothing goes in the repo (it is public).

### 11.7 Slices and merges

| # | Merge | Contents | Gates |
|---|---|---|---|
| S1 | migration | 0674-or-next: `kind`/`steps`, `taps`, `training_practices`, `training_practice_runs`, guards, RLS | `lint:migrations`, `check-rls`, `supabase/tests/training.test.mjs` grows TR040–TR049 |
| S2 | code | `sim.ts` engine + tests; contract (`trainingQuestionSchema` union, practice schemas); API: questions read `kind`/`steps`, attempts score tap answers by replay, practice routes (serve task, submit taps → server replay); signed URLs for screens | api + shared unit tests, `expectOrgScoped` on every new query |
| S3 | code | Portal: tap question renderer, practice step, prefetch, outbox; office: tap preview, practice preview, progress view | `lint:training-page`, web tests, `e2e:apply` spec: a tap question and a practice (correct and critical paths) against the stub API |
| S4 | tools (workspace) | crawl, compose, verify; L1 pack: 30 questions (15 + 15 second versions), the 683 practice with 2 tasks | Owner reviews the questions |
| S5 | content | Staging load of the Samsara Course L1 → owner walk on a phone → L2–L4 the same way | Q-ST15 before production |

Each merge is shippable on its own: S1 adds nothing anyone reads, S2 serves tap questions and
practices to a page that does not show them yet, and S3 turns them on.

### 2026-12-01 — Q-ST14 ruled; S2 + S3 merged

- **D-ST14 (Q-ST14)** — the owner chose **option 3**, so the narration says the brand as
  "Sam-sahra". The four options in `output/SAMSARA-PRONUNCIATION-CHOICES.mp3` were 1 "Samsara",
  2 "Sum-sar-uh", 3 "Sam-sahra", 4 "Samm-sarah" (read back from the Higgsfield job prompts of
  2026-11-30). The current L1 film (v2, built 2026-11-30 16:06) already has lines 01 and 06 in
  option 3, so it is not re-narrated. Every later lesson runs `tools/vo-v3.py "Sam-sahra"`.
- **S2b + S3 merged (#2838)** — driver links can ask tap questions and run the practice step, and
  the server replays the taps. It's code only: no Samsara pack is loaded yet.
- Drafted for the owner's review (D-ST7), in the videos workspace, not the repo: the L2 script
  (statuses and signing out; Driving is simulated and never recorded on a moving truck) and the 15
  B versions of L1's questions. The L2 take waits on the tablet being connected over USB.
