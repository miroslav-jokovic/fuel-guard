# Repair workers — the orchestrator closes truck problems and their paperwork · 2026-12-06

**Status:** PLAN, written 2026-12-06 on `origin/main`. **Owner rulings of 2026-12-07 are §4c (D-RW21–D-RW27) and §4d (D-RW28–D-RW30: every question ruled as recommended, and the pre-build audit's seven corrections); they win over §4–§7 where they differ. APPROVED FOR BUILD 2026-12-07.** It is built **switched off** (owner, 2026-12-06).
It is the third worker of the operations orchestrator, after idling and tires
(`OPERATIONS-ORCHESTRATOR-PLAN.md` v2). The harness, Shadow/on switch, turns, wakes, outbox and
driver channels are that plan's, and are not restated here. Shop search is
`docs/plans/maintenance/REPAIR-SEARCH-PLAN.md` (RS0–RS13). Writing to FleetPal extends
`docs/plans/maintenance/FLEETPAL-INTEGRATION-PLAN.md`.

**Owner direction, 2026-12-06, in their words:**
- *"System detects problem, system analyze and research problem, system solve the problem or communicate with
  drivers. That is our goal."* Same as idling and tires.
- *"The goal of our orchestrator is not reporting, we have enough reporting already, the point is automation of
  work."*
- *"We need to automatically upload invoices and receipts to work orders when the repair is done (pulled from
  email, we have some logic for this already)."*
- *"Involve AI in orchestration, but make sure we have real benefits from it with low risk."*
- *"Our maintenance manager is deciding on repair cost limits in coordination with the bosses."*
- *"We will build it on our end but it will be turned off."*

IDs in this file: **D-RW\*** (decisions), **Q-RW\*** (open questions), **RW-\*** (steps), **M\*** (measurements).
Progress goes in `orchestrator-log/`, one file per entry, named `<date>-RW-<step>-<what>.md`. It never goes in this
file's body.

---

## 0. What we build, in one paragraph

There are two workers on the orchestrator's harness.

**`repair_bills`** works in the back office. It does the job a person does today by hand, about 140 times a month:
a shop's bill arrives, and the person types a work order, a purchase order and an invoice into FleetPal, attaches
the PDF, and closes the work order (M2). The worker reads the bill from the mailbox and matches it to the unit, the
shop and any existing work order. Then it writes to FleetPal and completes the work order. It hands a person only
the bills it cannot match exactly.

**`repairs`** works on the road. A driver report, a stop lamp, a DVIR defect, a tire handoff or a message opens
the unit's breakdown case. The worker researches the case: codes, the unit's repair history, PM due, the load and
hours of service. It decides **can wait**, **shop now** or **tow**. Then it acts: a FleetPal issue, or a shop
picked from code's ranked list with an open work order and a message to the driver. Approval is asked only where
the spend limit says so. When the bill comes, `repair_bills` closes the loop on the same work order.

AI reads and judges. Code matches, limits, deduplicates and writes. There are no new pages: a person sees only what
the workers could not finish, on the Follow-ups desk row and the bell.

---

## 1. Measured facts this plan stands on

Production was read-only, org `86d6…769b`, on 2026-12-06. The FleetPal API facts come from the vendor's live
document (`GET https://openapi.fleetpal.io/v1/openapi.json`, 174 paths) on the same day.

### 1.1 How repairs reach FleetPal today

- **M1 — volume.** 185–340 FleetPal work orders a month (Jun–Nov 2026). Over the last 90 days there were
  **862**:
  - **427 outside-vendor** work orders, meaning they carry a `WORK_ORDER`-type purchase order;
  - 435 in-house, at the one FleetPal shop, "Silvicom, Inc".
- **M1, unit mix.** Of the 427 outside work orders, 271 are on trucks and 156 on trailers. All 427 resolve to one of
  our units through `fleetpal_units`.
- **M2 — outside repairs are typed in after the fact, from the bill.** Of 398 outside work orders that have an
  invoice (90 days):
  - **395 were created on or after the invoice date.** The median work order was created **6.9 days** after
    the invoice date, the 90th percentile 53 days after.
  - **379 were completed within an hour of being created.** The invoice was created in the same sitting (median
    0.0 h after the work order).
  - The work order's `started` date is a median **4.0 days** before its creation.
  - In-house work orders are created the day the work starts (median 0.0 days).
- **M3 — amounts.** Outside, standard invoices over 90 days (n = 399): median **$451**, 90th percentile
  **$1,656**, largest **$25,033**. There are 3–9 credit invoices a month.
- **M4 — the bill is already a PDF.** On 2026-11-18, 358 of the 365 invoices updated since 10-01 carried an
  attached file, a PDF on every one sampled (`fleetpal/invoiceFiles.ts` header). **So FleetPal holds about 400
  past bills, each beside the fields a person typed from it. That is the answer key (D-RW6).**
- **M5 — vendors are a long tail.**
  - About 300 distinct vendor locations in 90 days, most with one or two bills each.
  - Love's stores dominate, then TA/Petro, Southern Tire Mart and Rush. A few heavy suppliers stand out:
    Hankook Tire 27, MK Global Trading 19, PS Group 11.
  - One template per vendor cannot scale, which is the case for an AI read (D-RW3).
- **M6 — FleetPal's own issue/defect flow is barely used.** Jobs by source, all time: MANUAL 12,387,
  PM_SCHEDULE 2,220, ISSUE 244, DEFECT 65. Every job on an outside work order in 90 days carries a VMRS component
  (463 of 463), and the names are short ("hubcap", "Radar", "Jump start").
  `fleetpal_jobs.vendor_created_at` is null on every row (a staging gap, RW-F2).

### 1.2 What signals a problem today

- **M7 — 30 days of signals** (`samsara_warnings`):

  | Signal | Count | Units |
  |---|---|---|
  | Amber lamp | 509 | 110 trucks |
  | Stop lamp | 30 | 10 trucks |
  | ATIS lamp | 847 | 105 trailers |
  | Open DVIR | 30 | 19 units |
  | Samsara alert: battery near-dead, engine off | 288 | 31 |
  | Samsara alert: parasitic drain | 161 | 58 |
  | Samsara alert: TPMS low or leak | 115 | 27 |
  | Samsara alert: cranking voltage drop | 22 | 15 |

- **M8 — fault codes.** The lamp episodes of those 30 days carried 712 codes:
  - 438 (62%) are **maker-specific**;
  - only 231 (32%) come with a description. Samsara gives `description: null` for maker-specific SPNs.

  **We cannot explain most codes from data we hold.** The worker must say "maker-specific code — needs a scan"
  rather than guess (D-RW12).
- **M9 — signals rarely become a repair record.**
  - Of 51 open DVIRs 30–120 days old, **14 (27%)** had a work order on that unit within 7 days.
  - Within 72 h of creation, over 90 days: ATIS 79 of 947, amber lamp 19 of 510, stop lamp 2 of 30.

  M2's lag means those windows undercount. Even so, **the signal stream is not an answer key for "what should
  have been done."** The `repairs` worker's replay needs labels (D-RW13).
- **M10 — people barely use our messaging.**
  - 360 Chat carried **7 messages from 4 people** in 30 days.
  - The `communications` ledger has **0 rows ever**, and `driver_contact_consents` has **0 rows**.
  - `breakdowns` has **0 rows**: module `roadrepair` is off.

  The driver-reply and chat triggers are built but will carry nothing until the office and drivers are on them.

### 1.3 What already exists (on `origin/main`)

- **M11 — harness.**
  - `modules/ops` provides runner, turns (W1), wakes from the ledger (0719), call end (0725) and the global
    switch (0700).
  - Playbooks are loaded from `orchestration/opsRegistry.ts`.
  - Executors: `followups.open_case`, `messaging.notify_driver`, `messaging.call_driver`.
  - `ops_playbook_settings` has **0 rows**, so every playbook is in its default Shadow. Its `limits` column is
    jsonb: the spend limits live there, with no migration (D-RW9).
  - Runs in the last 7 days: idling 921, trailer_tires 55.
- **M12 — breakdown case (0681).**
  - Statuses: `open → shop_chosen → driver_sent → in_repair → closed`.
  - `opened_from`: `follow_up | unit_page | list | driver_app`.
  - One open case per unit (unique index).
  - It already has `fleetpal_work_order_id`, `chosen_shop_id` and close reasons.
  - Module `roadrepair` (0682) is off.
  - The driver app's "Report breakdown" opens it (S8a), hidden.
- **M13 — repair shops.**
  - `repair_shops` has 2,744 rows: 1,363 exact, 436 approximate, 165 city-level, 780 with no precision yet.
  - Most rows carry a phone.
  - `fleetpal_vendor_locations` holds the exact FleetPal vendor stores (RS1).
  - "Used before" comes from FleetPal repairs (RS3).
  - Not built: Overture (RS4), the search engine (RS6), the screen (RS7).
- **M14 — mail.**
  - `lib/graphFolder.ts` reads one named folder, read-only, PDFs through `$value`.
  - `fuel-spend/pilotBillMail.ts` is the bill-from-email pattern: a per-message ledger (0644), SHA-256 dedupe,
    retry only `failed`.
  - The broker `mail_gateway_*` tables have 0 rows (off).
  - ⚠ The Microsoft 365 app's mailbox restriction (Application Access Policy) was never recorded as applied, so its
    `Mail.ReadWrite` may reach every company mailbox. This is Q-RW2.
- **M15 — document reading.**
  - `modules/document-reading` reads stored bytes under a **profile** (`intakeStoredBytes` → `readOfBytes`) with
    per-field evidence.
  - The roadside report (IC10) is a consumer of this exact path.
  - A repair bill becomes one more profile (D-RW4).
- **M16 — FleetPal writes we will use.**

  | Call | Required fields |
  |---|---|
  | `POST /v1/work-orders` | `unit, status, priority, repair_priority_class`; optional `vendor_location, description, started, po_number, …` |
  | `POST /v1/jobs` | `work_order, name, component` (VMRS) |
  | `POST /v1/purchase-orders` | `shop, vendor_location` |
  | `POST /v1/purchase-order-invoices` | `purchase_order, number, date, amount` |
  | `POST /v1/purchase-order-invoices/{id}/attachments` | multipart `file` |
  | `POST /v1/work-orders/{id}/complete` and `/close` | — |
  | `POST /v1/issues` | `unit, name, component, priority` |

  - **FleetPal accepts no idempotency key**: no header parameter on any path. Its only idempotency key is the
    webhook delivery id.
  - Look-up filters exist: invoices by `purchase_order` + `number`; purchase orders by `work_order`; work orders by
    `unit` + `updated_after`.
  - Our client attempts a write **once** (`fleetpal/client.ts:133`). Today it writes only webhook subscriptions.
  - **Whether our live key's role may write work orders and invoices is untested** (Q-RW3).

---

## 2. Words (every chat uses these)

| Word | Meaning |
|---|---|
| **Bill** | A shop's invoice or receipt, as a PDF or image, arriving by email |
| **Bill read** | The AI's structured read of one bill, with per-field evidence (D-RW4) |
| **Match** | Code's answer to "which unit, which vendor store, which existing work order/PO/invoice" (D-RW5) |
| **Paperwork** | The FleetPal records one bill needs: work order + job(s) + PO + invoice + attachment + completion |
| **Case** | The unit's breakdown case (`breakdowns`, 0681): one open per unit |
| **Outcome** | The `repairs` worker's choice: `can_wait` · `shop_now` · `tow` · `not_a_repair` |
| **Hand-off** | What a person gets when a worker stops: a Follow-ups desk row + a bell, with the reason in one line |

---

## 3. How it works

```
EMAIL (bills folder) ─► detector: one run per new bill (ledger, SHA-256 dedupe)
                          │
                          ▼  repair_bills worker
   read bill (AI, profile repair_bill) ─► arithmetic check (code) ─► match (code)
                          │
     exact + within limit ─┼─► fleetpal.* actions (outbox → look-up → write) ─► complete WO ─► case closed
     anything else ────────┴─► hand-off on the desk (why, what it would have written)

SIGNALS (driver app report · stop lamp + codes · DVIR · tire hand-off · driver reply · 360 Chat)
                          │
                          ▼  detector: open or update the unit's ONE case
                          ▼  repairs worker
   research tools: codes · FleetPal history/comebacks · PM due · open issues · load/HOS · position
                          │
   can_wait  ─► fleetpal.create_issue + tell driver                       (auto)
   shop_now  ─► ranked shops (code, RS6) → AI picks → WO open at store → message driver (auto ≤ limit)
   tow       ─► prepared, one click                                       (approve)
                          │
   bill arrives later ─► repair_bills matches the OPEN work order ─► attach, complete ─► case closed
```

---

## 4. Decisions (D-RW1–D-RW20)

### Shape

- **D-RW1 — Two workers, one harness, bills first.**
  - `repair_bills` is built and proven first. It replaces measured manual work (M2), its answer key already exists
    (M4), and its failure is contained: a wrong match goes to a person, not a truck.
  - `repairs` follows. Both are playbooks under `apps/api/src/orchestration/playbooks/<key>/` with cards in
    `packages/shared/src/ops/playbooks/`, exactly like idling and tires.
- **D-RW2 — The bill is the trigger, and the paperwork is the job.**
  - The `repair_bills` detector opens one run per new bill message.
  - It never waits for a work order to exist. Per M2, today the bill comes first.
  - When a work order is already open (opened by `repairs`, or by a person), the match finds it and only the
    remaining paperwork is written.

### AI vs code (the owner's "real benefit, low risk")

- **D-RW3 — AI does three things only.**
  1. Reads the bill.
  2. Reads a free-text report from a driver or dispatcher into case facts.
  3. Chooses the `repairs` outcome and one shop **from code's ranked list**.

  Everything that decides *where money is recorded or spent* is code: matching, amounts, dedupe, limits, the
  FleetPal write. This amends REPAIR-SEARCH-PLAN **D-IRS5** ("no AI in the critical path") for (3) only, and
  that amendment needs the owner's ruling (Q-RW6). Licence red lines stay: no HERE, Google or TruckDown content
  ever enters a model (REPAIR-SEARCH §1). The AI sees our tables, FleetPal, Samsara and Overture only.
- **D-RW4 — A bill is read through `document-reading` with a new profile, `repair_bill`.**
  - Bytes go in by `intakeStoredBytes`, the read comes back by `readOfBytes` (M15).
  - It carries the same evidence model, the same cache and the same model tiering, rather than a second reader.
  - Fields:
    - vendor: name, street, city, state, phone, store number;
    - invoice: number, date;
    - our references: PO/WO number if printed;
    - the unit: unit number, VIN, odometer;
    - lines: type labor/part/fee/tax/tow/discount, description, quantity, amount;
    - the total;
    - complaint/cause/correction text.
  - **Arithmetic is checked in code** with the existing `arithmeticWitness`: lines + tax + fees = total. A bill
    that does not add up is never written. It is handed off.
- **D-RW5 — Matching is a code ladder, stop at the first exact rung, never guess.**

  | # | What | Result |
  |---|---|---|
  | 1 | **Duplicate:** the same SHA-256 already settled, or invoice `number` already on a FleetPal PO for that vendor store | settle `duplicate` |
  | 2 | **Unit:** a VIN that passes its check digit and matches `fleetpal_units.vin` exactly, else a unit number matching exactly one `fleetpal_units.number` | — |
  | 3 | **Vendor store:** FleetPal vendor location by store number (chains), else phone (E.164 exact), else street + ZIP exact | — |
  | 4 | **Existing paperwork:** an open WO on that unit with a PO at that store (from `repairs` or a person) → attach to it; a PO/WO number printed on the bill must equal it | attach to existing |
  | 5 | Nothing open | create new paperwork |

  - Rungs 2–4 never create anything. No unit, two candidate units, or no store means **hand off**, with what was
    found.
  - **Vendors are never created by a worker.** A new shop is a person's act in FleetPal; the next sync makes the
    store available.
- **D-RW6 — Proof is a replay against FleetPal's own history, before anything is switched on.** No Shadow report.
  - The corpus is every outside invoice with an attached PDF (about 400 in 90 days; M2, M4).
  - Input: the PDF. Answer: what a person typed: unit, vendor location, invoice number, date, amount, job
    components.
  - Scored per field in a test (`repairBills.replay.test.ts` over recordings), not on a page.
  - A **wrong write** is any field the worker would have written that differs from the person's. Each write class
    goes `on` only when its replay shows **0 wrong writes** and the owner accepts the hand-off rate (Q-RW8).
    Classes that cannot reach 0 stay `approve`.
- **D-RW7 — Fixtures are anonymised; bills stay out of git.** The repo is public.
  - The exporter keeps PDFs in a gitignored local directory and commits only anonymised field sets and the
    model's recordings. This is the ORC-I0 `corpus.ts` pattern, and the anonymisation gate applies.
  - CI replays recordings. A live re-score is a script a person runs.

### Writes

- **D-RW8 — Every FleetPal write is an ops action with a `fleetpal.*` executor.**
  - Actions: `create_work_order`, `create_job`, `create_purchase_order`, `create_invoice`, `attach_invoice_file`,
    `complete_work_order`, `create_issue`.
  - The outbox row is written before the call (the runner's existing order). FleetPal has no idempotency key
    (M16), so **every create first looks up**: invoice by PO + number, PO by work order, work order by unit +
    `updated_after` + our marker in `description`.
  - **On a timeout, look up before any retry; never retry blind.** This keeps `client.ts:133`'s "once" rule.
  - Each executor reports the FleetPal id it wrote, and the run records it.
- **D-RW9 — Risk classes and spend limits.** Limits live in `ops_playbook_settings.limits` (jsonb, exists, M11):
  `repair_bills.autoMaxAmount`, `repairs.autoMaxEstimate`, `repairs.towAlwaysApprove = true`. The maintenance
  manager fills them in (Q-RW5). **Until a limit is set, its classes are `approve`.**

  | Action | Class |
  |---|---|
  | Attach file to an existing invoice | `auto` |
  | Create invoice on an existing PO, amount ≤ limit | `auto` |
  | Create a full paperwork set (rung 5), unit + store exact, amount ≤ limit, not a credit | `auto` |
  | Credit invoice, amount > limit, or arithmetic failed | `approve` / hand-off |
  | Complete/close WO when every PO on it is invoiced | `auto` |
  | `create_issue` (can_wait) | `auto` |
  | Open WO at a chosen store (shop_now), estimate ≤ limit | `auto` |
  | Tow, out of service, estimate > limit | `approve` |

- **D-RW10 — Job components come from our VMRS table, never free text.** The AI proposes a component from
  `fleetpal/vmrs.ts` / `componentCodes.ts`. A component outside that table means hand-off. The replay scores the
  component against the person's (M6: every outside job has one).
- **D-RW11 — We keep the bill's bytes only as document-reading keeps any source.** The ledger holds message id,
  SHA-256, outcome and FleetPal ids. FleetPal holds the file of record (it is attached). No second copy is made
  for display: the work order drawer already reads FleetPal's file live (D-FP28).

### The road worker

- **D-RW12 — Research tools say what they do not know.**
  - Codes: a standard SPN/FMI with Samsara's description is explained. A maker-specific code (62%, M8) is
    reported as "maker-specific — needs a scan" plus its module and FMI text.
  - No fault-code database is bought or scraped in this plan (Q-RW10).
  - Other tools: FleetPal history on the same VMRS system for 30/90 days (comebacks), PM due (`pmDue.ts`), open
    issues/defects, the load (loaded, reefer, hazmat, appointment), HOS left, position and its age. All read
    through existing readers.
- **D-RW13 — The `repairs` replay is labelled, not derived.** M9 shows signals rarely map to a work order, so
  "what should have happened" needs a person's label on a sample. This is the ORC-I0 labelling-sheet pattern.
  Claude may draft labels; a person confirms them (D-ORC88, D-ORC112: labels count only once a person confirmed them).
- **D-RW14 — Driver messages go through `messaging.notify_driver`** (app + SMS, consent-gated), as idling.
  Nothing is sent through Samsara. REPAIR-SEARCH D-IRS8/Q-IRS11 ("send through Samsara") are superseded by the
  2026-12-02 channel ruling. Until consents exist (M10: 0 rows), `repairs` can still act on FleetPal and the case,
  and its driver message is held by the existing consent rail.
- **D-RW15 — Detectors only open or update the unit's ONE case** (0681's unique index). A second signal adds an
  event, never a second case. `breakdowns.opened_from` gains values for the new sources (migration, RW-R1).
- **D-RW16 — Shop choice uses REPAIR-SEARCH RS6's ranked list.** The worker cannot name a shop that is not on it.
  "Open now / can do it" is never claimed from data; only a call proves it (RW-V1, later).

### Process

- **D-RW17 — No new pages.** A hand-off is a Follow-ups case (`followups.open_case`, category `maintenance`,
  rule `play:repair_bills:<reason>` / `play:repairs:<reason>`) plus the bell to whoever holds maintenance-manage.
  The roles come from the section × role matrix, never a hand-written list.
- **D-RW18 — Built off, switched per worker per org** (`ops_playbook_settings.mode`). `roadrepair` stays off until
  the owner switches it on. The bills mailbox is read only once Q-RW1 and Q-RW2 are answered.
- **D-RW19 — Measure work done, not activity.** Each week: bills settled with no person (and their share),
  hand-offs by reason, FleetPal writes later corrected by a person (from the sync), and cases closed with no
  person. This goes in the weekly numbers the orchestrator already sends (D-ORC58). There is no new report.
- **D-RW20 — Lanes own files (§7).** Two lanes never edit one file on the same day. The coordinator owns
  `opsRegistry.ts`, this plan, and migration merges.

---

## 4c. Owner rulings, 2026-12-07 (D-RW21–D-RW27)

The owner answered Q-RW1, Q-RW3 and Q-RW4, and reframed Q-RW5. Each decision below amends the earlier text where
it says so. Where §4–§7 above disagree with this section, **this section wins**.

**D-RW21 — Bills arrive at `thomas@silvicominc.com`** (maintenance; answers Q-RW1). This is the first mailbox
with the `repair_bills` purpose (D-RW22).

**D-RW22 — One editable list of mailboxes that 360 reads, each mailbox tagged with what it is read for.**
- The owner, 2026-12-07: *"for a couple of features we will read messages from users' emails, Dispatch and Thomas
  (Maintenance), but we should be able to add and edit the email list we want to read messages from."*
- **The list lives in the mail gateway**, which is built, isolated and holds its own scoped Microsoft badge
  (BROKER-MAIL-READER-PLAN). It does not live in a second reader.
- **Purposes:**
  - `broker_mail`: dispatchers, as today;
  - `repair_bills`: Thomas, from this plan.
  - A later feature adds a purpose. It never adds a second list.
- **Who are the rows** (recommended answer to Q-RW11):
  - Dispatchers stay **derived** as D-BMR5 says, so a new dispatcher is read without anyone remembering to add
    them.
  - Any other mailbox is **added by the admin** with its purpose.
  - Any mailbox, derived or added, can be **removed** by the admin. This generalises
    `mail_gateway_config.excluded_user_ids`.
- **Where:** the existing Settings › Broker mail page gains the list editor and is renamed *Mail reading*. No new
  page.
- This amends **D-BMR5** ("no address typed"): an address may now be typed, by an admin only, and every change is
  an audited row.
- **The 360 list can never read wider than Microsoft allows.** The gateway's badge reaches only the mailboxes IT
  put in its mail group (RBAC for Applications scope, D-BMR14). Adding a mailbox in 360 therefore has two halves:
  1. the admin adds it in 360;
  2. IT adds it to the mail group.

  Until both are done, the D-BMR14 probe shows the admin *"Not connected — ask IT to add thomas@… to the mail
  group"*. The second half is the safety, and it is deliberate.

**D-RW23 — Bills are read by the mail gateway, not by the API's older Graph app.**
- The gateway gains exactly one new Graph call: list a message's attachments, then fetch a PDF or image attachment's
  bytes.
- It is allowed **only for mailboxes whose purpose is `repair_bills`**. A unit test proves a `broker_mail` mailbox
  is refused before any request.
- This amends **D-BMR4** ("no attachments") for that purpose alone.
- The bytes go to document-reading (`intakeStoredBytes`, D-RW4). The per-message ledger (`repair_bill_mails`,
  RW-B3) keys on `internetMessageId` + SHA-256, as `pilot_bill_mails` does.
- **Q-RW2 (restrict the API's older app) no longer blocks bills.** It still matters for EFS and Pilot. The owner
  is handling it (2026-12-07).

**D-RW24 — A work order is created in 360 first, and FleetPal sees it only after a person approves it.**
- The owner, 2026-12-07: *"we should first create a WO on 360 and after Maintenance (or dedicated person, or person
  we assign) approve, then WO will be open on FleetPal."*
- This answers Q-RW4 (the work order is opened when the truck goes to the shop) and replaces D-RW9's `auto`
  classes for FleetPal writes. **In phase 1 no FleetPal record is written without an approved 360 work order.**
- **The 360 work order** (`repair_work_orders` + append-only `repair_work_order_events`):
  - Owner module: `maintenance`. It is the office's record; FleetPal is a collector and writes no table it does not
    own (D-FP2).
  - Fields:
    - unit;
    - FleetPal vendor location (or "our shop");
    - job lines, each with a VMRS component (D-RW10) and a description;
    - estimate;
    - when it came from a bill: invoice number, date and amount, plus the bill's SHA-256 and document-reading
      source;
    - source: `bill · case · person`;
    - who drafted it (a worker run or a person);
    - who approved it, and when;
    - the FleetPal ids once written.
  - Statuses: `draft → awaiting_approval → approved → in_fleetpal → completed`, plus `rejected` and `cancelled`.
  - It moves only through versioned functions, like `act_on_breakdown` (0681). Each move is an event row with its
    person.
- **Who drafts it:**
  - the `repair_bills` worker from a bill;
  - the `repairs` worker from a case at `shop_now`;
  - a person by hand.
- **Approve** enqueues one ops action, `fleetpal.open_work_order` (lane F). It writes the work order, jobs, PO and,
  for a bill, the invoice, the attachment and the completion, then records each FleetPal id. The lookup-first rule
  of D-RW8 is unchanged.
- **Reject** needs a reason. A rejected bill draft becomes a hand-off.
- **Where people see it:**
  - the existing **Open work orders** page (`/shop/work-orders`, surface `maintenance.work-orders`) lists the 360
    work orders waiting for approval at the top, with Approve, Edit and Reject;
  - the approver gets the bell plus a Follow-ups desk row (D-RW17).

  No new page.
- **A bill that arrives for an already-approved work order** attaches with no second approval **only when its
  total is at or below the approved estimate**. Otherwise the 360 work order goes back to `awaiting_approval`
  showing both amounts (Q-RW13).

**D-RW25 — Who approves is a named permission: `maintenance.approve_work_orders`.**
- It is listed on Settings → Permissions like `notes.manage_all`.
- It ships to the admin and to **every role that manages Maintenance**, derived from the matrix (the
  `roster.home_time` pattern), never from a hand-written role list.
- The owner's *"or a dedicated person, or a person we assign"* asks for a **per-person** grant. Today named
  permissions are per role only (`rolePermissions.ts`, the `dispatch.broker_mail_all` note: "per person would need
  per-person named grants, which nothing has yet"). The candidate answers are in Q-RW12.

**D-RW26 — FleetPal write access is the owner's step this week.**
- The owner asks FleetPal for API write permission (2026-12-07).
- RW-F0 (the spike) starts only once FleetPal confirms. It then runs on one test unit, with each request shown to
  the owner first (Q-RW3 as before).
- Until then, lane F builds the executors against a recorder (F1). Nothing is sent.

**D-RW27 — "Spend limits" (Q-RW5) explained, and mostly retired.**
- Q-RW5 meant **money** limits, not speed: the dollar amount below which the system could act without asking a
  person.
- Under D-RW24 every work order is approved by a person, so **phase 1 needs no dollar limit**. Q-RW5 is withdrawn.
- One money rule remains: a bill above its work order's approved estimate goes back to the approver (D-RW24,
  Q-RW13).
- A dollar limit returns only if the owner later wants small bills approved automatically. That would be a new
  question with the replay's numbers behind it.

### Steps added or changed on 2026-12-07 (these replace the §5 rows they name)

| Step | Lane | What | Waits on | Proven by |
|---|---|---|---|---|
| **RW-W1** | W | **Migration:** `repair_work_orders` + `repair_work_order_events` (RLS, append-only events, versioned move functions `draft_/act_on_repair_work_order`). Permission `maintenance.approve_work_orders` in `EDITABLE_PERMISSIONS`, derived to roles that manage Maintenance | — (starts now) | Matrix: only an approver's move reaches `approved`; every move writes an event with its person; a closed or rejected order refuses moves; org isolation (`rls.test.mjs` seeder pins the new tables) |
| **RW-W2** | W | API + the **Open work orders** page: 360 work orders waiting for approval on top, with Approve, Edit and Reject (reason). *(D-RW31: no bell or desk row — approvers see the waiting orders on Open work orders itself; shipped PR 3144)* ~~Bell + desk row~~ to approvers. Approve enqueues `fleetpal.open_work_order` (an executor stub until F1) | W1 on staging | Route tests org-scoped (`expectOrgScoped`); e2e-apply spec on the page; desk + phone screenshots in the PR (design check) |
| **RW-W3** | W | Per-person grants of named permissions (Q-RW12 (a)), if the owner rules (a) | Q-RW12 | Matrix + route tests: a person granted by name passes the same check a role does |
| **RW-M1** | M | **Migration:** the mail gateway's mailbox list becomes editable with purposes (D-RW22): derived dispatchers + admin-added rows + admin removals, all audited. `mailgw_begin_cycle` returns each mailbox **with its purposes** | — (starts now) | Matrix: an added mailbox appears in the cycle list with its purpose; a removed derived one does not; only the admin's door writes |
| **RW-M2** | M | Settings › Broker mail → **Mail reading**: the list editor and each mailbox's Graph state ("Not connected — ask IT to add …"). Gateway: the attachment call for `repair_bills` only (D-RW23); the attachment bytes passed to the API's bill intake | M1 on staging | Gateway unit test: the allowlist holds exactly one new shape, refused for a `broker_mail` mailbox before any request; route + e2e tests; screenshots |
| **RW-B3** | B | *(replaces §5's B3)* `repair_bill_mails` ledger (migration) + the intake that receives the gateway's bytes, opening one run per message | M2's handover contract | Matrix on the ledger; the same PDF twice settles once |
| **RW-B4** | B | *(replaces §5's B4)* `repair_bills` worker: its output is a **360 work order draft** (`awaiting_approval`) with invoice + file, or an attach to an approved one ≤ estimate. It never writes FleetPal itself | B1–B3, W1 | Replay: 0 wrong fields on the drafts; Shadow writes no draft |
| **RW-F1** | F | *(changed)* The executors, plus the composite `fleetpal.open_work_order` (D-RW24), run only from an approved 360 work order | F0 **or**, until FleetPal grants writes, recorder only | As §5. Plus: an executor called for a work order that is not `approved` refuses |
| **RW-R4** | R | *(changed)* `shop_now` drafts a 360 work order at the chosen store, and the case moves to `shop_chosen`. The driver is sent only after approval, then the case moves to `driver_sent` | R3, S1, W2 | Replay + e2e |

**Lanes (replace §7's table rows for the new lanes):**

| Lane | Chat | Owns (may edit) |
|---|---|---|
| **W** 360 work orders | 5 | `apps/api/src/modules/maintenance/workOrders/**`, the `repair_work_order*` migrations, `packages/shared/src/repairWorkOrderContract.ts`, the `maintenance.approve_work_orders` entry in `rolePermissions.ts`, the Open work orders page (`apps/web/src/features/maintenance/**` work-orders view only) |
| **M** mail list | 6 (or lane B's chat after B2, if the owner prefers fewer chats) | `apps/mail-gateway/**`, `apps/api/src/modules/broker-mail/**` (the admin list only), the mailbox-list migration, the Settings › Mail reading page |

### New open questions

- **Q-RW11 — Who is on the mail list.**
  - (a) Only typed rows, seeded once from today's derived dispatchers.
  - (b) Dispatchers stay derived, and the admin adds and removes any mailbox.

  *Rec:* **(b)**. A typed copy of the dispatcher list would go stale the day a dispatcher is hired; that is
  CLAUDE.md's "a copy is a workaround with a delay fuse".
- **Q-RW12 — "A person we assign" as an approver.**
  - (a) Per-person grants of named permissions, built once as a general capability (one table, read by the same
    permission check), so every named permission can be given to a person.
  - (b) Per role only: the owner makes an "Approver" role.
  - (c) A per-feature approver list like `efs_card_control_approvers`.

  *Rec:* **(a)**. (c) would be a second pattern for the same question, and the broker-mail note already names the
  gap. Cost: one migration plus one Settings → Permissions change, about one lane-day (RW-W3).
- **Q-RW13 — A bill above the approved estimate.** *Rec:* any amount above it goes back to the approver with both
  figures (0% tolerance). The owner may set a tolerance later.

### Answered or changed

- **Q-RW1:** answered (D-RW21).
- **Q-RW2:** no longer blocks bills (D-RW23); the owner is handling it.
- **Q-RW3:** waits on FleetPal granting write access (D-RW26).
- **Q-RW4:** answered (D-RW24).
- **Q-RW5:** withdrawn (D-RW27).
- **Q-RW6** to **Q-RW10:** open, as written above.

---

## 4d. Owner go-ahead and the pre-build audit, 2026-12-07 (D-RW28–D-RW30)

**D-RW28 — The owner rules every open question as recommended.** Owner, 2026-12-07: *"Yes build as recommended and
proposed, making sure that all solutions are assumptions free."*

| Question | Ruling |
|---|---|
| **Q-RW6** | The AI may choose among code-ranked shops. REPAIR-SEARCH D-IRS5 is amended for that choice only. The licence red lines are unchanged |
| **Q-RW7** | Hand-offs go to holders of maintenance-manage, from the matrix. Dispatchers also get hand-offs on their own trucks |
| **Q-RW8** | A class goes `on` with 0 wrong writes on the full replay and hand-offs ≤ 30% in the first month |
| **Q-RW9** | A credit invoice is always a hand-off in phase 1 |
| **Q-RW10** | No fault-code database in this plan |
| **Q-RW11** | (b): dispatchers stay derived; the admin adds and removes any mailbox |
| **Q-RW12** | (a): per-person grants of named permissions, built once as a general capability (RW-W3) |
| **Q-RW13** | Any amount above the approved estimate goes back to the approver (0% tolerance) |

Q-RW3 stays open: the test write waits for FleetPal's write access (D-RW26) **and** a test unit (A5).

**D-RW29 — The pre-build audit.** Every claim the lanes will build on was checked against `origin/main` (newest migration 0731)
and production (read-only) on 2026-12-07. Five claims in §4–§4c were wrong or incomplete. Each correction below
replaces the text it names.

- **A1 — `arithmeticWitness` cannot check a bill.**
  - It is the BOL weight-and-count witness. It takes two readers' `ShippingDocument`s, and `judgeWeights` and
    `judgeCounts` work on `grossWeightLb` and `netWeightLb` (`document-reading/evidence/arithmeticWitness.ts:62`).
  - D-RW4's "with the existing `arithmeticWitness`" is withdrawn. The bill check is a **new pure function** in
    `packages/shared` (lane B), `repairBillArithmetic`:
    - lines + fees + tax − discounts = total, within $0.01 per printed line;
    - it returns "adds up / does not / cannot tell".
  - Only "adds up" may be drafted without a hand-off.
- **A2 — a new profile needs a migration.**
  - `document_reads.profile` has a CHECK listing exactly four profiles: `shipping_document`,
    `roadside_inspection_report`, `compliance_paper`, `mvr_report`.
  - `repair_bill` therefore means two things:
    1. an entry in `DOCUMENT_PROFILES` (`packages/shared/src/documentReadingContract.ts`);
    2. **a migration widening that CHECK.** This is a changed CHECK, so the first code that writes the profile
       ships in a later merge (`lint:migration-ordering`).
  - New step **RW-B1a** (lane B, migration only).
- **A3 — the mail gateway has never run in production.**
  - On 2026-12-07 production had `mail_gateway_config` 0 rows, `mail_gateway_mailboxes` 0, `mail_gateway_cycles`
    0, `broker_mail_messages` 0.
  - It waits on IT's P0 in BROKER-MAIL-READER-PLAN (badges, scope groups, canary). Simo's list has been written since
    2026-11-24.
  - **So reading Thomas's bills live waits on P0.** This is new blocker **RB7**, and the owner is handling it
    ("I am working on it", 2026-12-07).
  - Nothing else waits on it: the replay corpus comes from FleetPal's own invoices (RW-B0), not from mail.
  - The older Graph app (EFS, Pilot) does run in production (`pilot_bill_mails` 3 rows). It is **not** used for bills,
    so bills never go around the scoped gateway (D-RW23).
- **A4 — how a bill's bytes leave the gateway.**
  - The gateway holds only a Postgres login: role `mail_gateway`, door functions, `statement_timeout 15s`,
    `connection limit 3` (0643; `apps/mail-gateway/src/lambda.ts:47`). It holds no storage key, on purpose
    (D-BMR15).
  - D-RW23 never said how the bytes reach document-reading. That is now **Q-RW14**:
    - (a) a new door function `mailgw_record_attachment` writes the bytes into a short-lived
      `mail_attachment_inbox` table (bytea; size cap 25 MB, matching `graphFolder.ts`'s `MAX_PDF_BYTES`; one row
      per message × attachment SHA-256; purged once intake has taken it). An API worker moves the bytes into
      document intake (`intakeStoredBytes`) and opens the bill run.
    - (b) give the gateway a storage key. This widens the one isolated credential D-BMR15 keeps small.
    - (c) have the API's older Graph app read Thomas's folder. That is a second, unscoped reader.
  - *Rec and coordinator's ruling under D-RW28:* **(a)**.
  - RW-M2 must prove a 25 MB attachment lands inside the role's 15 s timeout. If it does not, only that function gets
    a longer `statement_timeout`, which is named in its migration.
  - The largest bill-like PDF measured so far is 4.3 MB (Pilot INV-59656).
- **A5 — FleetPal has no test unit.**
  - No `fleetpal_units` row has "test" in its number or name (2026-12-07).
  - RW-F0 needs a person to **create one test unit in FleetPal** (owner list, §8).
- **A6 — how a per-person grant fits the existing check.**
  - A named permission is answered by `effectivePermission(role, key, grants)`, over grants that
    `loadPermissionGrants` reads from `org_role_permissions` on every request (`org/namedPermissionGate.ts`).
    Production holds 0 rows there, so every role is on its defaults.
  - RW-W3 adds the person's own grants to **that same read and that same function**, so every gate
    (`requireNamedPermission`, its boolean twin, `callerPermissions`) answers per person with no second check.
  - A narrowed API token is still refused (D-API18).
- **A7 — migration numbers.** Main's newest is `0731_trailer_air_days.sql`; production is at `0730`. **The next free
  number is 0732.** Lanes re-check before every push.

Checked and true (kept as written):
- `ops_playbook_settings.limits` is jsonb.
- Follow-ups cases with `play:<key>:<reason>` rule keys in category `maintenance` already exist in production
  (`play:trailer_tires:limit_breach`).
- `/shop/work-orders` is surface `maintenance.work-orders`.
- `intakeStoredBytes` and `readOfBytes` are exported by document-reading.
- `pilot_bill_mails` (0644) is the ledger pattern.
- FleetPal's write paths and required fields (M16) come from the live document, 2026-12-06.

**D-RW30 — Steps added or changed by the audit** (these replace the §5/§4c rows they name):

| Step | Lane | What | Waits on | Proven by |
|---|---|---|---|---|
| **RW-B1a** | B | **Migration only:** `document_reads.profile` CHECK gains `repair_bill` | — | Matrix: a `repair_bill` read inserts; an unknown profile is still refused |
| **RW-B1** | B | *(changed)* `repair_bill` in `DOCUMENT_PROFILES`, its schema, prompt, criticality, plus `repairBillArithmetic` in shared | B0, B1a **on staging** | Replay per-field rate logged; arithmetic unit tests: adds up, off by a cent per line, missing tax line → "cannot tell", every non-adding fixture refused |
| **RW-M1** | M | *(changed)* adds `mail_attachment_inbox` + `mailgw_record_attachment` (Q-RW14 (a)) to the mailbox-list migration | — | Matrix: only `mail_gateway` writes the inbox, only for a `repair_bills` mailbox; a second write of the same SHA-256 is a no-op; `rls.test.mjs` pins the table |
| **RW-M2** | M | *(changed)* plus the 25 MB timing proof (A4) and the API worker that moves inbox bytes into intake and purges the row | M1 on staging | Recorder test: inbox row → intake → purged; a failed intake keeps the row for retry |

**Blockers added to §8:**

| # | Blocker | Removed by | Owner action? |
|---|---|---|---|
| RB7 | The mail gateway has never run in production; it waits on IT's P0 | P0 done by IT (Simo) | Yes, in progress |
| RB8 | No FleetPal test unit for RW-F0 | A person creates one in FleetPal | Yes |

---

## 4e. Coordinator rulings during the build, 2026-12-07 → 2026-12-09 (D-RW31–D-RW58)

D-RW31–D-RW40 were ruled on the evening of 2026-12-07. Until now they were written only in the lane brief, which is
kept outside git. They are recorded here word for word in substance. D-RW41–D-RW43 were ruled on 2026-12-08 from
measurements on `origin/main` 2ce8b0403. **Where a ruling here differs from §4–§4d, this section wins.**

- **D-RW31 (W) — Approve does not enqueue anything. A playbook plans the FleetPal write.**
  - The engine has no door that lets a route enqueue an action. An action runs only as a planned step of a loaded
    playbook: `runner.ts` fails a run with no playbook (`no_playbook`) and an action the playbook does not
    declare (`undeclared_action`).
  - So RW-W2 shipped Approve and Reject as moves of the 360 order alone, each writing its event (PR 3144).
  - **RW-W4** (PR 3148) adds the `repair_work_orders` playbook. Its subject is the 360 order, and it plans
    `fleetpal.open_work_order` once the order is `approved`.
  - Its sweep finds every order waiting for approval or approved, so an approval is never lost to a crashed route
    or a deploy.
  - It is not wired yet. The registry and sweep lines land with RW-F1 (D-RW41).
- **D-RW32 (F, W) — the 360 approval IS `fleetpal.open_work_order`'s confirmation.** No second desk confirm. The
  executor proceeds only when all of these hold:
  - the order is `approved`;
  - the order names its approver;
  - the approved `version` equals the order's current version. An edit after approval sends the order back to
    `awaiting_approval` (D-RW27).

  *How the approval reaches the engine is ruled by D-RW41, which replaces this ruling's "passed as the action's
  approver".*
- **D-RW33 (W, migration 0742, RW-W1b) — FleetPal's three required fields live on the 360 order.**
  - Three columns on `repair_work_orders`: `priority` (`HIGH|MEDIUM|LOW`), `repair_priority_class`
    (`SCHEDULED|NON_SCHEDULED|EMERGENCY`) and `started` (timestamptz).
  - The value sets are FleetPal's live-spec enums (`WorkOrderPriorityEnum`, `RepairPriorityClassEnum`), read from
    the spec, never invented.
  - All three may be empty on a draft, but **Approve is refused while any is empty**. The drawer shows them as
    required pickers.
  - A drafter may PROPOSE values but never sets a default; the approver confirms. Lane R's breakdown proposes
    `EMERGENCY`. A bill proposes `NON_SCHEDULED` only if the bill says so.
  - `started` is when the work began: a bill's work date if one is printed, else the approver enters it.
  - `bill.sha256` and `bill.documentSourceId` join `RepairWorkOrderDto`. Their columns already exist in 0737.
  - The new columns' first READER (F1's use, the drawer) merges only after 0742 is on staging.
- **D-RW34 (F) — lane F may add a multipart send to `fleetpal/client.ts`.** It makes one attempt and returns the
  same error shape as the other writes. Lane F may also extend the FleetPal contract gate to request schemas, in
  its own PR. Nobody else touches `client.ts` meanwhile.
- **D-RW35 (F, B) — bill bytes.**
  - Lane F declares the port `readBillBytes(orgId, documentSourceId) → bytes + sha256`.
  - Lane B implements it in RW-B3 from document intake's stored file.
  - The coordinator wires both in `opsExecutors`; lanes put the registry lines in their PR bodies.
- **D-RW36 (F, R) — `fleetpal.create_issue` for a "can wait" case also needs a person.** Nothing reaches FleetPal
  without a person's approval in 360 (D-RW24).
  - The executor takes `{ breakdownId, approvedBy }`. It refuses unless an approving person holds
    `maintenance.approve_work_orders`.
  - A person's approval of the proposed issue on the breakdown case (RW-R3b, 0753) is that approval — not RW-R4.
  - An issue needs no work order. *How that approval reaches the engine follows D-RW41's `record_approval`, with
    the breakdown case as the record.*
- **D-RW37 (B) — a bill with nothing open is a HAND-OFF in phase 1.**
  - This was RW-B2's recommendation, and it is measured: 25 of 25 "create" picks were the wrong unit.
  - Revisit only with a replay that shows create picking right.
- **D-RW38 (R, migration 0746 (was 0741, D-RW45), RW-R1c) — `open_breakdown_as_policy` v2.**
  - A signal whose `source_kind` + `source_id` is already on ANY of the unit's cases (open or closed) returns that
    case with `{created:false, recorded:false}`. A person's close stands.
  - RW-R1b's detectors (PR 3142, merged unwired) are NOT wired until 0746 is on staging.
- **D-RW39 (R, S) — lane R writes `openBreakdownAsPolicy(admin, orgId, policy, input)` in
  `roadrepair/breakdowns.ts`.** Lane R also widens `breakdownContract.ts` itself: origins from
  `DETECTOR_BREAKDOWN_ORIGINS`, kind `signal`, `policy`. Lane S does not touch those two files until lane R's PR
  merges.
- **D-RW40 (R) — ~~the tire hand-off reader `modules/ops/heldRuns.ts`~~ — withdrawn by D-RW42.** Still in force:
  driver-reply and Chat signals are read in RW-R3's turn (an AI read, bounded by the harness), not by a standalone
  detector.
- **D-RW41 (F, engine) — an action whose person approves the RECORD, not the desk, says so in the capability
  registry.** The desk refuses to confirm it, and the refusal is derived from the registry, never from a
  capability's name.
  - *Measured 2026-12-08:*
    - `ACTION_APPROVALS` is `none | user_confirm | second_approver` (`capabilities/action.ts`).
    - A `money` action must name an approval other than `none`, and `modeCeilingForRisk` caps it at `confirm`.
    - In `confirm`, the runner holds every approval except `none` for a desk confirm (`runner.ts:336`, `:385`).
    - F1 (unpushed, 5dc8b95d8) declares `fleetpal.open_work_order` as `money` / `user_confirm`. That holds it for
      exactly the second confirm D-RW32 forbids.
    - F1 makes `POST /api/ops/actions/:id/confirm` answer 200 for it. The route test on main ("an action that is
      not the org's is 404; one already decided is 409; an unknown capability or an unloaded playbook is nobody's
      to decide") expects 409.
    - The test's premise was "unregistered capability". That premise is stale. Its outcome, a refusal, is right
      for a new reason.
  - *Ruling:*
    1. A fourth approval kind, **`record_approval`**. It means that a person holding a named permission approves
       the action's SUBJECT RECORD on that record's own page, and that the executor proves the approval at run
       time. A contract that declares it must also declare `recordApproval: { permission, where }`, which
       `defineAction` validates. Here `permission` is a named permission key and `where` is the page a person
       sees, e.g. "Shop › Open work orders". It satisfies "a `money` action must name an approval"; the ceiling
       stays `confirm`.
    2. **The runner runs a `record_approval` action in `confirm` without a desk hold**, as it runs `none`. One
       predicate, `needsDeskConfirm(contract)` (true for `user_confirm` and `second_approver`), replaces both
       `contract.approval !== "none"` tests in `runner.ts`. `watch` still records `would_act`. The executor's own
       refusal is the gate: not `approved`, a different version, or an approver who no longer holds the permission
       each stop the action with that reason.
    3. **The desk confirm/reject route answers 409 for every action where `needsDeskConfirm` is false.** The
       reason names the contract's `where` ("This is approved on Shop › Open work orders, not here"). The route
       test keeps its 409 under a new title that names this rule. Its old premise (unregistered capability)
       stays tested with a capability that really is unregistered.
    4. **The approval is not copied onto the action.** `ops_actions.approved_by` stays empty for a
       `record_approval` action, because no desk decision happened. The evidence is the record's own approval
       event (`repair_work_order_events`, 0737). The executor's result names `approvedBy` and `approvedVersion`
       read from that row, and the acted step and audit carry them. A copy would be a second source of the
       approver.
    5. `fleetpal.open_work_order` declares `approval: "record_approval"` with
       `{ permission: "maintenance.approve_work_orders", where: "Shop › Open work orders" }`. `fleetpal.create_issue`
       declares the same, with the breakdown case's page, when RW-R3 plans it.
  - *Build:* this is an engine change, so it is a lane K step (D-ORC60, §7): **ORC-K7**. Lane F builds it in its own
    PR, before F1, with the coordinator's written leave to edit only `packages/shared/src/capabilities/action.ts`,
    `apps/api/src/modules/ops/runner.ts`, `apps/api/src/modules/ops/routes.ts` and those files' tests. F1 then
    declares `record_approval` and merges after ORC-K7.
  - *Why not a test edit:* making the test expect 200 would let a desk manager approve a FleetPal money write
    without holding `maintenance.approve_work_orders`. That is the second approval path D-RW24 rules out.
- **D-RW42 (R, tire chat; answers HQ1 of `orchestrator-log/2026-12-08-ORC-T1-shop-handoff.md`) — tire facts reach
  the shop through a tire-owned pure module and lane R's detector, not through held runs.**
  - *Measured:* only `flat` and `air_loss` start a `tires` run (`TIRES_RUN_KINDS`, `tires.ts:55`). `slow_leak`,
    `dead_sensor` and `hot_wheel` exist only as `tire_signal_episodes` rows (0729). The trailer's shop fact is the
    14-day `trailerAirVerdict` over `trailer_air_days` (0731), and `trailer_tires` holds are explicitly not the
    shop's (`trailerTires.ts:31`). A held-runs reader would see none of these.
  - *Ruling:*
    - The tire chat owns the pure `packages/shared/src/ops/playbooks/tireHandoff.ts`, as that log's §3
      specifies.
    - Lane R's tire detector runs inside `repairs` and opens or updates the case through
      `open_breakdown_as_policy` under `policy:repairs`, with `opened_from = tire_worker`.
    - Its dedup keys: `tire_signal_episode` / episode id, and `trailer_air_streak` /
      `<trailerId>:<kind>:<first day true>`. Both pass 0740's `source_kind` pattern `^[a-z][a-z0-9_]*$`.
    - Lane R does not query tire tables. `tire_signal_episodes` and `trailer_air_days` belong to the `samsara`
      module (`scripts/table-modules.json`). The episode reader exists (`samsara/tireSignalReads.ts`). The tire
      chat exports the trailer-verdict reader from `samsara` in the same PR as `tireHandoff.ts`.
    - **D-RW40's `heldRuns.ts` is withdrawn.** No other consumer exists, and a reader without one is not built.
  - *Kinds wired first:* `trailer_leak`, `trailer_refill_never_finishes`, `truck_flat`, and `truck_air_loss`
    ≥ 20 %.
    - `truck_slow_leak` waits for HQ3's score against FleetPal tire jobs (tire chat).
    - `truck_dead_sensor` and `truck_hot_wheel` are not handed off (HQ4, HQ5).
    - `truck_air_loss` < 20 % is never handed off one by one; a persistent loss becomes a `slow_leak`.
  - *Order:*
    1. 0746 on staging (D-RW38, D-RW45).
    2. `tireHandoff.ts` merged (tire chat).
    3. Lane R's detector.
    4. Trailer cases are switched on only after a week of production `trailer_air_days`, which needs the release
       that carries PR 3118 (TA-3).
- **D-RW43 (R; answers HQ2) — a trailer's chronic leak lives on the unit's ONE breakdown case.**
  - This is D-RW15 and 0681's open-case unique index per trailer. A separate maintenance item would be a second
    source of truth for "what is wrong with this unit".
  - RW-R3 decides it, and `can_wait` → `fleetpal.create_issue` with a person's approval (D-RW36, D-RW41).
  - A real breakdown of the same trailer while that case is open is a `signal` on it, not a second case (0740).
  - RW-R5's close loop owns the close. Its inputs are the tire side's "cleared" fact (the first day the verdict
    turned false) and a FleetPal tire/ATIS job read with the one shared `isTireJobText`.

- **D-RW44 (owner, 2026-12-08; R, tire chat; answers HQ4) — a dead tire sensor right after a tire job IS handed
  to the shop, as a fifth kind `truck_dead_sensor_after_tire_job`.**
  - *Measured by the tire chat* (`orchestrator-log/2026-12-08-ORC-T1-shop-kinds-score.md`): 5 of 10 dead-sensor
    episodes followed a tire replacement or flat repair on that truck, every one of them; 0 dead sensors on trucks
    the shop never touched. A plain `dead_sensor` is still NOT handed off (HQ4's other half), and `slow_leak`
    (HQ3) and `hot_wheel` (HQ5) stay held.
  - *Ruling:* the tire chat adds the kind to `tireHandoff.ts` (its file) with the "after a tire job" test written
    against the one shared `isTireJobText`; lane R's tire detector (RW-R1t) wires it beside the four kinds of
    D-RW42. It only opens or updates the unit's case; nothing reaches FleetPal without a person (D-RW24, D-RW36).
  - This amends D-RW42's "Kinds wired first" list; everything else in D-RW42 stands.
- **D-RW45 (coordinator, 2026-12-08) — migration 0741 was taken by the mail gateway's owner-approval list (PR 3155,
  `0741_mail_gateway_owner_approval.sql`, not a repair-workers PR). RW-R1c moves to 0746.** The other reservations
  stand. Every lane re-checks `git ls-tree --name-only origin/main supabase/migrations/ | tail` before pushing a
  migration, and asks the coordinator, never takes a number itself. Lane M reads 0741 before RW-M3: it changes
  the gateway lane M owns.
- **Owner, 2026-12-08 — external blockers expected cleared "in a couple of days":** FleetPal write access + a test
  unit (RB1, RB8) and the mail gateway's IT step (RB7). The build proceeds now; RW-F0 runs the day RB1 + RB8 are
  confirmed, with the owner seeing each request first (Q-RW3).
- **D-RW46 (coordinator, 2026-12-08 20:30Z) — rw-migration PRs merge in ASCENDING number order.** Measured:
  `supabase db push` (migrate.yml) refuses a local migration numbered below the newest one already applied, and
  merge-lane's D-ML6 stops any PR whose migration is not above main's highest — a reserved number dies the moment a
  higher one merges. A migration PR not ready (pushed, labelled, CI green) by the deadline the coordinator names is
  passed over and renumbered to the next free number. 0744 (RW-F2b) was released: it had no content; F2b asks for a
  number when its file is written. Every migration PR is pushed as soon as its file and matrix are done.
- **D-RW47 (coordinator, 2026-12-09) — lane F carried lane W's one-test flip in RW-F1 (PR 3174).** The W4 test that
  pinned "without lane F's registry entry an approved order's run fails `undeclared_action`" became the test that, with
  the entry, the run is not failed. A flip, not a rewrite; no other lane-W file.
- **D-RW48 (coordinator, 2026-12-09; answers lane B's Q1) — no new `ops` export of "orgs with a playbook on".**
  Measured: detectors are called per org and do not read the mode — the runner cancels a run whose playbook is `off`
  (`runner.ts`, KILL_SWITCH), as the tire detectors do (`warningDesk.ts` → `startSourceRuns`). The `repair_bills`
  schedule iterates the orgs with a `repair_bills` mailbox on lane M's list (0738, through broker-mail's exported
  reader) and calls lane B's per-org detector; lane B puts the schedule line in its PR body and the coordinator wires it.
- **D-RW49 (coordinator, 2026-12-09; answers lane B's Q2) — a hand-off about a bill with no unit is a Follow-ups
  case about the bill (migration 0747).** Measured: `follow_ups_subject_kind_check` (0695) allowed truck, trailer,
  driver, card, connector — a bill the matcher could not place on a unit had no honest subject. 0747 adds
  `repair_bill`; `subject_samsara_id` holds the `repair_bill_mails` id. When the matcher DID find a unit, the case is
  about that truck or trailer instead. The first writer of `repair_bill` shipped only after 0747 was on staging.
- **D-RW50 (coordinator, 2026-12-09; answers lane B's Q3) — lane W owns `maintenance.draft_repair_work_order`.**
  The table and its `draft_repair_work_order` door are lane W's (0737). Lane W wrote the capability contract and
  executor (PR 3180): approval `none`, because it only creates a draft, which itself waits for
  `maintenance.approve_work_orders`; a second draft for the same bill SHA-256 or breakdown writes nothing and answers
  the live order. Lane B's `repair_bills` playbook declares and plans it; lane R's RW-R4 drafts through the same action.
- **D-RW51 (coordinator, 2026-12-09) — RW-F1w is wired only when every port is real.** Measured on `origin/main`
  a46b1fe37: (1) `RepairOrderPort.readApproval` needs the raw approver id and a run's own `fleetpal_recorded` count,
  and `read` needs the purchase-order, invoice and job ids — `getRepairWorkOrder`'s DTO carries the approver's name
  and only the work-order id; (2) `writerOfClient.upload` throws, because `FleetpalClient` sends only JSON; (3) the
  runner holds a run whose action has no executor (`no_executor`). Registering the playbook before (1) would make
  Shadow's precheck measure a shorter approval proof than `on` asks (D-ORC110), and a stub reader is the workaround
  the repo's rules forbid. So: lane W exports the two reads (RW-W6), lane F builds the multipart upload in
  `client.ts` with the coordinator's leave (RW-F1u), and the coordinator then wires everything in one PR — including
  the `maintenance.draft_repair_work_order` executor line D-RW50 left in PR 3180's body, and `readBillBytes` (D-RW35,
  lane B's, `fleetpal/bills/billBytes.ts`) behind `BillFilePort`: a missing source or a hash mismatch reads as no
  file (the write stops `bill_file_missing`, nothing sent); a storage failure throws.
- **Migration numbers since D-RW45:** 0742 RW-W1b, 0743 RW-B3, 0745 RW-M3, 0746 RW-R1c, 0747 RW-B4a all applied on
  staging; 0744 released (D-RW46); 0748 is the mail gateway's (PR 3175, not a repair-workers PR). Next free number:
  ask the coordinator.
- **D-RW52 (coordinator, 2026-12-09; answers lane B's QB4-1) — a bill exactly matched to a FleetPal work order the
  office opened drafts a 360 order CARRYING that work order.** Measured: in the B2 replay, 148 of 301 bills matched an
  open FleetPal work order on the same unit and store, every one right, and none had a 360 order behind it; the draft
  door took no FleetPal ids, and `fleetpal_recorded` is allowed only on an approved order. Lane W's migration (0752,
  D-RW58) lets the draft door store the FleetPal work-order and purchase-order ids and keeps one live 360 order per
  FleetPal work order. Lane F then reuses that work order and its existing jobs, matched by component, and never
  creates one (`office_job_missing` stops the write, nothing sent). Until both land, lane B hands such a bill off as
  `fleetpal_wo_without_360_order`, counted on its own; Q-RW8's 30% is measured after the switch.
- **D-RW53 (coordinator, 2026-12-09; answers QB4-2) — attaching a bill to an approved 360 order is lane W's action.**
  0737's `bill_attached` act exists in SQL but nothing exported it. Lane W exports `attachRepairBill` and capability
  `maintenance.attach_repair_bill` (approval `none`: the SQL itself sends an over-amount bill back for approval; the
  same SHA-256 again is a no-op success), plus an org-scoped reader of a unit's approved/in-FleetPal orders at a store
  for lane B's matcher, which never reads 0737 directly. Until then: `attach_needs_action`.
- **D-RW54 (coordinator, 2026-12-09) — one reader of "orgs that get bills by mail", lane M's.** Broker-mail exports
  `orgsWithRepairBillMailbox` (PR 3193), derived from 0738's list and checked through 0741's `mailgw_mailbox_list`, so
  an added mailbox off the owner's approved list is not counted. Both the `repair_bills` detector and the bill mover
  iterate it (wired in PR 3208: the detector in the five-minute `repair-sweeps`, the mover as `repair-bill-intake`,
  whose `orgsOn` drops orgs whose worker is off by the runner's own test).
- **D-RW55 (coordinator, 2026-12-09; answers lane R's RW-R3 Q1–Q2) — `fleetpal.create_issue` is about the breakdown
  case, as D-RW36 and D-RW41 already say.** Measured: F1's issue step read a 360 work order. Input
  `{ breakdownId, runId, version }`; the approver is read from the case's approval event, never carried. Lane R's
  migration (0753, D-RW58) adds `issue_proposed` / `issue_approved` events and a versioned `approve_breakdown_issue`
  door refusing a person without `maintenance.approve_work_orders`, then exports the readers; lane F reworks the
  executor onto a breakdown-issue port, and the coordinator writes the adapter.
- **D-RW56 (coordinator, 2026-12-09; R Q3) — "can wait" is approved in Shop › Open work orders.** Approvers keep one
  list (D-RW24): lane W adds a "Can wait — FleetPal issue" section there over lane R's reader and approve call; the
  Follow-ups breakdown case links to it. No new page.
- **D-RW57 (coordinator, 2026-12-09; R Q5) — lane R exports `readTrailersOnLoads`** from `loads` (one export line,
  nothing else in that module), so a trailer's case can find its driver. R Q4 (who confirms replay labels, model
  recording spend) is the owner's.
- **D-RW58 (coordinator, 2026-12-09) — renumbering after a collision.** 0749, 0750 and 0751 were taken on main by the
  broker-mail work (not repair-workers) between 04:46Z and 05:58Z. Lane W's D-RW52 migration moves to **0752**, lane
  R's D-RW55 migration to **0753**, merged in that order (D-RW46).


**Migration numbers (reservations; first-ready-first, the coordinator renumbers):** ~~0741~~ 0746 RW-R1c (D-RW45) · 0742 RW-W1b ·
0743 RW-B3 · 0744 RW-F2b · 0745 RW-M3 (lane M: `mailgw_claim_drafts` re-checks the `broker_mail` purpose itself, plus a remove door that deletes only an addition; not urgent). Each one is its own migration-only PR with the labels `repair-workers` + `rw-migration`,
and the coordinator merges it.

**Steps added or changed by §4e** (these replace the §5 rows they name):

| Step | Lane | What | Waits on | Proven by |
|---|---|---|---|---|
| **ORC-K7** | F (engine leave, D-RW41) | `record_approval` approval kind + `recordApproval` contract field; `needsDeskConfirm` in the runner; desk route 409 for record-approved actions | — | `defineAction` refuses `record_approval` without `recordApproval`; runner test: a `record_approval` action in `confirm` runs without a hold and a `user_confirm` one still holds; route test: desk confirm of a record-approved action is 409 with the page named |
| **RW-F1** | F | *(changed)* executors recorder-only; `fleetpal.open_work_order` declared `money` / `record_approval` | ORC-K7 merged; any reader of 0742's columns after 0742 on staging | As §5, plus: the executor refuses an order not `approved`, a stale version, or an approver without the permission |
| **RW-F1w** | coord | *(changed, D-RW51)* the adapters (lane W's two readers → `RepairOrderPort`, `readBillBytes` → `BillFilePort`), the `fleetpal.*` and `maintenance.draft_repair_work_order` executor lines, and the RW-W4 playbook's registry + sweep lines, in one PR | F1 merged; RW-W6 and RW-F1u merged | Registry gates green; the playbook in `watch` on staging records `would_act` for an approved order, with its precheck reaching the same approval proof `on` would |
| **RW-W6** | W | *(new, D-RW51)* export from `maintenance` the two reads lane F's `RepairOrderPort` needs: the order with its raw approver id and all four FleetPal ids, and a run's own `fleetpal_recorded` event count | — | Recorder tests: org-scoped; another org's order reads null; counts only that run's events |
| **RW-F1u** | F | *(new, D-RW51)* multipart `upload` in `FleetpalClient` (`client.ts`), sent once under the write deadline and request log; `writerOfClient.upload` uses it | — | Client tests against a fake: one attempt, never retried; deadline applies; no second HTTP path |
| **RW-B4w** | coord | *(new)* the `repair_bills` runtime in the runner; its detector in `repair-sweeps`; the bill mover as `repair-bill-intake` (D-RW48, D-RW54) | B4 + M4 merged | Registry test: loaded, its action has an executor; mover's org list drops `off` orgs — done, PR 3208 |
| **RW-W7** | W | *(new, D-RW52)* migration 0752: draft door stores FleetPal WO/PO ids; one live 360 order per FleetPal WO | — | Matrix: stored at draft; second live draft on the same WO refused; a rejected one frees it |
| **RW-W8** | W | *(new, D-RW52, D-RW53, D-RW56)* draft input carries the FleetPal ids; `attachRepairBill` + `maintenance.attach_repair_bill`; matcher reader for lane B; then the "Can wait" section | 0752 on staging; for the section, 0753 on staging | Recorder tests; screen PR with desk + phone shots |
| **RW-F1o** | F | *(new, D-RW52)* reuse an office FleetPal work order and its jobs, never create; `office_job_missing` | RW-W8 | Recorder tests for both cases |
| **RW-R3b** | R | *(new, D-RW55)* migration 0753 (issue proposal + approval on the case), then readers + exports | — | Matrix on 0753 (org, version, one approval); API route test: a person without `maintenance.approve_work_orders` refused before the door (D-RW60) — merged (PRs 3282–3284, 3292) |
| **RW-F1i** | F | *(new, D-RW55)* `fleetpal.create_issue` onto a breakdown-issue port, `record_approval` | RW-R3b exports | Recorder tests; refuses a stale version or an unapproved case |
| **RW-W1b** | W | **Migration only (0742):** D-RW33's three columns | — | Matrix: Approve refused while any is empty; values outside FleetPal's enums refused |
| **RW-R1c** | R | **Migration only (0746, D-RW45):** D-RW38's `open_breakdown_as_policy` v2 | — | Matrix: the same source on a closed case returns it `{created:false, recorded:false}` and reopens nothing |
| **RW-R1d** | R | Wire RW-R1b's stop-lamp + DVIR detectors | 0746 on staging | Recorder tests per source |
| **RW-R1t** | R + tire chat | Tire detector over `tireHandoff.ts` (D-RW42, D-RW44) | 0746 on staging; `tireHandoff.ts` merged | Recorder tests: one episode = one signal; a trailer streak re-signals only after the verdict went false |
| **RW-B3** | B | *(changed)* also implements D-RW35's `readBillBytes` | 0743 on staging for its readers | As §5 |

---

## 4f. Coordinator rulings, 2026-12-09 → 2026-12-11 (D-RW59–D-RW79)

MAIN's rulings during the build, final unless the owner overrides. Full text and the per-lane orders that went with
them: the lane reports folder's `2026-12-09-MAIN-audit-rulings.md` and the build brief.

- **D-RW59 (F) — `fleetpal.create_issue` is `irreversible`, not `money`.** FleetPal has no delete for an issue and an
  issue carries no amount. Approval stays `record_approval` (D-RW41, D-RW55): the person's approval on the case.
- **D-RW60 (R, W, F) — the permission check is split as 0737 splits it.** The API route checks
  `maintenance.approve_work_orders` before `approve_breakdown_issue`; lane F's executor re-proves it at run time; the
  door checks org, case version and one approval only. SQL holds no copy of the permission matrix. Amends D-RW55.
- **D-RW61 (R) — a trailer's case is piloted by the truck hauling it**, read when the run plans the action. No hauling
  truck → Shadow for that action. The pilot list stays trucks.
- **D-RW62 (engine) — Shadow does not use up a source's runs.** A source whose last run ended `held
  attempts_exhausted` having only recorded `would_act` is started again once the playbook is above Shadow. Built, PR 3268.
- **D-RW63 (W, F) — `repair_work_orders` is done only when FleetPal holds everything the order needs**
  (`fleetpalMissing` empty, or `completed`).
- **D-RW64 (W, F) — the office's FleetPal work order id is told apart by its origin** (`workOrderFromDraft`).
- **D-RW65 (engine) — D-RW61's mechanism:** `OpsPlannedAction.pilotVehicleId`, read at plan time; a driver-facing
  action with no vehicle runs in Shadow. Built, PR 3272.
- **D-RW66 (all) — failures are visible before any worker is on.** A held or failed order run shows on Open work
  orders ("Stuck"); a detector failure is counted on the warning desk's job result (lane R, merged). The CloudWatch
  alarm on that count is still owed by the coordinator (§8).
- **D-RW67–D-RW74** were the audit's per-lane rulings of 2026-12-09 (code cites D-RW67 for lane R's R#2: `repairs`
  declares `followups.open_case` for its hand-offs). They were issued as per-lane orders, not numbered one by one; the
  rulings file is their record. *Open item: number them individually if a later change needs to cite one.*
- **D-RW75 (R, W) — `shop_now` drafts the 360 order with `submit:false`.** 0737 requires an estimate and the worker
  never invents one: the person who calls the shop enters it and submits.
- **D-RW76 (R) — a policy chooses a shop only through `choose_breakdown_shop_as_policy`** (0772; run check, version
  lock, the org's own `repair_shops` row).
- **D-RW77 (R, S) — the worker picks only a ranked shop with a FleetPal store**; none → hand-off. Adopting an Overture
  place is a person's act.
- **D-RW78 (W, R) — approving an order that carries a `breakdownId` writes a `linked` event on the case** (lane W's
  route, `linkRepairWorkOrder`, PRs 3297 + 3305). That starts a `repairs` run, which messages the driver (consent and
  pilot apply, D-RW65) and records `sent_to_driver` through 0772's policy act.
- **D-RW79 (R) — a driver-send run ends `decide` with the legit reason `driver_sent`**, scored as the `shop_now`
  outcome it completes, so the four outcomes stay four. It is legit only when the run's own `sent_to_driver` act is
  read back after the act. Rejected: escalate (hands a finished case back to a person) and waiting (a held dead end).
- **Executor lines (2026-12-11):** a lane PR that declares an action carries its own `opsExecutors` line — the registry
  test needs it in the same PR.
- **Open item (BLACK Q3, 2026-12-10):** a later "bill refused" act on a 360 order — releases the bill, back to
  `in_fleetpal`, lane B hands the bill to a person. Not needed while bills run in Shadow.

## 5. Steps

The rows below are as first planned. Rows named in §4c, §4d (D-RW30) or §4e are replaced there.

`RW-*`. "Proven by" is the gate a coordinator checks before merging. Production moves only by release, and each
worker stays `off` after release until the owner switches it.

| Step | Lane | What | Waits on | Proven by |
|---|---|---|---|---|
| **RW-0** | coord | This plan merged; pointer in OPERATIONS-ORCHESTRATOR-PLAN §6b | — | docs PR green |
| **RW-F0** | F | **FleetPal write spike**, only after the owner's OK (Q-RW3): on the test unit, create WO (with `vendor_location`) → job → PO → invoice → attach a dummy PDF → complete → cancel. Record whether a WO with `vendor_location` creates its own `WORK_ORDER` PO, which fields the response returns, the error shape of a refused role, and whether `updated_after` sees the new rows | Q-RW3 | Log file with each request/response (keys redacted); contract drafted from real responses |
| **RW-F1** | F | `fleetpal.*` executors (D-RW8): look-up-before-create, timeout → look-up, FleetPal ids into the step; contract `packages/shared/src/fleetpalWriteContract.ts` | F0 | Recorder tests: a create after a timeout finds the first row and does not write twice; an invoice already on the PO settles duplicate; every query org-scoped (`expectOrgScoped`) |
| **RW-F2** | F | Stage `fleetpal_jobs.vendor_created_at` (null today, M6); add `invoice.attachment_count` if Q-RR4 proved the webhook moves | — | Matrix/test on the sweep |
| **RW-B0** | B | **Replay corpus exporter**: outside invoices with PDFs (read live from FleetPal, D-FP28), the human answer per bill, anonymised fixtures (D-RW7) | — (starts day 1) | `lint:agent-fixtures` + anonymisation gate green; corpus count logged |
| **RW-B1** | B | `repair_bill` profile in document-reading (fields D-RW4), prompt, arithmetic check | B0 | Replay: per-field exact rate on the corpus, logged; arithmetic refuses every non-adding fixture |
| **RW-B2** | B | Matcher (D-RW5) + VMRS component pick (D-RW10) | B0 | Replay: 0 wrong unit/store/WO picks; every miss is a hand-off with its reason |
| **RW-B3** | B | Mail intake: migration `repair_bill_mails` ledger (new table, RLS, append-style outcomes as `pilot_bill_mails`), folder reader from a setting, detector opening one run per message | B0 | Matrix on the ledger; recorder test: the same PDF twice settles once |
| **RW-B4** | B | `repair_bills` worker: card, `prompt.v1.md`, tools (read, match, `fleetpal.*`), fallback rule = code only (rung 1–4 exact → attach; else hand-off), Shadow | B1–B3, F1 | Replay with recordings: 0 wrong writes; Shadow on staging writes nothing |
| **RW-B5** | coord | Owner switches `repair_bills` on per class (D-RW6, D-RW9) | B4 released + Q-RW1/2/5/8 | First week's D-RW19 numbers |
| **RW-S1** | S | REPAIR-SEARCH **RS4** (Overture) + **RS6** (search engine) as that plan specifies | — (parallel now) | That plan's gates |
| **RW-R1** | R | Detectors → the unit's case: stop lamp + codes, open DVIR, tire worker hand-off, driver reply / 360 Chat (AI read into facts); migration widening `opened_from` (changed CHECK → its writer ships in a later merge) | — | Matrix: second signal → event, not second case; recorder tests per source |
| **RW-R2** | R | Research tools (D-RW12) over existing readers | R1 | Tool tests: maker-specific code reads "needs a scan"; history counts match FleetPal fixtures |
| **RW-R3** | R | `repairs` worker: card, prompt, outcomes; `can_wait` → `fleetpal.create_issue` + driver message | R2, F1 | Labelled replay (D-RW13): 0 wrong `can_wait` on labelled `shop_now`/`tow` |
| **RW-R4** | R | *Replaced by the §4c row and D-RW75–D-RW79 (§4f).* `shop_now` → pick a ranked shop with a FleetPal store → 360 draft there (`submit:false`) → a person enters the estimate and approves → `linked` event → the run messages the driver and records `driver_sent` | R3, S1, 0772 | §4f |
| **RW-R5** | R | `tow`/over-limit approval; close loop: WO completed (sync) → case closed; driver "fixed?" check-back; same VMRS system within 30 days reopens a linked case | R4, B4 | Recorder tests |
| **RW-V1** | V | Later: Telnyx call to the chosen shop ("can you take it, when") | ORC-V1 live | ORC lane V's gates |

**Order:** RW-0 → (F0 ∥ B0 ∥ S1 ∥ R1) → F1 → B1–B3 → B4 → R2 → R3 → R4 → R5. **The first worker that can go on is
`repair_bills`**, because it needs neither consents nor shop search.

---

## 6. Open questions (recommendation; the build proceeds on the recommendation unless ruled otherwise)

- **Q-RW1 — Which mailbox or folder do shop bills arrive in today, and who types them into FleetPal?**
  *Rec:* an Outlook rule moves bills into one folder (e.g. `Repair-Bills`) in one mailbox, as `Pilot-Bills` is
  for Pilot. The setting names mailbox + folder. Blocks only the live read in B3/B5, not the build.
- **Q-RW2 — Restrict the Microsoft 365 app to the mailboxes it reads, before it reads a new one.** *Rec:* yes,
  as one complete IT request: Application Access Policy (or RBAC for Applications) scoped to the EFS, Pilot and
  bills mailboxes. Blocks B5.
- **Q-RW3 — May RW-F0 write to the real FleetPal on one test unit?** *Rec:* yes. A dedicated test unit; every
  record created is cancelled afterwards; the owner sees each request before it is sent. If FleetPal offers a
  sandbox company, use that instead. Blocks F0 → F1 → B4.
- **Q-RW4 — Should `repairs` open the FleetPal work order when the truck goes to the shop**, instead of after the
  bill (today's practice, M2)? *Rec:* yes. The case and the shop are known at that moment, and the bill then only
  attaches (rung 4). It changes nothing for in-house work.
- **Q-RW5 — Spend limits** (maintenance manager with the bosses): auto limit for a bill, auto limit for sending a
  truck to a shop, and whether a tow is always approved. *Rec:* until set, every class is `approve` (D-RW9).
- **Q-RW6 — Amend D-IRS5 so the AI may choose among code-ranked shops** (D-RW3 (3)). *Rec:* yes, inside the
  licence red lines.
- **Q-RW7 — Who receives hand-offs?** *Rec:* everyone holding maintenance-manage in the section × role matrix,
  bell + desk row; dispatchers see `repairs` hand-offs on their own trucks.
- **Q-RW8 — The bar to switch a write class on.** *Rec:* 0 wrong writes on the full replay, and hand-offs ≤ 30%
  of bills in the first month (the owner may accept higher).
- **Q-RW9 — Credit invoices (3–9 a month)** — *Rec:* always a hand-off in phase 1.
- **Q-RW10 — Fault-code knowledge for maker-specific SPNs (62%).** *Rec:* not in this plan. Revisit with measured
  value after R3, e.g. OEM portal access or the shop's scan report read from the bill.

---

## 7. Lanes, chats and files

Process v2 applies (`orchestrator-log/2026-12-02-process-v2.md`):
- Each lane works in its own worktree from `origin/main`; never `git stash`.
- Merge commits only.
- Migration PRs say "ready to merge" and the **coordinator** merges them in number order. The next free number is
  **0729** on 2026-12-06; re-check before pushing.
- Non-migration PRs merge themselves when green.
- One log file per step.

| Lane | Chat | Owns (may edit) | Never edits |
|---|---|---|---|
| **coord** | MAIN | this plan, `orchestrator-log/*-RW-*`, `apps/api/src/orchestration/opsRegistry.ts` (registry lines), migration merges, rulings | lane code |
| **F** FleetPal writes | 1 | `apps/api/src/modules/fleetpal/write/**`, `packages/shared/src/fleetpalWriteContract.ts`, the `fleetpal` ingest for F2, `fleetpal/index.ts` export lines | playbooks |
| **B** bills worker | 2 | `apps/api/src/orchestration/playbooks/repairBills/**`, `packages/shared/src/ops/playbooks/repairBills*.ts`, `apps/api/src/modules/fleetpal/bills/**` (ledger + intake), the `repair_bill` profile + prompt in `document-reading` (profile list, `read/prompts.ts` entry only) | `modules/ops/**`, `fleetpal/write/**` |
| **S** shop search | 3 | `apps/api/src/modules/roadrepair/**` per REPAIR-SEARCH-PLAN (RS4, RS6) | playbooks |
| **R** road worker | 4 (starts with R1 now) | `apps/api/src/orchestration/playbooks/repairs/**`, `packages/shared/src/ops/playbooks/repairs*.ts`, the 0681-widening migration (a changed CHECK: its first writer waits for migrate-staging, `lint:migration-ordering`) | `roadrepair/**` internals (asks S), `fleetpal/**` (asks F) |

- **An engine gap is not patched in a lane.** If the harness lacks something (`modules/ops/**`), the lane writes
  it as a blocker in its log, and the coordinator opens it as an ORC lane K step (D-ORC60).
- **Shared touch points, each with one owner:**
  - `opsRegistry.ts` (coord);
  - `fleetpal/index.ts` (F; B asks F for an export line, or B's `bills/` exports through F's PR);
  - document-reading's profile list (B only).
- Lane prompts live outside git: `~/Projects/repair-worker-lane-prompts-2026-12-06.md`.

---

## 8. Blockers (named, not routed around)

| # | Blocker | Removed by | Owner action? |
|---|---|---|---|
| RB1 | Our FleetPal key may not write | RW-F0 | Yes, Q-RW3 |
| RB2 | Bills mailbox unknown | Q-RW1 | Yes |
| RB3 | Graph app may reach every mailbox | IT request, Q-RW2 | Yes |
| RB4 | No spend limits | Q-RW5 | Maintenance manager |
| RB5 | Drivers cannot be texted (0 consents, M10) | ORC CN0/CN1 (idling's) | Already on the idling path |
| RB6 | Shop search engine built (S1b PR 3167, S1c PR 3199) and read by the road worker (`nearby_shops`, PR 3295); Overture places not loaded yet (owner O1) | RW-S1 | No |

## 9. Staging checks (what a PGlite matrix cannot prove)

PGlite is one connection, and a Postgres advisory lock is re-entrant within one session, so a matrix
cannot make two calls contend. These are run by hand on staging, once, and the result is written here.

| # | Check | How | Expected | Result |
|---|---|---|---|---|
| SC1 | Two arrivals of the same bill at once (lane B audit B#12; dropped as a matrix, MAIN 2026-12-10 Q2) | Two `psql` sessions against staging, each `begin;` then `record_repair_bill_mail` with the same org, message id and bytes (same SHA-256); commit the first, then the second | Exactly one row `received`; the second call returns `duplicate`; no error, no second row | not yet run |
