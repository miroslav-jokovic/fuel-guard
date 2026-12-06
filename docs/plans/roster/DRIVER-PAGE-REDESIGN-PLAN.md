# Driver page redesign (2026-12-04) — **ACCEPTED 2026-12-05 — building (§9)**

> Scope: `/drivers/:id` (`apps/web/src/pages/DriverDetailPage.vue`) and the file section every
> subject shares (`components/files/`). Not in scope: the Drivers list, recruiting (`/recruitment/:id`),
> the driver app. Related: `DQ-INTO-DRIVERS-PLAN.md` (complete), `UNIT-FILES-PLAN.md`,
> `DRIVER-PAPER-INTAKE-PLAN.md`, `MAINTENANCE-SECTION-REDESIGN-PROPOSAL.md` §4.3 (the truck page this
> copies), `docs/DESIGN-SYSTEM-CONTRACT.md`.

## 1. The owner's brief (2026-12-04, from a screenshot of Jason Hoffman's page)

1. The page's layout and design are wrong; the UX is confusing and not "simple for users".
2. It shows a lot of data nobody needs.
3. It is missing what everybody needs first: phone, email and the like.
4. The tabs do not separate anything.
5. The DQ file should look like the truck and trailer file — "same design, just more files".
6. Production-ready when finished.

## 2. What is actually wrong (measured on `main` at `origin/main`, 2026-12-04)

| # | Finding | Where |
|---|---------|-------|
| F1 | The "tabs" are a jump-nav: every section renders on one scroll, the strip only scrolls (R6b, D-ROS5). Profile is the THIRD block, below the 16-row DQ table. | `DriverDetailPage.vue` `scrollToSection` |
| F2 | Phone, email, employee id, hire date, driver type, address, CDL class/expiry, medical expiry and the current truck are in the driver's record (or one column away) and **none is shown**. The only contact card edits five side fields (alt phone, emergency ×3, ELD id). | `DriverContactSection.vue`, `driverDetailSchema` |
| F3 | Primary phone/email are hidden because they are "changed from the roster". The page shows a field only if it can edit it inline — display was tied to an edit route. A workaround by this repo's definition. | `DriverContactSection.vue` description |
| F4 | Noise: subtitle "Profile, qualification file and fueling history"; the export button's `scope` text printed loose in the header; the name in McLeod's CAPITALS; "Screening identity" card with a sentence + DOB in display type; five group tiles that restate the table; "15 requirements · Show all 16"; a Scan column of dashes; "Never recorded." on every row; a "Driver summary" card that restates the fuel section; developer copy ("The fields no sync owns"). | page + `QualificationSection.vue` |
| F5 | An empty paper reads **Blocked** in red. In production every active driver has 0 of 16 papers (measured 2026-12-01, 196 drivers), so every driver page is a red wall. "Missing" and "expired" are different facts and are drawn the same. | `dqItemBadge` |
| F6 | The papers themselves are the least visible thing: a 40 px thumbnail in the 5th column. A file is a set of documents; the page draws a compliance checklist. | `RequirementTable.vue` |
| F7 | The truck/trailer file (`UnitFileSection`) and the driver file (`QualificationSection`) are TWO copies of the same layout (tiles → FilterBar → `RequirementTable` → `DocumentDropCard` → `CertificationHistory` → drawer → preview), 407 and 292 lines, diverging by hand. | `components/files/UnitFileSection.vue`, `features/compliance/QualificationSection.vue` |

**On item 5 of the brief.** On `main` the truck and trailer File/Papers section is the *same* design
as the driver's — tiles + requirement table — because both are copies of one layout (F7). What the
truck page does better is the PAGE around it: `UnitDetailPage` has a facts card, a *Needs attention*
card and **real tabs** (`?tab=`, owner ruling 2026-10-28, "one thing at a time, in a tab"), and its
file is 7 items, so the table does not dominate. The plan therefore (a) copies the truck page's
structure exactly and (b) redesigns the file ONCE, as one shared component, so trucks, trailers and
drivers keep one design forever — "same design, more files" becomes a property of the code, not a
promise. See Q-DP1.

## 3. What good looks like (research, 2026-12-04)

- DQF products (J.J. Keller Encompass, Tenstreet, FleetCollect, Samsara/Motive driver documents)
  converge on: a driver header with contact + status, a file shown as **document types with
  expiry**, worst-first, upload on the item itself, and alerts before expiry. None leads with a
  per-group verdict grid.
- The product's own rulings already say the same: one thing at a time in a tab (2026-10-28); counts
  as one line, not tiles (Q-DD2 (a)); newest paper first, gallery with history strip (Q-UF10–13).
- Sources: fleetcollect.net/blog/best-dqf-software-comparison,
  dotracompliance.com/learn/best-dot-compliance-software-small-carriers (vendor-written; used for
  feature shape only, not claims).

## 4. Decisions proposed

**D-DP1 · The driver page is the truck page's shape.** Header → hold callout → facts card → *Needs
attention* → real tabs (`?tab=`) → one panel. Same components (`PageHeader`, `FactList`,
`AppTabs` with `id-prefix` + `role="tabpanel"`), same rules.

**D-DP2 · Three tabs: Overview · File · Fuel.** Default Overview. Fuel hidden without `fuel: view`
(today's rule, F canSeeFuel). Old links keep working: `?section=profile|qualification|fuel` map to
`?tab=overview|file|fuel` with `router.replace`; `?section=application|employment|screening` keep
their redirect to `/recruitment/:id`. `/compliance/:id` → `?tab=file`. The binder's cited links are
checked by `driverSections.test.ts`, rewritten as `driverTabs.test.ts` with the old table kept as
the legacy map's fixture.

**D-DP3 · Header.** Title = the name in display case (one shared formatter in `lib/format`; stored value untouched).
Description = "Truck 654 · Company driver · Hired Mar 12, 2024" (blanks dropped). Status badge.
Actions: **Call** (`tel:`) and **Text** (`sms:`) when a phone exists — plain links, no new send path;
**Notes**; **Home time**; **⋯** menu → *Edit driver*, *Export file* (roster `manage`), *Driver app
access*. The export's scope text is never printed loose again (it belongs inside the button's
confirm).

**D-DP4 · Facts card (6 facts, always visible).** Phone · Email · Current truck · CDL (class + state,
"expires Jun 3, 2027") · Medical card (expires) · Employee ID. A blank is an em dash. Truck =
`drivers.current_hos_vehicle`, the SAME column the roster's "Current truck" shows (derive, don't
restate); added to `driverDetailSchema` and the detail route's select — contract change, no
migration (column exists).

**D-DP5 · *Needs attention* card.** From `dqAttention(file, today)` (the engine the File tab uses)
plus the dispatch hold: the 3 most urgent, each with its verb ("Upload", "Record date"), opening the
file item's drawer on the File tab; "+N more" switches to the File tab. Zero items → one quiet line
"Nothing needs attention", the Operations tab's rule.

**D-DP6 · Overview tab — read first, edit in one place.** Four cards, two columns at `lg`:
- *Contact* — phone, alternate phone, email, address (city, state, zip), emergency contact
  (name · relation · phone).
- *Employment* — employee ID, driver type, status, hire date, termination date (if set), pay type /
  rate / per diem / settlement company **only for a reader holding the pay grant** (Q-DP4), the
  §395.8(j)(2) seven-day statement (`SevenDayStatementSection`, unchanged).
- *Licence & medical* — CDL number, state, class, issued, expires, restrictions; medical card
  expiry, examiner, registry number; date of birth **masked** (`**/**/1974`) with a Show button
  (no new permission; it is already on the record the reader opened).
- *Equipment & app* — current truck (link to the truck page), tablets (`HolderEquipmentCard`,
  `maintenance: view`), app access + shared login + contact consent (existing components, moved).
- *Chat about this driver* (`ChatAboutCard`) last.

Every card is read-only. **One Edit driver drawer** (the roster's `DriverForm`, which already
warns what a claimed/synced field edit means — R6a) opens from the ⋯ menu and from each card's
*Edit* link scrolled to that card's fields. `DriverContactSection`'s inline form is deleted, which
removes F3: no field is editable in two places (§6 Q8 of the roster plan still holds — there is
ONE place, it just moves). `DRIVER_INLINE_EDITABLE` is retired once nothing reads it (gate:
`driverFieldOwnership.test.ts` updated, not loosened).

**D-DP7 · File tab = the shared file design (§5), with the driver's extras.** Screening identity
leaves the File tab (its three facts live in *Licence & medical*; its "complete/incomplete" line
becomes a *Needs attention* item when incomplete). Stamped release, restricted kinds and full-SSN
open stay — they are row actions in the shared design.

**D-DP8 · Fuel tab.** Summary as one `FactList` line (Fills · Gallons · MPG on this driver's fills ·
Open anomalies), then the MPG chart, then Recent fills + Anomalies side by side. The "Driver
summary" card is deleted (F4). Queries stay `enabled` only on this tab — the page stops reading all
fills for a reader who never opens Fuel.

**D-DP9 · Missing is not Blocked.** File item badges: **Missing** (neutral), **Expiring** (amber),
**Expired** (red), **On file** (green), **Not dated** (neutral, "Paper on file — add the date").
The engine's states do not change; only `dqItemBadge`'s wording/tone for `missing`. Dispatch-hold
logic is untouched (a missing required item still blocks dispatch; the hold callout says so). Applies
to trucks and trailers too, through the shared component.

## 5. The shared file design (trucks, trailers, drivers)

One component, `components/files/SubjectFile.vue`, fed `RequirementRow[]` (the type both sections
already produce) plus group labels. `UnitFileSection` and `QualificationSection` keep their READS
(different routes, different gates — D-UF5, `withPapers`) and become thin adapters; the layout
exists once.

```
┌ File ──────────────────────────────── [Upload papers] [⋯ Export / History] ┐
│ 4 of 16 on file · 1 expiring · 11 missing        [All ▾] [Search…]          │
├ Hiring (2 of 9) ──────────────────────────────────────────────────────────── ┤
│ ┌──────────┐ ┌──────────┐ ┌ ─ ─ ─ ─ ─┐ ┌ ─ ─ ─ ─ ─┐                           │
│ │ [thumb]  │ │ [thumb]  │ │  Drop or  │ │  Drop or  │   …                       │
│ │Employment│ │ MVR      │ │  upload   │ │  upload   │                           │
│ │applicat. │ │ inquiry  │ │ Road test │ │ PSP report│                           │
│ │On file   │ │Exp. 3 Jan│ │ Missing   │ │ Missing   │                           │
│ └──────────┘ └──────────┘ └ ─ ─ ─ ─ ─┘ └ ─ ─ ─ ─ ─┘                           │
├ Licence & medical (2 of 3) ─────────── ├ Recurring (0 of 2) ── ├ Hazmat … ────┤
```

- **Summary line** replaces the tiles (Q-DD2 (a)'s ruling, applied here too).
- **Folders** = the catalogue's groups (`DQ_GROUP_LABELS`, `EQUIPMENT_GROUP_LABELS`), each with
  "n of m"; a folder with something wrong opens first; worst-first inside (`compareDqUrgency`).
- **Paper card** — thumbnail (signed `thumbUrl`, as `FileCell` already uses), label, state badge,
  "Good until"/"Dated" line; empty card is a dashed **drop target** for that item (drop → drawer
  pre-filled, D-DQ10's drop-first path). Click a filled card → `DocumentPreview` with the history
  strip (`FileGallery`). Card ⋯ → Record date · Replace with newer · History · Release stamped copy
  (driver) · Open with full SSN (grant-gated).
- **Restricted kinds** (drug test etc.) draw a lock card with no thumbnail for a reader without the
  grant, as `RequirementTable` does today.
- **Upload papers** (header) = the existing multi-file `FileUploadDialog`/`DocumentDropCard` path:
  several files at once, each proposed to an item by the matcher where it exists (`fileSubjectMatch`),
  confirmed by the office. No new reader.
- **List view toggle** (cards ↔ compact table) for the office that wants density — the table is
  today's `RequirementTable`, so it is kept, not rewritten. Persisted per user (`useQueryState`
  `?view=list`).
- **Phone**: folders stack, cards 2 per row; table view uses the existing card marks.
- `CertificationHistory` moves behind ⋯ → History (a SlideOver), not stacked under the file.

## 6. Build order (each slice its own PR, green CI, merge commit)

| Slice | What | Size | Migration |
|-------|------|------|-----------|
| DP0 | This plan merged; owner rulings logged | docs | — |
| DP1 | `SubjectFile.vue` + `PaperCard.vue` + summary line; `UnitFileSection` switched to it (trucks/trailers first — 7 items, lowest risk); D-DP9 badge wording; tests: component + `UnitFileSection.test.ts` | M | — |
| DP2 | `QualificationSection` switched to `SubjectFile` (restricted, stamped release, full SSN as card actions); ScreeningIdentity moves out | M | — |
| DP3 | Contract: `current_hos_vehicle` (+ `samsara_username`) on `driverDetailSchema` + route select + `expectOrgScoped` test | S | — |
| DP4 | Page shell: header (D-DP3), facts (D-DP4), *Needs attention* (D-DP5), real tabs + legacy `?section=` map (D-DP2), lazy Fuel queries (D-DP8) | M | — |
| DP5 | Overview cards (D-DP6) + Edit driver drawer from the page; delete `DriverContactSection` inline form, retire `DRIVER_INLINE_EDITABLE` | M | — |
| DP6 | Production-readiness pass: e2e on staging, phone widths (375/768), keyboard + screen-reader tab order, loading/error/empty per card, role matrix check (§8), copy review | S | — |

No migration anywhere → no deploy-window ordering; each slice reaches staging on merge and
production on the next approved release.

## 7. Open questions (owner)

- **Q-DP1 · Which truck/trailer design is "the" design?** On `main` the truck/trailer Papers tab is
  the same tiles + table as the driver's (F7). Rec: (a) build §5 once for all three; (b) copy today's
  truck section unchanged onto drivers (= what drivers already have; does not answer the brief); (c)
  owner sends a screenshot of the truck/trailer view meant. **Rec (a)**, confirm with (c) if a
  specific screen was in mind.
- **Q-DP2 · Tabs.** (a) Overview · File · Fuel; (b) add Activity (notes, chat, home-time history).
  **Rec (a)** — notes stay a header drawer, chat is a card; a 4th tab for two cards is the six-tab
  problem again.
- **Q-DP3 · Missing vs Blocked wording** (D-DP9). This reverses a deliberate decision: DQF plan D4
  (`lib/badges.ts` `dqItemBadge`) folded `missing` and `expired` into **Blocked** because "either
  way the driver should not be dispatched on that item". That holds once the paper is in 360. It does
  not hold today: 196 of 196 active drivers have 0 papers in 360 (2026-12-01) and are dispatched
  daily because the paper is in a cabinet — so Blocked on every row is a claim the office knows is
  false, and it hides the items that ARE expired. (a) Missing neutral / Expired red, the hold callout
  still says when a driver may not be dispatched; (b) keep Blocked until PI6 (paper intake trial)
  has filed the cabinet; (c) (a) now, revisit after PI6. **Rec (c)**.
- **Q-DP4 · Pay on the Overview.** (a) shown only with roster `manage`; (b) hidden on this page
  (edit drawer only); (c) everyone with the page. **Rec (a)**.
- **Q-DP5 · Date of birth.** (a) masked + Show; (b) shown; (c) edit drawer only. **Rec (a)**.
- **Q-DP6 · Default view of the file.** (a) cards; (b) list. **Rec (a)**, list one click away.
- **Q-DP7 · The staging pass with real data (§8.6) cannot sign in.** ANSWERED (a) 2026-12-05: the
  owner added the Brevo key, `MAIL_PROVIDER=brevo` and the three test members to
  `OUTBOUND_ALLOWLIST` (staging still emails nobody else), and staging was redeployed. Found 2026-12-05 in DP6.
  Every office role must enter an emailed two-step code (`twoStepRequired`), and staging sends no
  email: `/silvicom/staging/api` holds no `BREVO_API_KEY` or `RESEND_API_KEY`, so the code page says
  "Sign-in codes can't be sent right now" to the fleet-manager and dispatcher test members alike (the
  same gap blocked the CN1b consent-email check the same day). Getting past it without the code —
  writing a trusted-browser row into staging's database, or a test-only bypass — would route around
  a security control, so DP6 did not. (a) The owner puts a Brevo key in staging's Parameter Store and
  re-runs `image.yml` `deploy-staging`; the pass then runs as written (agent SSM writes are refused).
  (b) The owner does the five-driver walk on staging in their own browser. (c) Walk it on production
  after the release, read-only, as the owner. **Rec (a)**: it unblocks every staging check that needs
  a sign-in or an email, not only this one. Until then the pass ran on fixtures (§9, DP6).

## 8. Production-ready means (done when)

1. Every role in the surface matrix opens the page and sees only its sections: fleet manager,
   safety manager, dispatcher (no pay; file per its existing `safety` grant), recruiter (no fuel, no
   equipment), technician (no page). Checked against `surfaceCatalogue` and on staging with a
   test user per role.
2. Every card has its own loading line, failure with Retry, and empty text (F9/F10 rule).
3. Old links resolve: `?section=*`, `/compliance/:id`, binder citations, the roster's row click,
   the *Sent by drivers* link — each pinned by a route test.
4. 375 px: no horizontal scroll; header actions collapse into ⋯; tables carry card marks
   (`lint:` phone-rules gate).
5. `pnpm ci:local` green; web tests for SubjectFile, PaperCard, driver tabs, legacy map;
   `e2e:apply` untouched.
6. A browser pass on staging of: Jason Hoffman-shaped driver (no papers), a driver with papers
   and one expired item, a hazmat driver, a truck, a trailer — screenshots attached to DP6's PR.
7. File budgets: `DriverDetailPage.vue` ≤ 300 lines after DP4 (today 481), `SubjectFile.vue`
   ≤ 300; `QualificationSection`/`UnitFileSection` each shrink.

## 9. Progress log

- 2026-12-04 — Plan written from the owner's brief and a read of `main`. Waits Q-DP1–6.
- 2026-12-05 — Owner: "proceed as proposed". Q-DP1 (a) one shared file design for trucks, trailers
  and drivers; Q-DP2 (a) Overview · File · Fuel; Q-DP3 (c) Missing neutral / Expired red now,
  revisit after PI6; Q-DP4 (a) pay only with roster `manage`; Q-DP5 (a) DOB masked + Show;
  Q-DP6 (a) cards by default, list one click away. DP1 starts.
- 2026-12-05 — DP1 merged (#3058): `SubjectFile` + `PaperCard` draw a truck's and a trailer's file;
  `dqItemBadge` says Missing (neutral) / Expired (red) per Q-DP3 (c). DP2 (#3067) puts the driver's
  file on the same component; DP3 (#3065) adds `current_hos_vehicle` to the detail route. DP4 builds
  the page shell. Deviations from §4–§5, each decided while building:
  - **Folders stay in catalogue order, not worst-first** (§5). A file is learned by where things are,
    like the binder it replaces; urgency already has three places — the summary line, each card's
    badge and the Needs attention card.
  - **`CertificationHistory` stays under the file** rather than moving to a SlideOver: it collapses
    itself to one line, so it costs nothing until opened.
  - **`?section=` keeps its key and values** (`profile|qualification|fuel`) instead of becoming
    `?tab=` (D-DP2). It is a public surface — `/compliance/:id`'s redirect, binder citations,
    bookmarks — so only the LABELS changed, to Overview · File · Fuel.
  - **Export moved to the header's More menu**, not the File tab's toolbar: the binder is the whole
    file, and the More menu is where the truck page keeps its page-wide actions.
  - **`useDetectionEpoch` moved from `features/anomalies` to `@/composables`.** The Fuel tab's
    component (`features/roster/DriverFuelSection`) reads it, a feature may not import another's
    internals (`lint:boundaries`), and three places read it — shared code, so it lives there.
- 2026-12-05 — DP5: the Overview is four read-only cards (`DriverOverview`) and every edit is ONE
  drawer (`DriverEditDrawer` → the roster's `DriverForm`, which gains a Contact section and the date of
  birth when given the full record). Retired: `DriverContactSection`'s inline form and
  `ScreeningIdentityCard`; `DRIVER_INLINE_EDITABLE` is renamed `DRIVER_OFFICE_FIELDS` (its sync checks
  still decide which fields the drawer edits without a warning; Q8 now holds between the drawer's two
  sections). Edit shows for roster OR recruitment `manage` — the PATCH's own `canWriteDriver` — and
  the drawer sends only changed fields, so a recruiter's contact fix never carries the `status` the
  API refuses them. Deviations:
  - **The screening gap is a line on the Licence & medical card, not a Needs attention item**
    (D-DP7). The attention card's link opens the file; the date of birth is fixed in the Edit drawer
    and the licence in McLeod, so the line sits on the card where both are read.
  - **Licence and medical dates are read-only here.** They are McLeod's (the sweep rewrites them) and
    the File tab's requirement drawer records them; the drawer edits only the date of birth, as the
    screening card did.
  - **"App and messages" spans the row.** The consent row's four actions stack at half width.
- 2026-12-05 — DP6 (production-readiness pass). §8 item by item:
  1. **Role matrix** — pinned by `driverPageRoleMatrix.test.ts`, which reads the SHIPPED matrix
     (`sectionAccess`) and the real `routeOpens`: the page opens for admin, fleet manager, safety
     manager, auditor, dispatcher and recruiter, and not for technician, accountant or driver; per
     role, the Fuel tab, Edit driver, status, pay, Equipment and Export each follow their gate. A
     dispatcher's File tab reads through roster `view` with restricted papers locked per kind — the
     plan's "file per its existing `safety` grant" is that lock, not a hidden tab.
  2. **Per-card states** — the attention card, the file and the fuel panels each have their own
     loading line, failure with Retry and empty text; the Overview cards read the driver record the
     page already waited for, so they have no read of their own to fail.
  3. **Old links** — every inbound link names `?section=qualification` (roster File cell and date
     cells, notifications, hazmat load, paper intake, hiring artefacts, the unit strip) and still means
     File; `/compliance/:id`, the relocated recruiting sections and the section map are each pinned
     (`complianceRedirect.test.ts`, `driverSectionRelocation.test.ts`, `driverSections.test.ts`).
  4. **Widths** — 375, 768 and 1440 px, every tab: no horizontal scroll; header actions fold into
     More on a phone.
  5. **Keyboard and screen reader** — each tab panel is labelled by its tab and controlled by it;
     arrow keys move between tabs and keep focus (measured in Chromium).
  6. **Staging walk — BLOCKED, Q-DP7.** Ran on fixtures instead: a driver with no papers, and a hazmat
     driver with an expired medical card (Expired leads Needs attention; the Hazmat folder appears).
     The no-papers fixture shows the facts card's synced CDL date beside a Missing licence card; in
     production `evidence/syncedCredentials.ts` files McLeod's dates as certifications, so real
     drivers read "Date on file, no scan" there — a fixture artefact, not a defect.
  7. **Budgets** — `DriverDetailPage.vue` 273 lines (≤ 300), `SubjectFile.vue` 151;
     `QualificationSection` and `UnitFileSection` both shrank.
- 2026-12-05 — DP6 staging walk (Q-DP7 answered), as the fleet-manager and dispatcher test members, three
  real drivers × three tabs at 1440 px and one at 375 px, a truck, a trailer and `/compliance/:id`:
  every role answer matched §8.1 (dispatcher: no Edit driver, no Export, no pay, Fuel tab present);
  no horizontal scroll; the old link landed on File; the only failed API call was
  `/api/me/notifications` (403, staging has no notifications module — expected). **Two defects real
  data showed and fixtures did not**, fixed in this entry's PR:
  - A MISSING restricted item drew the picture-sized "Restricted" box — five of a fleet manager's
    eleven hiring cards. Now the box is drawn only when a paper exists; a missing one is a short card
    with the lock on a line.
  - Cards stretched to the tallest in their row, so short missing cards became tall empty dashed
    boxes beside it (`sm:items-start` on the folder's list). Cards now measure 144–166 px at desk.
  Screenshots stay out of the repo: staging holds real drivers' names and numbers (the repo is public).
- 2026-12-06 — Owner: "I still can't open the Driver view page from a row on Drivers." The roster had never
  linked a driver's page (checked back to September): only its expiry dates linked, to the File tab. The
  name is now a link to `/drivers/:id`, the pattern Vehicles and Trailers use for the unit number (owner's
  ask). Checked on staging data as fleet manager and dispatcher, 1440 and 375 px: 20 of 20 names link and
  open the Overview tab.
