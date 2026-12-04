# Load Wizard, forced BOL and POD, automatic placards, in-app truck navigation (2026-11-29)

**Status:** plan, owner-approved 2026-11-29 ("proceed as proposed and plan and start building"). Decisions are D-LW1
onwards, owner questions Q-LW1 onwards. Progress is one file per entry in `docs/plans/drivers-app/wizard-progress/`
(`YYYY-MM-DD-HHMM-<step>.md`), never edits to the tables below (parallel chats conflict on adjacent rows).

**What outranks this file:** owner rulings (§1); `DRIVER-APP-ENTERPRISE-PLAN.md` for everything this plan does not
re-decide (segments S1–S9, D-DA1–14); `docs/plans/document-reading/DOCUMENT-READER-PLAN.md` for how the reader works;
`docs/plans/mcleod/MCLEOD-API-KIT-PLAN-V2.md` (T3, MK4) for every McLeod image write; `@hazmat/engine` is ruled precise
(owner 2026-09-08) and is not changed by this plan.

**Where this plan sits.** It turns three enterprise-plan rows into one driver flow: DF-4/DF-5 (one button per step,
the scanner inside the step), DF-15 (hazmat placards, now automatic) and DF-21 (navigation, now full in-app guidance
instead of Option A first). Enterprise plan D-DA4 (Option A first) is superseded by D-LW12 below, by name.

---

## 1. Owner rulings (2026-11-29, chat)

1. **The driver must scan the BOL at pickup.** Once scanned and saved it is sent to 360, read, and the placard
   calculator runs immediately. It proposes the placards for a hazmat load; **dispatch or safety approves**; the driver's
   app then shows the placards needed for the current load. Automated end to end.
2. **"Zero mistake tolerance"** for the scanner and reader. Ruled as proposed: zero UNCHECKED mistakes (D-LW2).
3. **Every page must be scanned** — the system must make sure the driver has scanned all the pages they hold.
4. **Proof of delivery must be scanned after delivery, and forced.**
5. **A Load Wizard:** the driver fills a form and scans documents, step by step (J.B. Hunt as the reference).
6. **Full in-app navigation** on HERE ("we have paid a Pro HERE licence"), kept simple: semi-truck routes with distance,
   tolls, weight, hazmat, height and the other filters a truck needs.

## 2. What exists (code read on origin/main `609171bf1`, 2026-11-29)

| Piece | Where | State |
|---|---|---|
| Our scanner, iOS + Android | `app/scan.tsx`, `modules/capture-native` (#2626, #2697) | Built; opened by the stop BOL slot and hazmat capture |
| Stop photo slots | `packages/shared/src/loadsContract.ts:44` (`PHOTO_SLOTS`), `:69` (`REQUIRED_PHOTOS_BY_STOP_KIND`) | `bol` is the only document slot (`:85`); **no `pod`** |
| Stop photos storage | `load_stop_photos` (0085), bucket `load-photos` | Never read by anything |
| Hazmat capture | `hazmat_documents` (0092), bucket `hazmat`, `/api/me/hazmat/...` | A second pipeline, with its own extraction job |
| The reader | `apps/api/src/modules/document-reading/` | Built: sources, pages, assemblies (0454), reads (0455), profile `shipping_document` |
| Reader intake of bytes another module holds | `intake/storedBytes.ts` (`intakeStoredBytes`) | Built for inspections (IC10); always writes origin `upload` |
| `driver_scan` origin | `0448` `document_sources_origin_check` | Allowed by the schema, **written by nothing** |
| Placard engine | `packages/hazmat-engine` | Built, ruled precise |
| Office hazmat review | `hazmat/routes/index.ts:223` (`/loads/:id/review`, `canReview`), `HazmatReviewPage.vue` | Built |
| HERE truck routing | `packages/shared/src/smartFueling/hereRoute.ts:40-58` | Live; returns `instructions`. Load routes pass `grossWeightLb: null`, `hazmat: []` (`livemap/liveMapLoadRoute.ts:62-66`) |
| Stop footer | `app/loads/[id]/stop/[stopId].tsx:154-177` (`stopFooter`) | One primary action at a time; becomes the wizard's first version |
| Driver outbox | `apps/driver/src/data/policy.ts:24,100` | Still dead-letters after 8 attempts (enterprise S1.4/N-17, not this plan) |

## 3. Decisions

### The document pipeline

- **D-LW1, one pipeline.** Every driver document (stop BOL, POD, hazmat BOL) becomes a reader source with origin
  `driver_scan`, `origin_ref` = the `load_stop_photos.id`, `matched_driver_id` = the driver. One stop's pages of one
  slot become one **assembly** in capture order (D-DR14: a document is an ordered set of pages). `load_stop_photos`
  stays the driver-facing record (it is what the app syncs and the office load page shows); the reader source is the
  read side. The hazmat capture path (`hazmat_documents`) moves onto the same intake in W5 and its separate extraction
  job retires there — never a third pipeline.
- **D-LW2, zero unchecked mistakes, fail closed.** No reader misreads nothing (vendors claim 95–99 % on printed fields;
  a model's own confidence is not a usable signal, arXiv 2606.24420 — already our rule, DOCUMENT-READER-PLAN). So a
  placard proposal exists only when every layer passes; any failure means "needs a person", never a guess:
  1. the scanner gate (built);
  2. **two independent reads** must agree on every critical field (UN number, class, packing group, quantity, weight);
     agreement between independent readers is the confidence signal (arXiv 2608.30616: 98.7 % correct when all agree);
  3. **the 49 CFR 172.101 table**: UN number, proper shipping name, class and packing group must be one real row;
  4. **the McLeod tie-out**: BOL number, shipper, pieces and weight against the order;
  5. **arithmetic**: line items sum to the totals line;
  6. **required content**: every hazmat line's elements, the emergency response phone (172.604), the shipper's
     certification (172.204);
  7. **a person approves** (dispatch or safety), with the page images beside the proposal.
- **D-LW3, every page.** Five checks together, because none is enough alone:
  1. before the camera opens, the driver answers **"How many pages did the shipper give you?"**, and the scan needs
     that many;
  2. **"Page n of N"**: a multi-page hazmat shipping paper must number every page and state the total on page 1
     (49 CFR 172.201(c)); the reader reads the numbers, and a gap or a missing last page asks for that page by number
     before the driver leaves the dock;
  3. the certification/signature block (normally the last page) must be present;
  4. duplicates and order (reader P6/P7);
  5. the McLeod tie-out disagreeing asks "did you miss a page?". Late pages stay possible (0645 late photos).
  Non-hazmat BOLs often carry no page numbers; for them checks 1, 3, 4 and 5 apply.
- **D-LW4, forced, never a dead end.** "Complete pickup" waits for an accepted BOL scan; "Complete delivery" waits for
  an accepted POD with a signature found. Every lock has a way out that becomes an office exception, never a stuck
  driver (D58): "the shipper gave me no paper", "the receiver will not sign" — a reason, a photo, and a Follow-ups line.
- **D-LW5, POD missed after leaving.** Leaving the delivery geofence without a POD: a push to the driver at once, a
  Follow-ups desk line after 30 min. **The hard block on the next pickup is OFF by default** and is an org setting in
  `driver_app_features` (D-DA13), because a block that strands a truck costs more than a late POD the desk chases.
- **D-LW6, POD slot.** `pod` joins `PHOTO_SLOTS` and `DOCUMENT_PHOTO_SLOTS`; a dropoff requires `pod` instead of `bol`
  (`REQUIRED_PHOTOS_BY_STOP_KIND`). `load_stop_photos.slot` is free-form text with no CHECK (`0085_driver_loads.sql:220`), so no migration.
  McLeod's later image write maps pickup+bol → BOL and dropoff+pod → POD (T3 D-3) without guessing from the stop kind.

### Placards

- **D-LW7, the closed loop.** read passes D-LW2 → the engine proposes → push to the approvers → approve or correct in
  360 with the images beside it → the driver's load shows the placards → the driver photographs the placarded truck on
  **all four sides** (172.504: each side and each end) → the office sees it. The carrier carries the placard duty
  (172.506(a)(1)); the photo makes it evidence instead of a hope.
- **D-LW8, approval time.** Unapproved after 10 min → safety is pushed and the driver's screen offers one-tap call.
  Who approves at night and on weekends is **Q-LW1**. *(2026-12-03, after D-LW15:)* the reviewers — safety managers
  included — are already pushed at minute 0 by HazmatGuard's `notifyReviewersOfFlag`, beside the dispatcher's own
  push. The 10-minute rung is the orchestrator's follow-up ladder (D-ORC22, `followups/escalation.ts`), not a second
  timer: an unapproved scan-proposed record opens a `compliance` case at 10 min and the ladder climbs it to safety on
  the owner's minutes (`/settings/operations`). That is a playbook declaration, built in the ORC lanes' files, so it
  waits for a slot there. The one-tap call is **Q-LW7**.
- **D-LW15, who approves (Q-LW1, owner 2026-12-03).** The dispatcher of the load — `loads.dispatcher_external_id`,
  else the truck's McLeod fleet dispatcher, each resolved to a login through McLeod's dispatcher links
  (`loads/placardApprover.ts`), read at request time so a reassigned load moves its approval — is pushed "Approve
  placards for your load" when the proposal exists and may approve or send it back. Only for a record a driver's scan
  proposed (`source_read_id`) or a correction of one: HazmatGuard's D6 ("dispatchers do NOT clear") still holds for
  everything the office writes, because there the dispatcher is the author. The HazmatGuard reviewers keep approving
  everything and are D-LW8's escalation. A person chosen in Settings (the ruling's later half) replaces the dispatcher
  lookup, not the gate (`hazmat/proposalApprover.ts`). Training: Q-LW6.
- **D-LW16, the four-side photo is four derived slots (2026-12-03).** `placard_front`, `placard_back`,
  `placard_left`, `placard_right` — single-photo slots, so the stop screen, "missing — why?" and the late-photo window
  (0645) need no multi-photo mode, and the office sees four named photos. They are DERIVED onto the pickup stop whose
  BOL the approved record was read from, at the driver read (`driverLoadReads.ts`), never written into
  `load_stops.required_photos`: McLeod's mirror rewrites that column every sync (0660 `required_photos =
  excluded.required_photos`) and the completion RPC (0661) enforces it, so a stored slot would be wiped within minutes
  and could refuse a completion the driver already made before approval. Shown only for a `cleared` record with at
  least one required placard. Next build after W7b.
- **D-LW17, a driver's own hazmat check is tied out to no order (W5, 2026-12-03).** The Documents tab's "check a
  BOL" is made outside any dispatched load, so D-LW2.4's McLeod tie-out has nothing to compare against. It reads
  `no_order` — not compared, which is different from `unknown` (an order the comparison could not read, which still
  fails closed on hazmat paper). Every other D-LW2/D-LW3 layer still decides, and D-LW2.7 holds every run for a person
  with the pages beside the record. Alternative the owner may choose instead: treat `no_order` as `unknown`, which
  sends every standalone hazmat check to a person with no lines filled in (they type them as a correction).
  **Kept as built, owner 2026-12-04:** both answers hold every run for a person (D-LW2.7); `unknown` only takes away
  the proposed lines, which adds typing, not safety. 0 hazmat captures in production, so nothing in flight moves.
- **D-LW9, the approved placard feeds the route.** The approved hazmat classes and the read gross weight become the
  load's HERE truck profile, which closes `liveMapLoadRoute.ts:62-66`'s open TC4 for every load with a read BOL.

### The wizard

- **D-LW10, server-defined steps over a fixed catalogue.** The app ships a fixed, tested set of step types; which steps
  a stop gets is data on the server. Why: OTA is retired (D-AWS16), so every hard-coded form change would wait for a
  store release; the enterprise trucking apps (Omnitracs, Trimble/PeopleNet, Platform Science, Samsara) all work this
  way. Catalogue: Got it · Navigate · Arrived (offered at the geofence) · Checked in · Trailer and seal · Scan BOL (page
  count first) · Placards (wait for approval + 4-side photo) · Depart · Scan POD (signature check) · Shortage/damage ·
  Odometer. Rules choose by stop kind, hazmat and customer; the first rule set is today's `REQUIRED_PHOTOS_BY_STOP_KIND`
  plus D-LW6, stated once in `packages/shared`.
- **D-LW11, one big button at a time** (D-DV27, built). Required steps are marked; Complete unlocks only when they are
  done. While the truck moves only the next-stop view, Got it and a call work (D-DA5).

### Navigation

- **D-LW12, full in-app guidance, on an engine we do not write.** Snapping, off-route detection, re-routing, voice and
  offline are the hard part, and mature engines exist. Supersedes D-DA4 (Option A first).
  - **If our HERE contract includes the HERE SDK *Navigate* licence** (HERE's docs: Navigate is contract-only; the
    self-serve plans are Limited and Base): **HERE SDK Navigate** in a native full-screen view, the `capture-native`
    pattern. Truck guidance, restriction warnings ahead (WarnerEngine), truck speed limits, lane guidance, offline
    maps with offline truck routing (since 4.26 the truck layer must be enabled explicitly).
  - **If not:** Ferrostar on the phone following our server's HERE Routing v8 truck routes, re-route through the server,
    `expo-speech` for voice — and HERE's written confirmation that Routing v8 may feed live guidance.
  - Which one is **Q-LW2** (owner reads the contract).
- **D-LW13, the truck profile is the office's; the driver's choices are bounded.** Height, width, length, gross weight,
  axle weight, axles, trailers, hazmat classes and tunnel category come from the truck and the load (D-LW9) and the
  driver cannot change them — a driver can never take hazmat off a route. Fastest/shortest, avoid tolls, avoid ferries,
  avoid unpaved are driver choices only where the org allows them (`driver_app_features`, D-DA13); the default is
  **Q-LW3**. Shown: toll cost (`return=tolls`), miles and time left on the route (Q-DA1 is answered by this ruling:
  the route's own figures, labelled as the route's), restrictions ahead, the next stop.
- **D-LW14, location comes back.** Foreground location while the app is in use, for guidance, the geofence and the
  driving lock; background only during active guidance. Supersedes D-PR6/D-PR7 by name; the iOS purpose strings, the
  privacy manifest and Play's Data Safety form change with it (enterprise S6 owns the files).

## 4. Build order

Each W row is one PR (or two where the rule "a column and its first reader ship in separate merges" demands it).

| # | Step | Needs |
|---|---|---|
| W0 | This plan | — |
| W1 | **Driver scans reach the reader**: `intakeStoredBytes` takes an origin; a synced stop document photo is intaken as `driver_scan`; a stop slot's pages become one assembly; the read is requested with `shipping_document` | — |
| W2 | **POD slot** (D-LW6) in shared, API and app; dropoff requires `pod` | — |
| W3 | **Page count + Complete locks** (D-LW3.1, D-LW4) in the stop screen, with the way-out reasons | W2 |
| W4 | **Read checks** D-LW2 2–6 and D-LW3 2–5 as pure, tested functions over a read result; the read's verdict is `accepted` / `retake page n` / `needs a person` | W1 |
| W5 | Hazmat capture onto the same intake; its extraction job retires. **Built 2026-12-03**: W5a the driver's check, W5b the office's analyze of a record with pages; `hazmatExtraction/` deleted | W1, W4 |
| W6 | **Placard proposal + approval push + driver placard screen + 4-side photo** (D-LW7, D-LW8) | W4 |
| W7 | Wizard step catalogue and server rules (D-LW10); the stop screen renders from them | W3 |
| W8 | POD-missed reminder + Follow-ups line (D-LW5); needs location (D-LW14) | W2, enterprise S6 |
| W9 | Navigation (D-LW12–14) | Q-LW2 |
| W10 | McLeod BOL/POD images (T3 MK4) | API Kit, Alex's written OK, T3's quality gate |

Not in this plan, but needed before any driver uses it: enterprise S1.4/N-17 (the outbox never gives up, "Got it" in the
app), S7 (Firebase for Android push, logins), S5 (device gate).

## 5. Owner questions

- **Q-LW1. Who approves placards at night and on weekends?** The 10-minute escalation (D-LW8) needs a named on-call
  person or role; a driver cannot leave a shipper unplacarded. Recommend: dispatch on shift, then the safety on-call
  phone. **RULED 2026-12-03 (owner): "the dispatcher related to the truck, the driver and the load; later a person we
  approve in Settings."** → D-LW15.
- **Q-LW7. Which number does "call" dial when placards wait too long (D-LW8)?** (added 2026-12-03.) 360 holds no
  dispatch phone for a driver: McLeod's dispatcher rows carry none, and the office mobiles in `notification_contacts`
  (0598) were consented for *receiving alerts*, not for being called by drivers. Candidates: (a) one org-level
  "dispatch line" number in Settings; (b) each dispatcher's own number, entered with consent to be called;
  (c) both, own number first. **Recommendation: (a)** — one number the carrier already answers, no new consent, and it
  works at night when the load's dispatcher is off shift. **RULED 2026-12-03 (owner): (a), as recommended.** → 0709
  `organizations.dispatch_phone_e164`, edited on Settings › Organization; the driver app's "call dispatch" dials it.
- **Q-LW6. Is every dispatcher who approves placards hazmat-trained (49 CFR 172.704)?** (added 2026-12-03, from
  D-LW15.) Approving the placards a truck shows is hazmat-employee work, and the clear's attestation says "I attest I
  am trained under 49 CFR 172 Subpart H". 360 holds hazmat training records for DRIVERS (`hazmat_training`, DQ), not
  for office staff, so it cannot check the dispatcher's. Candidates: (a) trust the attestation, as HazmatGuard does for
  its reviewers today; (b) record office training in 360 and refuse an approval without a current one; (c) keep
  dispatchers out until (b). **Recommendation: (a) now, (b) next** — (a) is exactly what every reviewer approval rests
  on today, and (b) is one more evidence kind on the person, not a new flow. **RULED 2026-12-03 (owner): (a) now, (b) next, as
  recommended.** The clear's Subpart H attestation is the dispatcher's word today; office hazmat training records
  (and refusing an approval without a current one) are the next build.
- **Q-LW2. Does our HERE contract include the HERE SDK Navigate licence, and for how many devices?** HERE's public
  self-serve plans are Limited and Base; a "Pro" plan appears only in one third-party source and could not be confirmed.
  Answer decides D-LW12's branch. Recommend: read the contract, and if absent ask HERE for a per-device quote.
- **Q-LW3. May drivers choose "avoid tolls" and "shortest" themselves?** Recommend: avoid tolls yes, shortest no
  (shortest is rarely truck-cheapest), both as org settings.
- **Q-LW4. Does billing / do customers accept a signature on the tablet's glass as a POD?** Until answered the POD is a
  scanned paper.
- **Q-LW5. Which McLeod fields must match before a hazmat BOL's tie-out (D-LW2.4) counts as agreeing?** (added
  2026-12-02, W6b.) Candidates: (a) BOL number and weight required; pieces and shipper compared only when both sides
  carry them; (b) all four required; (c) BOL number only. **Recommendation: (a), built** (`bolTieOut.ts`): McLeod's
  `pieces` is null on most orders and the shipper's name is typed separately in each system, so (b) would send nearly
  every hazmat BOL to a person, while (c) cannot tell a missing page. Weight agrees with the paper's gross or net
  within 1 %. Under any answer, a field that both sides carry and that differs stops the paper.

- **Q-LW8. Should the BOL be read BEFORE the driver completes the pickup, so "retake page 3" stops them at the dock
  (D-LW4)?** (added 2026-12-03, W7c.) Measured: the phone uploads a stop's photos, and the server reads them, only
  when the driver posts the stop — Complete, or a late photo afterwards (`meLoads.ts` `readDocumentsAfter`). So
  W7c can ask for a missing page only after Complete, through the late-photo path; a driver may already have left.
  Candidates:
  (a) **Post the document before Complete:** a "Send BOL" step posts the pages as late-style photos on the
      arrived stop (0661 `driver_add_stop_photos` refuses a stop that is not completed today — it needs a migration
      to accept `arrived`), the read runs while the driver is still at the dock, and Complete waits for `accepted`
      or a way-out reason (D-LW4). Costs: one migration, the stop screen's footer gains a step, and the driver waits
      ~30–60 s for a read at the dock.
  (b) **Keep it after Complete** (today): fastest at the dock; a missing page is asked for by push and on the stop.
  Recommendation: **(a)** for hazmat pickups only (where a missing page means wrong placards), **(b)** for the rest.
  Until ruled, W7c ships (b) everywhere.
  - **Ruled 2026-12-04 by the owner, on a revised recommendation: post each page as it is photographed; no hard lock
    yet.** "Hazmat pickups only" cannot be told apart at the dock: of 12,932 loads in 90 days, 0 carry
    `loads.hazmat` (McLeod marks 1 of ~135,000 orders; our rules decide hazmat FROM the read). So every stop's pages
    upload on capture (one migration: 0661's late-photo window accepts an `arrived` stop), the read runs while the
    driver is still there, and a hazmat verdict with a missing page stops them on the stop screen if it lands before
    Complete, or arrives as today's late-photo ask after. A Complete lock (D-LW4) is decided after a month of reads:
    24 reads exist in production, the one in the last 30 days took 68 s.

## 6. Sources

- 49 CFR 172.201(c) (continuation pages), 172.504 (placards on each side and end), 172.506 (shipper provides, carrier
  affixes), 172.604, 172.204 — https://www.law.cornell.edu/cfr/text/49/
- HERE SDK licences: https://docs.here.com/here-sdk/docs/android-introduction-editions ; truck navigation:
  https://docs.here.com/here-sdk/docs/android-navigation-truck ; changelog (4.26 truck layer):
  https://docs.here.com/here-sdk/docs/here-sdk-for-ios-navigate-changelog-1
- Ferrostar React Native, unpublished: https://github.com/stadiamaps/ferrostar/pull/883
- Confidence signals: https://arxiv.org/abs/2606.24420 ; agreement as confidence: https://arxiv.org/pdf/2608.30616
- J.B. Hunt Carrier 360 driver overview:
  https://www.jbhunt.com/content/dam/jbhunt/technology/carrier-360/carrier-360-dray-help-center/pdfs/Carrier%20360%20Mobile%20-%20Driver%20Overview.pdf
