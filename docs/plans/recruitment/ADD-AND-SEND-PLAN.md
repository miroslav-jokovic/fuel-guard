# Add an applicant, then send only what they owe (2026-11-30)

Decision IDs `D-AS*`, owner questions `Q-AS*` (prefix unused elsewhere as of 2026-11-30). Measured against
`main` `ce55370fa`.

## 1. Goal

The owner (2026-11-30): *"Instead of immediately Invite Applicant, we should have 2 steps: Create applicant,
Invite applicant … sometimes we don't need the applicant to fill all things and all steps because some steps
are done here in office directly. Not all applicants are contacted and hired over standard process. We still
need tracking of the steps … but we need the option to select each step separately and send it."*

When this plan is done, each of these is true and a test pins it:

1. **Adding an applicant sends nothing.** "Add" puts them on the board; "Add and send now" opens the send choice.
2. **The office chooses what the link opens.** Part 1, permissions, document photos, the full application, packet
   signing, the handbook, orientation videos — any subset, and more can be added to the same link later.
3. **Every step can be done in the office instead**, by uploading its paper or recording the act. The upload IS
   the step's evidence, so the checklist turns it done by itself (no separate tick that could disagree).
4. **The link never asks for something already on file.** A step done in the office disappears from the link,
   live, without anybody re-sending.
5. **Reminders and "stopped" alerts follow only what was sent.**

## 2. Owner rulings (2026-11-30)

- **D-AS1 — two steps.** "Invite an applicant" becomes "Add applicant", with two buttons: **Add** and **Add and
  send now**. The duplicate check (Q-AX6) stays in front of both.
- **D-AS2 — permissions first, everything else separately.** The office may upload the signed paper permissions
  while adding the applicant; after that every other part can be sent on its own.
- **D-AS3 — a manual upload marks the step done.** Every step gets the upload the MVR, Clearinghouse, drug test,
  PSP, road test and paper permissions already have.
- **D-AS4 — who.** Anyone with the `recruitment` section can add, send and upload. The one exception is not a new
  rule: drug test and Clearinghouse records stay §382.401(a)-restricted (`canReadRestrictedKind`), unchanged.
- **D-AS5 — the medical card is an optional document.** A photo by the applicant in the wizard (as today, with
  "I don't have one yet") or an office upload. It is offered and tracked, never required. The owner: *"this will
  soon not be mandatory to have a physical medical card"* — the examiner's certificate is moving to electronic
  transmission to the state, so the proof becomes the driving record. See Q-AS1 for what this does to the hire gate.
- **D-AS6 — a paper application is a scan.** The office uploads the signed paper application; that marks
  "Application filled in" and "Application signed". Typing its facts in is NOT part of this plan — the owner
  wants to reach that through the digital application later.
- **D-AS7 — office-done removes the part from the link.** Derived live from the evidence, not stored.
- **D-AS8 — the default send is the full application**, which is exactly today's link.

## 3. What the code does today (measured)

| Fact | Where | Consequence for this plan |
|---|---|---|
| The drawer already makes TWO calls: `POST /api/roster/drivers` then `POST /application-invites` | `InviteApplicantDrawer.vue` | "Add" alone already works in the API |
| The link's screen is a `v-if` chain over the bundle's phase stamps | `ApplyPhaseRouter.vue`, `ApplyPage.vue`, `phasesOf` (`applicationIntake.ts:198`) | There is no notion of "parts requested"; every link walks the whole chain |
| `application_invitations` has no column saying what a link was sent for | migrations 0220…0608 | **Needs a migration** |
| One live invitation per driver is a convention (newest non-revoked), not an index | `applicationLink.ts:254`, `applicantChecklist.ts:112` | Adding parts = updating that row; "send again" already rotates it |
| A paper permission attaches to the newest live invitation, else `invitation_id = null` | `routes/authorizations.ts:160-172` | **Permissions uploaded before any invitation exists are invisible to a later link** — it would ask again |
| A paper permission never stamps `releases_completed_at` — only the applicant's e-sign RPC does | 0376 `record_driver_release` | **Existing defect:** all-paper permissions leave the stamp null forever; the nudge treats the link as "Part 1 stopped" and the checklist's `paperOnly` misreads it |
| The office can correct identity but cannot finish Part 1 — `complete_applicant_intake` is token-only | `applicantIntake.ts:201`, 0605 | **Needs an office completion path** |
| Medical card: Part 1 already accepts "I don't have one yet" (`medical_card_pending`) | 0605 | D-AS5 is already true on the link side |
| Handbook has no paper path; `handbook` is `CEREMONY_OWNED_KINDS`, paper intake refuses it | `complianceContract.ts:305`, `paperIntakeContract.ts:211` | **Needs a paper path** (owner-ruled exception, D-AS3) |
| `employment_application` is also `CEREMONY_OWNED_KINDS` (with `handbook`, `psp_report`, `road_test`) | `complianceContract.ts`, its test pins the four | The paper application upload is the same owner-ruled exception as the handbook; the pinning test changes on purpose, with D-AS3/D-AS6 cited |
| Orientation videos are attested only by the applicant's token route; `invitation_id`, `signer_name` NOT NULL, append-only | 0539, `orientationVideosApplicant.ts:186` | **Needs an office record** |
| `application_filled` reads `review_requested_at`/`approved_at`/`submitted_at`; `application_signed` counts packet marks | `hiringChecklist.ts:242,299` | A paper scan has nothing to stamp — **needs evidence of its own** |
| `live_orientation` is `listed: false`, never emitted (§14 D-OF3) | `hiringSteps.ts:262` | Out of scope; stays off the list |
| The nudge sweep folds on `consented_at`/`releases_completed_at`/`application_sent_at` and rotates `token_hash` | `applicationNudge.ts:113-205` | **Must read the requested parts**, or a photos-only link is nudged as a stalled Part 1 |
| A documents-only link already exists on its own token and end date | `applicationDocumentsLink.ts`, 0608 | Kept as is (it outlives the application, D from Q-AM19); the new "Document photos" part uses the MAIN link |

## 4. Design

### 4.1 The parts (D-AS9)

One catalogue in `packages/shared/src/applicationParts.ts`, read by the API, the link, the office and the nudge:

| Part | Opens on the link | Done when (existing evidence, read — never restated) |
|---|---|---|
| `part1` | Part 1 screens | `intake_completed_at` |
| `permissions` | the ceremony | every expected purpose has a live `driver_authorizations` row (any method) |
| `documents` | the photo list (`offeredCaptureSlots`) | never "done" — optional list; the part closes when the applicant presses Done |
| `application` | Part 2 form → sign-off | `application_filled` evidence (incl. paper, §4.4) |
| `packet` | packet signing | `application_signed` evidence (incl. paper) |
| `handbook` | handbook signing | `handbook` qualification record |
| `videos` | `/apply/:token/videos` | `orientation_videos` evidence |

The e-sign consent (7001(c)) always opens the link first, once — it is what makes any photo or signature lawful.

**Order and prerequisites stay the regulation's and the owner's** (`hiringSteps.ts` `requires`): the send panel
greys a part whose prerequisite is not done, with the reason (e.g. packet needs the office's approval). It never
reorders `HIRING_STEPS`.

### 4.2 Storage (D-AS10)

`application_invitations.requested_parts text[]` — **null = legacy/full** (every existing row keeps working
unchanged), `'{}'` = added but nothing sent yet. A CHECK limits values to the catalogue. Updated only through a
set-based RPC `add_invitation_parts(p_org, p_invitation, p_parts)` that unions the array (no upsert, no
partial-payload write).

**Add creates the invitation row** (with `requested_parts = '{}'` and no delivery), so permissions uploaded on
paper at creation attach to it — this closes the `invitation_id = null` gap above. Consequence: the
`invitation_sent` step must read "a part was sent" (`requested_parts` non-empty or null), not "a row exists".

### 4.3 The link honours the parts

`phasesOf` gains `requestedParts`; `ApplyPage.vue` adds `requested(part) && !done(part)` to each branch of the
chain. A part done in the office is skipped live (D-AS7). When every requested part is done the link shows a
"Nothing left — thank you" screen instead of the form.

### 4.4 Office uploads for the steps that lack one

| Step | New office act | Evidence it writes |
|---|---|---|
| Part 1 | "Done in the office": identity from the CDL in hand (existing `correctApplicantIdentity`) + CDL front/back + optional medical card upload → `complete_applicant_intake_by_office` | `intake_completed_at` + `intake_completed_by` |
| Application filled + signed | Upload the signed paper application | `documents` row (`employment_application`) + `paper_application_document_id` on the invitation |
| Handbook | Upload the signed paper handbook | `handbook` qualification record citing the scan, `recorded_by` |
| Orientation videos | "Watched in the office" | attestation row with `recorded_by` (office) instead of the applicant's name |
| Medical card | Upload (optional) | `application_captures`/`documents` as today's slot |
| Permissions (exists) | + stamp `releases_completed_at` when the last purpose lands | fixes the defect in §3 |

Every row is append-only evidence (`RETENTION_FORBIDDEN` tables unchanged); corrections are new rows.

### 4.5 Checklist says how

Each done step shows "On the link · date" or "Uploaded by <name> · date · view". Derived from the same rows.

## 5. Stages (each one PR; migrations split per `lint:migration-ordering`)

| Stage | What | Migration |
|---|---|---|
| **AS-0** | Paper permissions stamp `releases_completed_at` when complete; backfill rows already all-paper. Test: all-paper → stamp set, nudge skips, checklist `paperOnly` right | data-only fix in the next migration (backfill) |
| **AS-1** | Columns: `requested_parts`, `intake_completed_by`, `paper_application_document_id`, attestation `recorded_by` (+ CHECKs), RPCs `add_invitation_parts`, `complete_applicant_intake_by_office`. **No reader yet** | yes |
| **AS-2** | API: send with parts / add parts; bundle carries `requestedParts`; nudge folds on parts; `invitation_sent` reads parts; `applicationParts.ts` catalogue + tests | no |
| **AS-3** | Link honours parts (§4.3); `e2e-apply` specs: photos-only link, permissions-on-paper link, full link unchanged | no |
| **AS-4** | Office: "Add applicant" drawer (Add / Add and send now, optional paper permissions upload) + "Send to applicant" panel on the applicant page | no |
| **AS-5** | Office uploads (§4.4): Part 1, paper application, handbook, videos, medical card | no |
| **AS-6** | Checklist "how done" display; walk the whole flow on staging with a real link | no |

AS-1 merges alone; AS-2 waits for it to be on staging AND in a release before any reader ships to production
(`docs/MIGRATION-DISCIPLINE.md`).

## 6. Open questions (owner)

- **Q-AS1 — does the hire still refuse without a medical certificate?** `medical_certificate` is one of the six
  federal gates `HIRE_REFUSES_WITHOUT` reads, and Q-HM11 (does the registry check apply to a CDL holder) is still
  open. D-AS5 makes the card optional. Candidates: **(a)** the gate is satisfied by the driving record showing
  "medically certified" (the MVR is already a gate); (b) keep refusing until a card or registry check is on file;
  (c) warn, never refuse. **Recommendation: (a)** — it matches where the proof is moving, and keeps a real check
  in front of the hire. **RULED (a) by the owner, 2026-11-30 → D-AS11.**
- **Q-AS2 — when was a part SENT?** An applicant added at the desk and sent parts later has no column holding the
  send's time: the activity timeline says "Added to the applicant board" at creation (true in every case) and the
  checklist's "Invitation sent" is dated at creation, while the send itself is in the audit log
  (`compliance.application_parts_sent`). Candidates: (a) a `parts_sent_at` column, first-send only, in a later
  migration; (b) read the audit log in the timeline; (c) leave it. **Recommendation: (a)**, in AS-6 — the audit log
  is evidence, not a read model. **Owner approved (a), 2026-12-01** — 0679, AS-6.

- **Q-AS3 — does the office hand applicants the FCRA "Summary of Your Rights" on paper?** FCRA §604(b)(2)(B)
  requires it before any report is pulled. On the link it is Part 1's last screen; "Finish Part 1 at the desk"
  (AS-5) records it as given on paper (`fcra_summary_paper_at`, 0671) and `complete_applicant_intake_by_office`
  refuses without it (AS002). Candidates: (a) yes, today — build the desk path with a required "I handed them the
  Summary of Your Rights" box; (b) not today — the office starts handing it out (a printable blank in Recruitment →
  Templates) before the desk path is used; (c) the desk path shows the summary on screen for the applicant to read
  at the desk. **Recommendation: (b) then (a)** — the box must state a fact, so the paper has to exist first.
  **RULED (b) then (a) by the owner, 2026-11-30.**

- **Q-AS4 — who records the applicant's own Part 1 answers at the desk?** Found building the desk path
  (2026-11-30, after Q-AS3): `complete_applicant_intake_by_office` refuses without an `application_intakes` row
  (AS001), and the one writer of that row, `record_applicant_intake`, refuses until the applicant has answered
  §40.25(j) — "tested positive on, or refused, a DOT pre-employment test in the past two years" (AI009). An
  applicant added at the desk has no row. So "identity + CDL scans + a checkbox" (what §4.4 assumed) cannot
  finish Part 1: somebody has to record the applicant's own sworn answers (§40.25(j), the three DOT-testing
  questions, phone, address, licence list). Candidates: **(a)** the applicant fills Part 1 on THEIR link on an
  office tablet or computer at the desk — nothing new to build, the summary is shown on screen, every answer
  is theirs; **(b)** an office form that types the applicant's answers in from what they say or from the paper
  application, recorded as given at the desk by the office user (a new act, and the office is then the
  author of a sworn statement); (c) keep Part 1 link-only. **Recommendation: (a)** — it keeps the applicant the
  author of their own statements, which is what §40.25(j) asks for, and needs no new writer. The FCRA
  template (Q-AS3 (b)) still serves a desk where the link is opened on the office's device.
  **RULED (a) by the owner, 2026-12-01 → D-AS15.**

## 6a. Decisions taken while building

- **D-AS11 (owner, 2026-11-30, Q-AS1 (a)).** The `medical_certificate` federal gate is satisfied by a driving record
  showing the driver medically certified, as well as by a card or registry check. Built in AS-5 with the card upload,
  where the MVR's recorded result is read; until then the gate is unchanged.
- **D-AS12 (AS-2).** Only Part 1, the permissions and the document photos are sent through the new parts send
  (`FIRST_SEND_PARTS`). The form, packet signing and the orientation videos each already have an office act with
  rules of its own — the form stamps the questions the applicant is held to (0365), signing runs on its own
  72-hour token with the office-completes refusal (0369), the videos have their own page — and the handbook is
  signed on the packet's link (D-AW16). The Send panel (AS-4) calls those acts; re-implementing them inside one
  combined send would be a second copy of each rule. ⚠ AS-4 must not fire two acts that rotate the MAIN token in
  one press (the form and the videos both do), or the first email's link dies; it sequences them or sends one.
- **D-AS13 (AS-2).** "Send the link again" on an applicant who was only added is their FIRST send — every first part,
  in the carrier's invitation wording — never a rotation of a link nobody received.

- **D-AS14 (AS-5).** The signed paper application marks FOUR steps done, not two: "Application sent", "filled in",
  "Office approved it" and "Application signed". Approval is shown inside the "Application filled in" row (D-OF2), so
  a scan that left it open would hold that row open with no act able to close it (approval reads a digital form the
  applicant never filled in); "Application sent" left open would make the checklist's next action "Send the
  application" for an applicant whose application is already on file. Nothing else moves: the previous-employer
  investigation still waits for a typed history (a scan declares no employer the queue can count). One upload writes
  three rows, each read by its own reader: the `documents` scan, a `qualification_records.employment_application`
  with `detail.source = 'paper'` (the DQ file's §391.51(b)(1) item reads that kind, as it does the signed PDF's
  filing), and the invitation's `paper_application_*` (what the checklist and the link read, scoped to this hire).
  The office can still send the digital form afterwards; the link then is the application's again.
- **D-AS11, measured (AS-5).** A filed MVR does NOT hold "medically certified" today. `qualification_records.mvr`
  keeps a free-text `result` (≤ 200 characters, whatever the office typed); the AI check (`mvrCheck.ts`,
  `mvrReportContract.ts` `medicalCertificationStatus`) reads the status off the PDF but only as advice on the drawer —
  nothing it reads is stored. So the gate cannot be satisfied from what is on file; D-AS11 needs a structured fact
  on the MVR filing (the recruiter confirms "the record shows the driver medically certified", prefilled from the
  read when there is one), written into the record's `detail`, and the `medical_certificate` case reading it.
  **Built (AS-5d, owner approved 2026-11-30):** a tick on the MVR filing, "The record shows them medically certified, and
  not expired", prefilled by `mvrShowsMedicallyCertified` (a status read and no `medical_*` finding), stored as
  `detail.medically_certified: true` on an MVR only. The gate counts only an MVR on or after G-3's freshness floor.

- **D-AS15 (owner, 2026-12-01, Q-AS4 (a)).** Part 1 at the desk is the applicant filling Part 1 on THEIR link, on
  an office tablet or computer. Nothing is typed in by the office: §40.25(j) and the DOT-testing answers stay the
  applicant's own statements, and the FCRA summary is Part 1's own screen. The office sends Part 1 from "Send to
  applicant" and opens the link shown once with **Open it here**. This supersedes Q-AS3's (a) half: no "handed on
  paper" box is built, because the applicant reads the summary on screen. The printed template (Q-AS3 (b)) stays
  for an applicant who asks for a copy.
  ⚠ **Left in the schema, unused:** 0671's `complete_applicant_intake_by_office`, `intake_completed_by` and
  `application_intakes.fcra_summary_paper_at/_by` have no caller and no reader (only the `add-and-send` matrix).
  They are harmless (service-role only) and dropping them is a migration of its own; **recommendation:** drop them
  in one migration once a release has passed with D-AS15 in use, so a reversal of the ruling costs nothing.

## 7. Progress log

- 2026-11-30 — plan written from the owner's three answers; facts measured on `main` `ce55370fa`.
- 2026-11-30 — AS-0 merged (#2795): paper permissions close the link; 0670 repaired links already stuck. The
  `lint:table-writers` gate needs a new writer file registered AND the regenerated `supabase/schema.generated.sql`
  committed with any migration.
- 2026-11-30 — AS-1 merged (#2800): 0671, schema only. `APPLICATION_PARTS` moved to AS-2 because
  `lint:migration-ordering` refuses code that names a column in the merge adding it (it reads committed changes only,
  so it passes locally until you commit). Staging applied 0671 the same hour.
- 2026-11-30 — AS-2 built: parts on the invite (`[]` = Add only), `POST /application-invites/:id/parts`, send-again
  on an added link (D-AS13), reminders by part, "Invitation sent" only once something was sent, the bundle carries
  `requestedParts`. Owner ruled Q-AS1 (a).
- 2026-11-30 — AS-2 merged (#2807). AS-3 merged (#2813): the link opens only the requested parts, a photos screen
  and "That's everything for now" (`partsLink.ts`). AS-4 merged (#2815): the board drawer is "Add an applicant"
  (Add / Add and send now) and `SendPartsPanel.vue` sits on the Application card.
- 2026-11-30 — AS-5 started. Part 1 at the desk waits on the owner (does the office hand applicants the FCRA
  "Summary of Your Rights" on paper?). AS-5a: the signed paper application upload (D-AS14), on the Application card.
- 2026-11-30 — AS-5a merged (#2817): the signed paper application upload. AS-5b: "Done in the office" on the
  orientation videos drawer — an attestation row signed by the office user (`recorded_by`, `signer_name` = their name),
  so the checklist reads it as it reads the applicant's tick. The optional medical card (D-AS5) needed nothing: the
  applicant's Documents section already lets the recruitment section upload "Medical examiner's certificate".
- 2026-11-30 — AS-5b merged (#2821). AS-5c: the paper handbook — a `handbook` record citing the scan,
  `detail.source = 'paper'`, uploaded from the Handbook step while the driver has signed nothing on the link; refused
  once a handbook is signed on the link. The application and handbook uploads share `SignedPaperUpload.vue`. Left in AS-5:
  Part 1 at the desk (Q-AS3) and D-AS11 (a filed MVR stores no structured "medically certified" yet — see §6a).
- 2026-11-30 — AS-5c merged (#2822). Owner approved the proposals: D-AS11 as above (AS-5d), and Q-AS3 (b) then (a) —
  the FCRA summary as a printable template first, then Part 1 at the desk with the required "handed on paper" box.
- 2026-11-30 — Q-AS3 (b): "Summary of Your Rights Under the FCRA" is a printable template in Recruitment → Templates,
  drawn from `FCRA_SUMMARY` (the text the link serves) on request.
- 2026-12-01 — AS-5d merged (#2831), Q-AS3 (b) merged (#2833). Owner ruled Q-AS4 (a) → D-AS15 and approved Q-AS2 (a).
  AS-6 started: 0679 `parts_sent_at` (schema + backfill from the audit log's first send), then its writer and
  readers with **Open it here**, then the checklist's "how done" line.
- 2026-12-01 — 0679 merged (#2836). The writer and readers (#2839): "Invitation sent" and the timeline's "Was sent the
  application link" read `parts_sent_at`; **Open it here** sits beside "Copy the link" after a send (D-AS15). The
  write lives in `applicationLink.ts`, the table's registered writer (`lint:table-writers`).
- 2026-12-01 — §4.5 built: `hiringStepHow.ts` (shared) derives "On the link" / "In the office" / "Link and office"
  with the date for the six steps that can be done either way — Part 1, permissions (`method`), application
  filled and signed (the paper stamp), handbook (`detail.source`), videos (`recorded_by`). Done rows only.
  The applicant's checklist endpoint returns it as `how`; the board does not need it. **Not built:** the office
  user's NAME beside "In the office" (§4.5 said "Uploaded by <name>"); the audit log and each row's
  `recorded_by`/`created_by` hold it, and it is one `memberLabels` read away if the owner wants it.
  **Left in AS-6:** the staging walk with a real link.
- 2026-12-01 — §4.5 merged (#2843). Owner said proceed: the office user's NAME now follows "In the office · date"
  (from each row's own `recorded_by` / `created_by` / `paper_application_recorded_by`, named by `memberLabels` in
  the API, the id never sent on), and the board's button reads "Add an applicant" as D-AS1 ruled (it still said
  "Invite an applicant"; the drawer was already renamed).
- 2026-12-01 — **Staging walk BLOCKED.** Sign-in on staging (`staging.360.silvicominc.com`, since 11-17) stops at
  the emailed two-step code — "Sign-in codes can't be sent right now" — because staging's API has no mail
  provider key (`/silvicom/staging/api` holds `MAIL_*` but no `BREVO_API_KEY`, measured 11-27). Needs the owner to
  add the Brevo key to staging's Parameter Store and redeploy staging; then the walk is: Add → send Part 1 →
  Open it here → paper application upload → checklist dates and "how" lines → link skips office-done parts.
- **Cleanup, after the next release (D-AS15):** drop 0671's `complete_applicant_intake_by_office`,
  `intake_completed_by`, `application_intakes.fcra_summary_paper_at/_by` in one migration.
