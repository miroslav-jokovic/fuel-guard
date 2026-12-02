# Truck and trailer papers, scanned in stacks. Plan (2026-12-01), **RULED 2026-12-01 (all recommendations, §5) — building**

Owner's goal, 2026-12-01: the office uploads all papers by the end of the year. Driver papers can already
be scanned in stacks (DRIVER-PAPER-INTAKE-PLAN, PI1–PI5). Truck and trailer papers cannot. This plan makes
the same intake take them: the office scans a stack, and each paper lands in the right unit's file, from
where it shows on the unit page, in the Files column and in Ask 360 (`find_documents`, #2866, reads
`documents` by subject and needs no change).

It is written against [UNIT-RECORDS-PLAN](UNIT-RECORDS-PLAN.md) (merged the same day, #2871), which
already decided that a unit paper produces a record (D-UR1, D-UR2), that the newest by date is current
(D-UR3, step UR0), and that a review page for unit papers exists under Equipment (UR2). **This plan does not
build a second one of any of those.** It adds what scanning needs on top: cover sheets for units, a split
that knows units, a reader that knows unit papers, and duplicates against what is already on file.

---

## 1. What exists, measured (code on `main` 9843a443d; production read-only, 2026-12-01)

### 1.1 The driver intake has never run in production

`paper_intake_stacks` 0 rows, `file_intake_items` 0 rows, and `document_reads` holds **0 reads of the
`compliance_paper` profile, ever**. Everything below about the reader's accuracy on real papers is
therefore unmeasured; PI6 (the office trial on 5 driver folders) has not been run.

### 1.2 What is driver-only today, file by file

| Piece | Driver-only how | Unit change |
|---|---|---|
| Cover sheet payload `SILDQF1:<uuid>` (`driverCoverSheet.ts`) | names a driver id, no subject type | a payload that names its subject type |
| Sheet PDF + route `POST /api/compliance/cover-sheets` | `roster: manage`, driver ids | same route shape per section |
| `scanStack` / `coverSheetOnImage` (`findCoverSheets.ts`) | parses `SILDQF1` only | parse both payloads |
| `splitStack` (`paperIntake.ts`) | `rosterIds` checks sheets against `drivers` | check each sheet against its own table |
| `paper_intake_parts` (0572) | column `driver_id`, no subject type | `subject_type` + `subject_id` (migration) |
| `itemsForPiece` (`paperIntakeItems.ts`) | scope always `driver`; matcher given `units: []` | scope by subject type; give the matcher the units |
| `file_intake_items` (0505) | CHECKs admit `driver`, `tractor`, `trailer` | add `organization` for fleet papers |
| `paperFilePlan` / `paperFileRequestSchema` (shared) | `driverId`, driver kinds | a unit plan derived from `EQUIPMENT_ITEMS` |
| `fileIntakeItem` (`paperIntakeFiling.ts`) | `subjectType: "driver"` hard-coded; duplicate check on driver | subject from the request; see §1.6 |
| Routes `/api/compliance/paper-intake/*` | `requireSection("roster", "manage")` | per-row section (`fileSectionFor`), as `fileAccess.ts` already does |
| Web: `DriverPaperIntakePage.vue`, `features/roster/usePaperIntake.ts`, `PaperReviewDrawer.vue` | in `features/roster`, which another feature may not import (`lint:boundaries`) | move to a feature of their own, used by both pages |

Already general and reused as they are: `planParts` (subject-agnostic apart from the field name), blank-page
detection, the 50 MB stack bucket, the reader queue, `fileGeneratedDocument`, `insertCertification`,
`file_intake_items`' `proposed_qualifier` column (a permit's state), and the matcher `fileSubjectMatch.ts`
(VIN → plate → unit number, more than one candidate → no proposal), which was written for unit papers
(UF7b1) and has never been called for one.

### 1.3 The fleet's units and their identifiers

| | Units | In service | VIN | Plate | Unit number |
|---|---|---|---|---|---|
| Trucks (`vehicles`) | 272 | 223 (204 active, 6 maintenance, 13 ordered) | 262 | 248 | 272 |
| Trailers | 257 | 234 | 242 | 242 | 257 |

**No unit number is shared by a truck and a trailer, and none repeats within either table** (folded the
matcher's way). So a paper that prints any one of VIN, plate or unit number has exactly one owner.
`unit_tags` (0531, the shop's door-jamb QR) has **2 rows** — tags are not an identifier the office's
stacks can rely on.

### 1.4 What is already on file

Original papers on units (thumbnails and normalized copies excluded): **1,570 on 478 units**.

| Kind | Imported from McLeod (2026-10-20) | Office / 360 |
|---|---|---|
| Truck IRP cab card | 726 | 0 |
| Truck registration | 15 | 0 |
| Trailer registration | 234 | 0 |
| Trailer `irp` | 2 | 0 |
| Truck annual inspection | 168 | 130 (360 finalize) |
| Trailer annual inspection | 214 | 79 (360 finalize) |
| IFTA, insurance | 0 | 1 each, **filed on a truck, not on the Company** |

- **No fleet-wide paper is filed on the organization** (0 `organization` documents of kind insurance/IFTA),
  so every unit's Insurance and IFTA items read missing today.
- **No title, lease or permit is on file for any unit.** The office's stack will be the first.
- **Every sampled unit paper is one page**: 72 of 72 imported PDFs, 12 per kind across all six kinds. A
  10-page piece of a stack with no cover sheets is therefore ~10 papers, and a paper cut across two pieces
  is the exception (a lease, a multi-page annual), not the rule.
- Records: 196 current annual-inspection certifications (all from 360), 1 registration, 1 IFTA, 1
  insurance. The cab cards and registrations have **no record at all** (UNIT-RECORDS-PLAN §1.1).

### 1.5 The reader and unit papers

`compliance_paper` 1.1.0 already reads what a unit paper needs: kind (`registration`, `irp`,
`annual_inspection`, `insurance`, `ifta`, `title`, `lease`), `unitNumbers`, `vins`, `plates`, `issuedOn`,
`expiresOn`. Its description began as a vehicle-paper reader (UF7b2) and PI3 only added driver kinds. Gaps:

- **`permit` is in its kind enum (via `CERTIFICATION_KINDS`) but not described**, so the model is given no
  meaning for it; and it reads no qualifier, so a permit's state or type would be typed by hand every time.
- **An annual inspection paper usually prints the inspection date, not an expiry.** 360's own finalize
  derives it (`nextInspectionDueDate`, `annualInspectionContract.ts`); the intake must use that same
  function, not arithmetic of its own.
- `irp` vs `registration`: the catalogue accepts either for the one Registration item (truck 789's is filed
  as `irp`), so a reader that confuses them costs nothing at filing; the kind still shows in review.

None of this needs a new profile id, so **no CHECK migration** (UF7b's ritual is for a new profile on
`document_reads.profile`). A description change is a version bump — 1.2.0 — which is a new cache key.

### 1.6 Duplicates: SHA-256 cannot see a rescan

Filing today refuses a paper whose cut-out PDF has the same SHA-256 as one already in that subject's file.
For units this catches only the same stack uploaded twice (already refused at upload, `unique (org_id,
sha256)` on stacks). **It cannot catch the case the owner named:** the 1,359 imported papers are McLeod's
stored PDFs; a Brother rescan of the same cab card has different bytes and a different page size. Measured:
of 1,570 unit originals, 2 share a hash. A real "already on file" test has to compare **what the paper
says** — unit, kind, dates — with what is on file.

### 1.7 Who may do it (defaults; no overrides exist)

`equipment: manage` — admin (7 users), fleet manager (2). `equipment: view` — technician (1), safety
manager (1), dispatcher (8), auditor. `org_section_access` and `user_section_access` hold no rows, so the
defaults are what is in force.

### 1.8 Page budgets

`VehiclesPage.vue` 459 lines, `TrailersPage.vue` 441 (warn 450, budget 500): the "Print scan cover sheets"
action has to arrive as a shared selection-bar component, not as markup on each page.

---

## 2. Decisions this plan takes (reversible on the owner's review)

- **D-UPI1 — One intake, every subject.** A stack is split, read and reviewed by the same code whatever it
  holds. A cover sheet names its subject type, so one stack may hold trucks, trailers, the Company and even
  drivers; each piece goes to the queue of its own section. No second intake for units.
- **D-UPI2 — The unit cover sheet's QR is `SILFILE1:<tractor|trailer|organization>:<uuid>`.** D-PI1's
  reasoning holds — a sheet is a separator printed for one scan, not a label — and units have no merge
  function, so no cascade list to join. Not the shop's `SIL1:VEH` tag: only 2 units have one (§1.3).
  `parseTag` refuses it (prefix not `SIL1`); `SILDQF1` sheets keep parsing, so any already printed still
  work. The id is checked against the uploader's own organization's `vehicles` / `trailers` before a page
  is assigned; an unknown sheet still ends the previous run (PI2's rule).
- **D-UPI3 — A stack with no cover sheets is allowed for units, and matched per paper.** Because unit
  papers print VIN, plate or unit number and those are unambiguous (§1.3), and are one page each (§1.4),
  a sheetless stack works: each paper the reader finds is matched on its own (`proposeFileSubject` with the
  units). A paper the matcher cannot place is "Choose the unit" in review. Drivers keep needing sheets.
- **D-UPI4 — Filing a unit paper writes its record**, per D-UR1/D-UR2: a dated kind → document +
  certification (through `insertCertification`, which UR0 makes order by date); a title → the document
  alone (`source: "document"` in the catalogue); a permit → certification with its qualifier. Which kinds a
  unit or the Company may hold is read from `EQUIPMENT_ITEMS` (`subjects`, `fleetWide`), never listed here.
  **Filing is UR2's filing half — built once, used by imported and scanned papers alike.**
- **D-UPI5 — "Already on file" compares content.** Besides the byte hash, a proposed unit paper is
  flagged when the unit already has a record of the same item with the same expiry (or, for a title, any
  title), or an imported paper whose accepted or proposed dates match (UR1's rows). The flag offers
  **Set aside — already on file** first and names the paper it matches; "File anyway" stays possible
  (a clearer copy), and with D-UR3 the two records tie and history shows both.
- **D-UPI6 — Annual expiry is derived, said, and editable.** Review proposes `nextInspectionDueDate(inspected
  on)` for every annual (revised 2026-12-02 from "when it prints none", to match 360's finalize and UR1) and
  labels it "worked out from the inspection date".
- **D-UPI7 — One page per section, one component.** Drivers › Upload scanned files stays (`roster`
  manage). Equipment gets **Unit papers** (`equipment` manage) — the page UR2 plans as "Unit papers to
  check", with the upload on top — reached from both Vehicles and Trailers. Both render one moved
  component. A batch whose pieces belong to the other section says so ("3 papers are drivers' — Drivers ›
  Upload scanned files") and never shows them to someone who cannot manage that section. No "either
  section" surface gate is needed, so none is invented.

---

## 3. What the office does (once built)

1. Vehicles (or Trailers) → select units → **Print scan cover sheets** — one page per unit: unit number in
   large type, Truck/Trailer, last 6 of the VIN, plate, QR. Unit papers → **Print a Company cover sheet**
   for the fleet insurance policy and the IFTA licence.
2. Either put each sheet on its unit's papers, or — when papers are kept by kind (a binder of cab cards) —
   scan them without sheets.
3. Scan: PDF, 300 dpi, grayscale, duplex, one file per stack (under 50 MB, ~250 pages).
4. Unit papers → drop the PDF(s). Watch: "84 pages · 31 units · 12 blank pages left out · reading 4 of 9".
5. Review each row: unit, paper, dates, the page one click away, and the flag when it is already on file.
   File, correct and file, or set aside.

Estimate: 490 units × ~3 papers ≈ **1,500 pages**; reading cost on the driver plan's figures ≈ **$15–45,
one time**, under the reader's monthly budget gate.

---

## 4. Steps (one PR each, in order)

Interleaved with UNIT-RECORDS-PLAN, whose UR0 must land before any unit filing (otherwise an old paper
filed late becomes current and turns a truck overdue).

**UPI1 — Schema (migration, nothing reads it yet).** Next-numbered migration: `paper_intake_parts` gains
`subject_type text check (subject_type in ('driver','tractor','trailer','organization'))` and `subject_id
uuid` (no FK, D-PI1's reason), backfilled from `driver_id` (0 rows in production); a CHECK that the pair is
both-or-neither and agrees with `basis`. `file_intake_items`' two subject CHECKs admit `organization`.
`driver_id` stays until its last reader is gone, then is dropped a release later (MIGRATION-DISCIPLINE).
Matrix `supabase/tests/paper-intake-subjects.test.mjs`. *Done when* the matrix prints `RESULT`.

**UPI2 — Unit and Company cover sheets, and a split that knows them (shared + API + web).**
`coverSheet.ts` (shared) formats and parses both payloads into `{ subjectType, id }`; `scanStack` and
`splitStack` use it, check each sheet against its own table, and write `subject_type`/`subject_id`
(and `driver_id` for drivers, while it exists). Cover-sheet route per section; the sheet PDF learns the
unit layout. Vehicles/Trailers selection bars gain the print action as one shared component (§1.8). Must
ship together: a unit sheet printed before the split knows it would not end the previous driver's run.
*Done when* a stack of driver sheet, papers, truck sheet, papers, Company sheet, paper is cut into three
runs with the right subjects, end to end on real rendered pages as PI1 proved drivers.

**UPI3 — The reader knows unit papers (shared + API).** `compliance_paper` 1.2.0: `permit` described,
`qualifier` read (a permit's state/type), annual guidance (the inspection date is `issuedOn`). Bump before
UR1 runs, so the 1,359 imported papers are read once, by the version the office's scans use.
`itemsForPiece` scopes by the piece's subject and gives the matcher the units (D-UPI3); annual expiry
derived per D-UPI6. *Done when* a unit-scoped piece and a sheetless piece of three cab cards produce rows
with the right units, and the matcher's ambiguity case proposes nobody.

**UPI4 — Unit papers page (web + API).** Move the intake page, its composable and the review drawer into
`features/paper-intake/`; Drivers' page and the Equipment page render it with their section (D-UPI7). If
UR2's page already exists, the upload goes onto it; if not, this step creates the page UR2 then adds its
imported batch to. Routes take the per-row section check. Read-only, as PI4 was. *Done when* the office can
upload a unit stack on staging and see every page in exactly one row, and a driver row in the same stack
shows on Drivers only.

**UPI5 — Filing units (API + shared).** This is UR2's filing half: `paperFileRequestSchema` names a subject
(`subjectType`, `subjectId`) instead of `driverId`; a unit plan derived from `EQUIPMENT_ITEMS` decides
certification / document / refused (a title on a leased unit, IFTA on a trailer — said in words);
fleet-wide kinds may be filed on the Company; D-UPI5's "already on file" check. Requires UR0 merged.
Filing re-checks the unit's alerts at once if UR7 has landed; otherwise the 6-hour run (UR7's job, not this
plan's). *Done when* filing a scanned cab card on staging shows on the truck page, in Files, and in Ask 360's
`find_documents`, and a rescan of an imported annual is flagged already on file.

**UPI6 — Office trial.** 20 units of mixed papers, half with sheets and half without: pages per unit,
reader accuracy (how often review changed a proposal — `changed`), matcher hits, duplicates flagged,
minutes per unit. Then the fleet. Run together with PI6 (5 driver folders) so the office learns one flow.

---

## 5. Open questions (owner) — ANSWERED 2026-12-01

Owner, 2026-12-01: *"proceed as proposed and recommended"* — every question below is ruled as its
recommendation: Q-UPI1 (a), Q-UPI2 (a), Q-UPI3 (b), Q-UPI4 (a), Q-UPI5 (a), Q-UPI6 (a), Q-UPI7 (a).
The questions are kept as asked.

- **Q-UPI1 — How are stacks separated?** (a) a cover sheet per unit, plus a Company sheet for fleet
  papers, sheets optional (a stack without them is matched by VIN, plate, unit number); one stack may mix
  trucks, trailers, the Company and drivers; (b) a sheet per paper kind ("all annuals follow"); (c) no
  sheets at all for units. *Recommendation:* (a). Sheets make per-unit folders deterministic, as for
  drivers; sheetless works because every unit identifier is unique (§1.3) and papers are one page (§1.4);
  a kind sheet would tell the reader only what it already reads.
- **Q-UPI2 — Does filing a unit paper write a record with a good-until date, or only the document?**
  (a) document + record (certification), so the date drives the unit's file state and alerts; title as
  document only; (b) document only. *Recommendation:* (a) — D-UR1/D-UR2, already proposed in
  UNIT-RECORDS-PLAN; (b) recreates the 1,359 papers nobody's dates read.
- **Q-UPI3 — Duplicates against what is already on file?** (a) byte hash only; (b) byte hash plus "same
  unit, same item, same expiry" against records and imported papers, flagged with Set aside first, File
  anyway possible. *Recommendation:* (b): (a) cannot see a rescan (§1.6).
- **Q-UPI4 — Who may upload, review and file unit papers?** (a) whoever holds `equipment: manage`
  (today admin and fleet manager), read from the matrix — a technician joins only if the owner raises
  their equipment access in Settings → Permissions; (b) also the technician by default. *Recommendation:*
  (a), the same answer as Q-UR3 (a). Filing writes the date that drives alerts; the technician's role is
  equipment view on D-ROS12's argument, and one switch changes it.
- **Q-UPI5 — Where does it live?** (a) one Equipment page, **Unit papers**, reached from Vehicles and
  Trailers, the same component as Drivers' page, and the same page UR2 reviews imported papers on;
  (b) one page for every subject across sections; (c) separate pages on Vehicles and on Trailers.
  *Recommendation:* (a). (b) needs a new "either section" gate kind for one page; (c) splits one
  section's work in two.
- **Q-UPI6 — Reader: bump to 1.2.0 before the imported papers are read?** (a) yes: describe permits, read a
  permit's state, and let code derive annual expiry; no migration; (b) keep 1.1.0. *Recommendation:* (a),
  and before UR1, so the 1,359 papers are not read twice.
- **Q-UPI7 — Order with UNIT-RECORDS-PLAN?** (a) UR0 → UPI1 → UPI2 → UPI3 → UR1 → UPI4 (= the page UR2
  needs) → UPI5 (= UR2's filing) → UPI6, then UR3–UR8; (b) finish UNIT-RECORDS first, then this. *Recommendation:*
  (a): the office's year-end deadline needs the scanner path by mid-December, and every shared step is
  built once either way.

---

## 6. What this plan is not

- Not a second review page or a second filing path: UR2's are the ones.
- Not reading cover sheets from the shop's door-jamb tags.
- Not new paper kinds: the catalogue's seven items are what a unit's file holds.
- Not a change to Ask 360: it reads `documents` by subject and finds whatever is filed correctly.
- Not destroying paper: as Q-PI4, originals are kept until the scanned file has been proven.

---

## 7. Progress log

- 2026-12-01 — Plan written from `main` 9843a443d and read-only production measurements the same day.
  Nothing built. Facts carried from the handoff, not re-measured here: trailer R537390's newest
  registration on file is dated 08/04/2022 (probably a missing upload — UPI6 should include it); truck 789's
  registration is filed as kind `irp`, which the catalogue accepts.
- 2026-12-01 — Owner ruled Q-UPI1–Q-UPI7 as recommended (§5). Q-UPI4 (a) is the same answer as
  UNIT-RECORDS-PLAN Q-UR3 (a) and Q-UPI2 (a) is D-UR1/D-UR2, so those stand ruled there too; Q-UR1, Q-UR2 and
  Q-UR4 were not part of this ruling and stay open. Building in Q-UPI7 (a)'s order, starting with UR0.
- 2026-12-01 — **UR0 built** (migration 0685, matrix `certification-order.test.mjs`): see UNIT-RECORDS-PLAN §7.
- 2026-12-01 — **UR0 merged** (#2875).
- 2026-12-01 — **UPI1 built** (migration 0686, matrix `paper-intake-subjects.test.mjs`, 17 cases). Deviation from §4:
  the basis CHECK is written over `coalesce(subject_id, driver_id)`, not `subject_id` alone, because code older
  than 0686 keeps writing driver pieces with `driver_id` only during the deploy window; it tightens when
  `driver_id` is dropped. A CHECK also refuses `driver_id` beside a unit, or naming a different driver.
- 2026-12-01 — **UPI1 merged** (#2881).
- 2026-12-01 — **UPI2 built.** `fileCoverSheet.ts` (shared): `SILFILE1:<tractor|trailer|organization>:<uuid>` and one
  parser for every sheet (`SILDQF1` driver sheets keep reading). `scanStack` names each sheet's subject;
  `splitStack` checks each against its own table (`drivers`, `vehicles`, `trailers`, or the org itself) and
  writes `subject_type`/`subject_id` (and `driver_id` for drivers while that column lives); `planParts` no
  longer knows what a subject is. `POST /api/compliance/unit-cover-sheets` (`equipment: manage`, ≤ 100 a
  print) prints a truck's or trailer's sheet with its unit number large, the VIN's last six and the plate,
  and an optional Company sheet; Vehicles and Trailers gain "Print scan cover sheets" on their bulk bars as one
  shared component (`features/paper-intake/UnitCoverSheetButton.vue`). Proved end to end on rendered pages:
  a stack of driver sheet, paper, truck sheet, paper, trailer sheet, paper, Company sheet, paper is found as
  four subjects; a foreign trailer's and another organization's Company sheet each end the run before them
  and own nothing. Review rows are scoped to the piece's subject. Until UPI4 the only review page is the
  Drivers one, so that page now lists only drivers' and unowned pieces and COUNTS the rest
  (`elsewherePieces`), and its filing door refuses a row under a unit's or the Company's sheet — a roster
  manager cannot file onto a unit through it (D-UPI7).
  Not in this step, deliberately: the Company sheet's print button (the Company sheet is printable through the
  route; its button belongs on the Unit papers page, UPI4), and the driver page saying "N papers belong to
  Unit papers" in words (the count is in the API; the words come with UPI4's page, which is where they point).
- 2026-12-01 — **UPI2 merged** (#2882). CI caught two gates the local set had not run: `lint:api-route-index`
  (the generated route index must list a new route) and `lint:release-train` (a new web feature directory
  must be named by exactly one release-notes area — `paper-intake` is under Drivers, hiring and compliance).
- 2026-12-01 — **UPI3 built.** `compliance_paper` 1.2.0: `permit` described, a permit's state/kind read into
  `qualifier`, an annual's `issuedOn` said to be its inspection date, and "never calculate a date that is not
  printed". Review rows: the matcher is given every truck and trailer (retired ones too — an old cab card is
  still that unit's), so an unsheeted paper is placed by VIN, plate or unit number; a permit's qualifier
  becomes `proposed_qualifier`; an annual with no printed expiry proposes `nextInspectionDueDate(inspected)`
  and marks the row `expiryDerived` (D-UPI6). No migration: the version is a cache key, not a CHECK.
  Seen on main the same night: UNIT-RECORDS-PLAN's chat recorded Q-UR1–Q-UR4 ruled and a UR1/UR2 prototype
  (`claude/unit-records-ur1`, unmerged) with its own `proposeFromRead`, which derives an annual's expiry the
  almost the same way — it ALWAYS derives an annual's expiry, where UPI3 first kept a printed one. Two rules
  for one date is the drift this plan exists to avoid, so UPI3 now always derives too (360's finalize ignores a
  printed date the same way; §396.17 is twelve months from the inspection). When UR1 lands, the two become one
  function — the review row's (`proposedExpiry`, `paperIntakeItems.ts`) and the imported paper's.

