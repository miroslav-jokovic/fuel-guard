# Truck and trailer records: one source of truth, full history, live dates. Plan (2026-12-01), **RULED 2026-12-01 — building, interleaved with UNIT-PAPER-INTAKE-PLAN (Q-UPI7 (a))**

Owner's ask, 2026-12-01: *"Based on the truck and trailer list, our collectors have all documents for each
truck and trailer collected, and this is the main source of truth; on top of it we build the alerts and
notifications harness. When an annual or IRP is replaced by a newer one we display the latest, but we can
see the older ones, latest first. And dates update in real time."*

Trigger: the owner found that an annual inspection made in 360 and the annual papers pulled from McLeod
"live in two worlds" — the Annual inspections page does not show the pulled papers, and the owner could not
tell whether a new 360 inspection reaches the truck's file. §1 measures what is true.

This plan continues [UNIT-FILES-PLAN](UNIT-FILES-PLAN.md): it finishes Q-UF13 (b) (the reader proposes dates
for the imported papers, a person accepts them) and the never-built UF7b3/UF7c, and adds the three things
that plan did not cover — history order, one date reader, and alerts that react to a filing.

---

## 1. What exists, measured (production, read-only, 2026-12-01)

### 1.1 The three layers already exist — the middle one is mostly empty

| Layer | Table | What it is |
|---|---|---|
| Paper | `documents` (append-only, evidence) | the PDF or scan |
| Record | `certifications` (append-only, evidence, supersede chain since 0127) | kind, issued, expires, which paper proves it, who filed it |
| Views | Files column, unit file, Shop worklist, Annual inspections page, dispatch board chip, Ask 360, equipment alerts (UF6) | read the record — or, today, a date column on the unit row |

Papers vs. records on trucks and trailers:

| Paper kind | Papers | Units with a paper | Of those, units with a record |
|---|---|---|---|
| Truck annual inspection | 298 (130 from 360, 168 imported) | 243 | 122 — only the 360 ones |
| Trailer annual inspection | 293 (79 from 360, 214 imported) | 234 | 74 — only the 360 ones |
| Truck IRP cab card | 726 | 206 | **0** |
| Truck registration | 15 | 15 | **0** |
| Trailer registration | 234 | 220 | **0** |

The 1,359 imported papers came from McLeod's comments (UNIT-FILES-PLAN, run 2026-10-20). That import wrote
papers only, deliberately: Q-UF2 ruled that no date is written without a person accepting it, and Q-UF13 (b)
(answered 2026-10-21) said the `compliance_paper` reader (UF7b2, 0508) would propose dates for a person to
accept on a UF7c review page. UF7b3 (wiring) and UF7c (review page) were never built. **That unbuilt step is
the disconnection the owner saw.** Samsara holds no unit papers at all: `samsara_documents` is 10,718
driver submissions (BOLs, calls, PODs).

### 1.2 360 → truck file works

`maintenance/inspections/finalize.ts` files the PDF (`documents`, kind `annual_inspection`), writes the
certification, and projects the expiry onto `vehicles`/`trailers.dot_annual_inspection_expires_at`, claiming
the column (`dot_annual_inspection_source = 'inspection'`, 0286) so the McLeod sweep cannot overwrite it.
Measured: 209 finalized inspections, 209 with their paper; the unit's date equals its newest 360 inspection
for 194 of 195 units. Drafts write nothing until finalized.

### 1.3 Papers → Annual inspections page does not exist

`inspections/inspectionList.ts` reads `vehicle_inspections` only, so the page lists the 121 trucks and 74
trailers inspected in 360. **86 active trucks and 160 active trailers have never been inspected in 360** and
are absent, though 96 units inspected in 360 also carry an older imported paper.

### 1.4 A date lives in two places

The unit row carries `dot_annual_inspection_expires_at` and `registration_expires_at`. Their authors:
the McLeod sweep (`mcleod/rosterFields.ts`, from McLeod's typed inspection and registration dates) and the
360 finalize (annual only). For the 246 never-inspected units the annual date is McLeod's typed field, which
nothing compares with the paper. Readers of these columns (outside tests), every one of which this plan
moves to one reader (UR4):

- API: `evidence/unitFiles.ts`, `roster/equipmentInspection.ts` (`listAnnualInspectionExpiries` → Shop
  "Annual inspection due", `annualDisagreements`, Ask 360 `annual_inspections_due`), `roster/fleetIdentityReads.ts`
  (dispatch board chip), `roster/unitShopFacts.ts`, `roster/unitFileFacts.ts`, `fleetpal/projectPmDue.ts`
- Shared: `fleet.ts`, `fleetChecks.ts`, `maintenanceDue.ts`, `unitShopContract.ts`, `equipmentFileCatalogue.ts` (`unitDateColumn`)
- Web: `useVehicles.ts`, `useTrailers.ts`, `VehiclesPage.vue`, `TrailersPage.vue`

`buildUnitFile` already prefers a certification over the column; the column is its fallback ("Date only,
no paper"). Every other reader reads the column alone.

### 1.5 History is stored, but shown out of place and ordered by entry

- `insert_certification` (0127) makes **the row entered last** current and supersedes whatever was current
  before it, whatever its dates. Backfilling a 2025 McLeod annual onto a truck inspected in 360 in 2026 would
  make the 2025 paper current and turn the truck overdue. **This has to change before any backfill (UR1).**
- `components/files/CertificationHistory.vue` lists superseded records in one collapsed card at the bottom of
  the unit file, not under the item they belong to, and does not show papers that have no record.
- The papers themselves carry history already: 726 IRP cab cards on 206 trucks is ~3.5 per truck.

### 1.6 Alerts run on a timer

Equipment alerts (UF6) are computed in `evidence/dqAlertScheduler.ts` every ~6 hours from `getUnitFiles`. A
paper filed at 09:00 clears its alert in the afternoon, not at 09:00.

### 1.7 Pieces this plan reuses rather than rebuilds

- `compliance_paper` reader profile (`packages/shared/src/compliancePaperContract.ts`, UF7b2): reads kind,
  issued date, expiry, unit numbers, VINs, plates from any of these papers.
- `file_intake_items` (0505): proposal rows with proposed subject, kind, issued and expiry dates, decision,
  and the filed document and certification ids.
- Driver paper intake (DRIVER-PAPER-INTAKE-PLAN PI4/PI5: `DriverPaperIntakePage.vue`,
  `evidence/intake/paperIntakeFiling.ts`): the review-and-file flow, built for drivers only.

---

## 2. Decisions this plan takes (reversible on the owner's review)

- **D-UR1 — The record is the source of truth; the paper is its proof.** Alerts and lists read records
  (`certifications`), never PDFs and never a copied date. No new truth table: `certifications` is it.
- **D-UR2 — Every collector that files a dated paper also produces its record.** Either it writes the
  record (the 360 finalize does, because 360 made the paper), or it leaves a proposal a person accepts (McLeod
  import, office upload, any future collector). Q-UF2 stands: a date read by a machine is never written
  without a person accepting it.
- **D-UR3 — The newest by date is current, whatever order things were entered in.** Ordered by
  `effective_from`, then `issued_at`; on a tie, the later entry wins (today's behaviour). An older paper filed
  late goes straight into history. This applies to every subject, drivers included — a late-filed old
  medical card has the same problem.
- **D-UR4 — The unit-row date columns become McLeod's claim, not the answer.** One reader resolves each unit's
  date: the current record if there is one; otherwise McLeod's date, labelled *"From McLeod, not checked
  against a paper"*. When both exist and differ, the record wins and the difference is listed (D-UR8). The 360
  projection and its claim (`recordEquipmentInspectionExpiry`, `dot_annual_inspection_source`) are retired
  once no reader needs them (UR8); the columns stay, as McLeod's claim.
- **D-UR5 — History is shown on each item, newest first.** Opening "Annual inspection" on a truck shows the
  current record on top, then every older record, then any paper of that kind with no record yet ("Paper on
  file, not confirmed"), each with its paper. The bottom-of-page history card goes away.
- **D-UR6 — "Real time" means the date lives in one place and every screen reads it.** Filing or confirming a
  record refreshes the page that did it without a reload, and the unit's alerts are re-checked at the moment
  of filing, not at the next 6-hour run. No new polling and no websockets: other users see the change on
  their next load or refetch.
- **D-UR7 — The Annual inspections page lists every unit's annual records**, 360 reports and confirmed
  papers alike, marked by source ("Done in 360" / "Paper"), with a filter for units that have no record.
- **D-UR8 — A McLeod date that disagrees with the record is listed for the shop manager**, beside the
  existing FleetPal disagreement list (`annualDisagreements.ts`), for annual inspection and registration.

---

## 3. What the user sees

- **Truck / trailer file:** each line (Annual inspection, Registration, …) shows the current record and its
  paper. Click the line: the history opens under it, newest first. Lines whose date comes only from McLeod
  say so.
- **Vehicles / Trailers lists:** the annual and registration cells show the same date as the file, with a
  small "McLeod" mark when no paper backs it.
- **Unit papers to check** (new page, Equipment section): every imported paper the reader proposed a kind
  and dates for, grouped "Reader and McLeod agree" / "Disagree" / "Could not read". Accept one, accept all
  agreements at once (Q-UR1), or correct and accept. Accepting writes the record.
- **Annual inspections page:** every truck and trailer, newest annual first, source column, "no record"
  filter.
- **Shop → disagreements:** "McLeod says X, the paper says Y" next to the FleetPal list.

---

## 4. Steps (each one merge, in order)

**UR0 — Newest by date wins (migration).** Next-numbered migration replacing `insert_certification`'s body,
same signature (no code change, so no deploy-window ordering): if the current row's `effective_from`
(then `issued_at`) is later than the new row's, insert the new row already superseded
(`superseded_by` = the current row, `superseded_at = now()`) and leave the current row alone; otherwise
today's behaviour. Matrix `supabase/tests/certification-order.test.mjs`: newer after older, older after
newer, equal dates, driver and unit subjects, retry with the same id. *Done when* the matrix prints
`RESULT` and an out-of-order insert leaves the newer row current.

**UR1 — Propose records for the imported papers (script + API).** `pnpm --filter @silvicom/api
unit-papers:propose -- --org <uuid> [--apply]` (dry run default, prints the paper and page count first). For
every original unit paper of a dated kind (`annual_inspection`, `registration`, `irp`) that no current or
superseded certification cites, run the `compliance_paper` reader and write one `file_intake_items` row:
scope = the unit, `filed_document_id` = the paper, proposed kind and dates, plus McLeod's date for the
comparison. Idempotent by document id. *Prerequisite:* 0505's decision constraint must allow a `pending`
row that already names its document; if it does not, UR1 starts with a migration relaxing it for unit
scope. *Done when* a dry run on production lists ~1,359 papers and `--apply` on staging writes one row each.

**UR2 — Unit papers to check (web + API).** Reuse the driver intake filing path for units:
`paperIntakeFiling.ts` accepts tractor/trailer scope and files a certification through
`insertCertification` (UR0 orders it). Page under Equipment, visible to holders of `equipment` manage
(Q-UR3), derived from the permissions matrix. Bulk accept for the agreeing group (Q-UR1). *Done when* the
office can clear the agreeing group in one action on staging and the unit file shows the records.

**UR3 — The rule for every collector (API + gate).** One evidence-module helper files a dated unit paper and
either writes the record or leaves a proposal; the McLeod import script and the office upload drawer move
onto it. A unit test enumerates every `documents` insert site for unit subjects and fails when one bypasses
the helper; if that cannot be expressed as a test, it becomes a `lint:*` gate added to `ci.yml`'s `gates` job
in the same PR. *Done when* a new paper from any path appears as a record or a proposal, never as neither.

**UR4 — One reader for unit dates (API + shared + web).** `evidence` exposes `currentUnitDates(org,
subjectType)` → per unit `{ annual, registration }`, each `{ date, source: 'record' | 'mcleod', certificationId,
documentId }`. Every reader in §1.4 moves to it; the Vehicles and Trailers cells show the source mark.
`buildUnitFile` keeps its own resolution, fed the same inputs, and a parity test pins that the list cell and
the file agree. *Done when* no file outside `mcleod/` and the reader itself selects the two columns.

**UR5 — History on each item (web).** `RequirementDrawer` shows the item's history: current record, older
records (`includeHistory`), then papers of the item's kinds with no record, newest first by `effective_from`
or paper date. `CertificationHistory.vue` is removed from the unit file. *Done when* an IRP line on a truck
with four cab cards lists four, newest on top.

**UR6 — Annual inspections page over records (API + web).** The list reads current and superseded
`annual_inspection` certifications for all in-service units, joined to their `vehicle_inspections` report
when one exists (source "Done in 360"), else "Paper"; units with none appear under the "no record" filter.
Draft 360 inspections keep their own section. *Done when* the page counts every active unit.

**UR7 — Alerts react to a filing (API + web).** Filing or accepting a unit record enqueues a one-unit alert
re-check on the worker queue (no new scheduler; `docs/WORKER-DEPLOYMENT.md`), reusing UF6's dedupe keys so the
6-hour run stays the safety net. The web invalidates the unit file, the unit lists and the due lists after a
filing. *Done when* filing an annual clears the unit's "expiring" alert within a minute on staging.

**UR8 — Retire the copy, list disagreements (API).** Remove `recordEquipmentInspectionExpiry`'s projection
and claim from `finalize.ts`, the release half in `deleteRecord.ts`, and `rosterIngest`'s
`inspectionOwned` skip, so the McLeod sweep writes its claim freely. Extend the disagreement list with
"record vs McLeod" for annual and registration (D-UR8). `dot_annual_inspection_source` is dropped one release
after its last reader is gone, per MIGRATION-DISCIPLINE. *Done when* no API path writes a unit date column
except the McLeod sweep.

---

## 5. Questions (owner) — Q-UR1–Q-UR4 ANSWERED 2026-12-01; Q-UR5 open

- **Q-UR1 — Accept the ~1,359 imported papers one by one, or in bulk where the reader and McLeod agree?** **Answered: the recommendation, owner 2026-12-01 ("as recommended").**
  (a) one by one; (b) one "accept all that agree" action, a person still deciding, disagreements and
  unreadable papers one by one. *Recommendation:* (b). It keeps Q-UF2's rule (a person accepts every date) at
  a cost of minutes rather than days.
- **Q-UR2 — While a paper waits for review, which date drives alerts?** **Answered: the recommendation, owner 2026-12-01 ("as recommended").** (a) McLeod's typed date, marked
  "from McLeod"; (b) none — the unit reads "date not recorded" and alerts on that. *Recommendation:* (a): an
  alarm never disappears because a review is pending, and the mark keeps it honest.
- **Q-UR3 — Who reviews and accepts unit papers?** **Answered: the recommendation, owner 2026-12-01 ("as recommended").** (a) holders of `equipment` manage (the shop manager and
  whoever else the matrix grants); (b) the office (`roster`). *Recommendation:* (a) — the people equipment
  alerts already go to, read from the permissions matrix rather than a new role list.
- **Q-UR4 — Annual inspections page: one list or two tabs?** **Answered: the recommendation, owner 2026-12-01 ("as recommended").** (a) one list with a source column; (b) "Done in
  360" and "Papers" tabs. *Recommendation:* (a): the question the page answers is "is this truck covered",
  not "who inspected it".
- **Q-UR5 — May the "Older papers" group be accepted in bulk too?** Found prototyping UR2 (§7): McLeod knows
  only a unit's LATEST date, so an older paper can never "agree" and Q-UR1's ruling leaves every one to a
  person — likely the largest group (726 IRP cab cards on 206 trucks is ~3.5 a truck). They change no current
  date (0685 files them straight into history). *Candidates:* (a) one at a time, as Q-UR1 rules; (b) "Accept
  all older papers as read" where the reader found both dates. *Recommendation:* (b), once the agreeing group
  has shown the reader's dates hold — D-UF8's `changed` rate on accepted rows is the measurement.

---

## 6. What this plan is not

- Not a change to how a 360 annual inspection is made, signed or rendered.
- Not writing dates back into McLeod. McLeod stays read-only; its date becomes a cross-check.
- Not new paper kinds. Insurance, IFTA, permits, titles and leases already use records; they gain the
  history view (UR5) and the reaction to filing (UR7) for free.
- Not Samsara: it holds no unit papers.

---

## 7. Progress log

- 2026-12-01 — Plan written after the owner's question; measurements in §1 taken read-only on production
  the same day. Nothing built.
- 2026-12-01 — UNIT-PAPER-INTAKE-PLAN ruled (all recommendations). Through it Q-UR3 (a) is ruled (its Q-UPI4 (a)
  is the same answer) and the step order interleaves both plans (Q-UPI7 (a)). Q-UR1, Q-UR2, Q-UR4 stay open.
- 2026-12-01 — **UR0 built** (migration 0685). `insert_certification` keeps its signature; an older paper filed
  late is inserted already superseded by the current row. "Older" is decided by paper date (`issued_at`, else an
  `effective_from` somebody gave), then expiry, then entry order. Deviation from §4's wording ("by
  `effective_from`, then `issued_at`"): `effective_from` defaults to the entry day and almost no caller sets it,
  so ordering by it first would have kept "entered last wins"; an `effective_from` equal to the row's entry
  day therefore counts as no date. Paper date before expiry so a failed annual (expires the day it was done)
  still replaces the pass before it. Found by the matrix: the entry day must be read in the session's time
  zone, as `current_date` is, or a row entered on a Chicago evening looks dated. 19 cases.
- 2026-12-01 — **Owner ruled Q-UR1–Q-UR4 "as recommended"** (in the chat that wrote this plan; the UNIT-PAPER-INTAKE
  entry above predates it). Q-UR5 opened.
- 2026-12-01 — **UR1 + UR2 prototyped, not merged:** branch `claude/unit-records-ur1` (commit 293e3cce8), built
  before UNIT-PAPER-INTAKE-PLAN was seen and stopped because merging it would break Q-UPI7 (a): it reads the
  1,359 papers with reader 1.1.0 before UPI3's 1.2.0 (a second read), adds a review page and a filing path
  beside UPI4/UPI5's ("not a second review page"), and its 0686 collides with UPI1's. Its UR0 PR (#2879) was
  closed as superseded by #2875. Reusable as written when UR1/UPI4/UPI5 are built:
  - `packages/shared/src/unitPaperReviewContract.ts` + test (15) — the Q-UR1 groups (`groupUnitPapers`:
    agree / disagree / history / unread / reading), `proposeFromRead` (annual expiry via
    `nextInspectionDueDate`; a reader kind of the SAME item wins, another item's proposes nothing), the
    accept schema with server-checked `bulk`, item keys read from `EQUIPMENT_ITEMS`.
  - `apps/api/src/modules/evidence/intake/unitPaperQueue.ts` — UR1's backlog: in-service units only, uncited
    originals, bytes via `downloadDocumentBytes`, `intakeStoredBytes`, the row written last; job
    `unit_paper_propose` in four-minute rounds that requeue themselves. Needs a column naming the paper on
    file (`on_file_document_id`, unique) because 0505 forbids `filed_document_id` on a pending row — the
    prototype's 0686, to renumber.
  - `unitPaperReview.ts` + test (9, `expectOrgScoped`) — a finished read becomes the proposal once; accept
    files `insertCertification` citing the paper, id = row id; `readsOfSources` (document-reading) reads
    many sources' reads in chunks instead of two queries a paper.
  - `apps/web/src/pages/UnitPapersPage.vue` + test (4) — the Q-UR1 flow (bulk accept of agreeing papers,
    check one in a drawer); to be folded into UPI4's shared component, not shipped as its own page.
