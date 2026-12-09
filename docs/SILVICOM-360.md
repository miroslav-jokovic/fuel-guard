# Silvicom 360 — Product Definition

**Status: CANONICAL.** Written 2026-08-26, the re-founding date. Decision IDs are `D-S360-*`.
This document says what the product IS; `docs/ARCHITECTURE.md` says how it is built. When a plan
document in `docs/plans/` disagrees with this inventory about scope or status, this document
wins and the plan needs a truth-pass correction.

## 1. What this product is — D-S360-1

**FuelGuard is the wrong name for what this became.** The product started as fleet fuel security
and grew into the carrier's **operational data platform**: it collects from every service the
company runs on, stores it canonically, and sells the harness on top — compliance files, fraud
detection, spend reconciliation, hiring, reporting. Fuel security is now one feature among many.

**D-S360-1: the product is renamed Silvicom 360.** The rename is executed as its own contained
step (package names, Railway service names, app titles, this repo's docs) — deliberately NOT
smeared across unrelated PRs. Until that step lands, code says FuelGuard and this document
already says Silvicom 360; that is expected, not drift.

**D-S360-2: collect first, then derive.** Every feature stands on data the platform already
collects canonically. When a feature needs data we don't have, the work item is "build the
collector," not "let the feature fetch it ad hoc." This is the product-side statement of the
architecture's collectors → core → harness shape, and it exists because the audit found the
opposite pattern (five features querying `fuel_transactions` directly, each inventing its own
read) is how double work happened.

**D-S360-3: manual uploads are a legitimate collector, not a stopgap apology.** Toll expenses
and Pilot posted prices arrive by spreadsheet today; the platform treats an upload exactly like
an API feed — staged, validated, attributed, idempotent. Automation replaces the transport
later without the features above noticing.

## 2. Data sources

| Source | What it feeds | Status |
|---|---|---|
| **EFS** (WEX) | Fuel transactions, card mirror, card control writes | Live — the deepest integration; capability registry with proofs and promotions |
| **Samsara** | Telematics, HOS, engine hours, IFTA jurisdiction miles, idle evidence | Live |
| **McLeod** (via carrier VPN) | Roster identity, movements, settlements, AP, billing | Live for roster + extraction; financial ingestion into `financial_entries` is the next build (FINANCIAL-STORE-PLAN) |
| **PSP** (FMCSA pre-employment screening) | Screening reports into the DQ file | Live (UAT token held; production billing rules pinned) |
| **Hazmat regulatory data** | Versioned rules powering the hazmat engine | Live (pure packages, versioned data) |
| **Manual uploads** | Toll expenses, Pilot/posted fuel prices, spreadsheets | Partially live (imports + price XLS); tolls not yet built |
| **FleetPal** | Maintenance — **operational, not financial**. Work orders, jobs and job items, service history, PM schedules, meters, DVIR defects, issues, expirations; and the parts CATALOGUE, which is all FleetPal holds — it has no on-hand quantity anywhere in its model, so the shelf stays ours (D-INV10, D-FP11) | **In build from 2026-09-10** — `docs/plans/maintenance/FLEETPAL-INTEGRATION-PLAN.md`, steps F0–F15. The API key is expected mid-September; 15 of the 16 steps need no credential, and F4 is the only one that does. ⚠ **This row instructed a financial dedup until 2026-09-09 and that instruction is WRONG**: the 2026-09-03 fleet ruling (D-FLEET2) made McLeod's GL the entire financial input, and D-INV11 closes the parts door — GL `30230000` already carries the money. **FleetPal must not project into `financial_entries` at all**, so there is no "maintenance arrives twice" trap left to dedupe against; the trap was real when this row was written and was closed by deletion rather than by a dedup key. What FleetPal owns is the repair JOB — work orders, PM schedules, DVIR defects — tied to our shelf by `part_movements.work_order_ref` and by nothing else (D-INV10). D-SEP8's gate survives in its operational half: no first row before its ingest contract is written. **Per-unit repair cost IS built** (D-FP3, 2026-09-10) — FleetPal is the only source that has it — but it is an operational figure in the Maintenance section, shown only beside the coverage ratio measuring what share of the GL maintenance family it represents (D-FP4). It still never reaches `financial_entries` or the fleet report. |
| **FMCSA Clearinghouse / MCMIS** | §382.701 queries, carrier data | Planned |
| **FMCSA open data** (data.transportation.gov) | Our roadside inspections, violations, units, citations, and the SMS input FMCSA scores us on (D-S360-8) | Planned. The six datasets were verified live 2026-10-10 and refresh daily |
| ~~SambaSafety~~ | MVR ordering + licence monitoring | **DEFERRED 2026-08-26 on cost** (D-S360-4). Possibly replaced later by an in-house MVR path; the recon and the settled credential decision are preserved in the plan banners |

## 3. Feature inventory

### Shipped and live

- **Fuel security** — anomaly detection, scoring, declined-transaction analysis, case lifecycle.
- **Fuel spend** — statements, reconciliation, exceptions, buy discipline, spend reports.
- **IFTA** — completed-months ledger from Samsara jurisdiction miles + fuel gallons.
- **Idle & efficiency** — idle evidence pipeline, rollups, avoidability, driver performance scores.
- **Card control** — EFS card writes through the capability registry, step-up approved.
- **Roster** — drivers/vehicles/trailers, McLeod-synced identity with provenance.
- **DQF (partial)** — document store, derivatives, previews, qualification gate, DQ alerts,
  binder rendering (`dqBinder`). Retention/self-service phases remain (DQF-EXECUTION-PLAN).
- **Recruiting & applications** — invitation → wizard → capture → packet PDF → disposition.
  **Code-complete and legally inert** until counsel clears the instruments
  (COUNSEL-REVIEW-PACKAGE — the single blocking artifact).
- **Employer inquiries** — incoming verification requests (E1–E5; E6/E7 remain).
- **Hazmat** — load vetting against the versioned rules engine, documents, reviews.
- **Dispatch & loads** — load lifecycle with approval gate, driver-visible release.
- **Messaging** — office↔driver threads, notifications with entitlement/quiet-hours.
- **Driver app** — Expo app: duty, loads, messages, score, hazmat capture; nine hardening
  phases built; MapLibre navigation dev-gated (D52).
- **Admin console** — internal platform operations (own service).

### Committed, being built or unblocked next

- **Digital binders / DQ files** — complete the DQF execution plan on the shipped foundation.
- **Digital truck & trailer files** — the "office axis" 0099/0100 shipped as dead columns;
  build the pages on the `roster` carve-out or drop the columns (D-ARC3 matrix decides it there).
- **Annual vehicle inspection (§396.17)** — the maintenance section's first owned feature, built
  ahead of its collector on the D-SEP8 argument. Today the report is typed onto a J.J. Keller PDF in
  a PDF editor and printed; measured 2026-08-31, production holds **zero** inspection evidence —
  0 of 406 equipment rows carry `dot_annual_inspection_expires_at`, and `documents`/`certifications`
  have never had an equipment-subject row, although both have accepted one since 0146/0127.
  **D-S360-6: the inspection is a record, not a form fill.** What §396.21 requires — inspector,
  carrier, date, vehicle, per-component results, certification — becomes schema; pass/fail and the
  §396.19 inspector assertion are DERIVED, never typed; the finished report files itself into
  `documents` + `certifications` so the truck & trailer files above are built against content that
  already exists. Plan: `docs/plans/maintenance/ANNUAL-INSPECTION-PLAN.md`.
- **Shop inventory and truck inventory** — the maintenance section's second and third features,
  one module and one shared spine. **Shop inventory** is the parts and tools the repair shop holds,
  counted, located and consumed. **Truck inventory** is the equipment that belongs to a unit — tablet,
  holder, straps, fridge, chains, load bars: what should be on unit 654, what actually is, and what
  left when. They are one feature in the plan because they share one tag namespace and one scan that
  resolves it; a technician holding a phone does not know, and must not need to know, which of the two
  the code in their hand belongs to.
  **D-S360-7: Silvicom builds its own inventory, and authority splits by fact.** The shelf is ours —
  on-hand, location, reorder points, counts, asset identity and kits (D-INV6, the bar being that it is
  easier to use than FleetPal's). The repair job and what it consumed are FleetPal's, tied to ours by a
  nullable `work_order_ref` and nothing stronger (D-INV10). Money is neither: parts cost never reaches
  the fleet report, because GL `30230000 Shop Parts` already carries $270,670.22 of it and the
  2026-09-03 fleet ruling made McLeod's general ledger the whole financial input (D-INV11, D-FLEET2).
  A part issue is not a spend event — the money left when the part was bought.
  Two further rulings are the product's, not the schema's: a quantity is never typed, it is the
  projection of an append-only movement ledger (D-INV4), because "where did the eleventh filter go" is
  the only inventory question anyone actually asks; and inventory belongs to the *unit*, with the
  driver shown by inference and no signed handover (D-INV3) — custody deductions are a live dispute
  area in trucking, and the answer to a missing tablet is a dated movement history, not a signature.
  Measured 2026-09-08 against 330 migrations: no inventory schema exists, no place concept exists
  (`terminals` was created at 0097 and dropped at 0259 after zero rows), and no barcode reader exists
  anywhere in the repo. Plan: `docs/plans/maintenance/INVENTORY-PLAN.md`, with
  `INVENTORY-UX-RESEARCH.md` beside it carrying the cited measurements of what the leaders do.
- **Applicant & hiring digitalisation** — unblocks the moment counsel returns; then A0/P1/P5.
- **Training** — six authored Silvicom 360 content modules exist
  (`docs/plans/silvicom360/MODULE-01..06`) with no delivery system and, until now, no owner.
  **D-S360-5: training is one feature** — the module content, DRIVER-TRAINING-PLAN, R7, and
  packet page 24 all fold into a single future plan under this name.
- **Financial store** — McLeod settlements/AP/billing ingestion into `financial_entries`
  (schema shipped 0257; ingestion is the work).
- **Toll expense collection** — manual upload first (D-S360-3).
- **Breakdowns and repair search** — the owner's go, 2026-11-30 ("proceed as recommended"). A truck or
  trailer that cannot finish its trip opens a breakdown case. The case shows shops we have used before for
  that kind of repair near that spot, truck-care chain stores, and other truck shops, mobile mechanics and
  tows from open map data. The dispatcher calls, records the answer, and sends the shop to the driver.
  Measured: about 147 outside repairs a month, 52 % at four chains, and FleetPal already records the exact
  store for each one. **D-S360-9: a breakdown is its own case, reachable from Dispatch and Maintenance; it
  ranks only on data Silvicom may keep and puts no AI in the critical path.** Plan:
  `docs/plans/maintenance/REPAIR-SEARCH-PLAN.md`; provider and licence research beside it.
- **Dispatch workers: find the load, plan the truck, key the order** — the owner's direction, 2026-12-08
  ("search loads, plan trucks and drivers, create loads in McLeod"), and his confirmation the same day that
  360 creates and assigns loads in McLeod with the dispatcher approving each one. Three flows of small
  single-job workers under the operations orchestrator's switches. Each runs unseen against what dispatchers
  really did before anything is shown, and is built in four stages: unseen, shown to pilot dispatchers,
  writing to McLeod and searching outside sources, then AI judgement. **D-S360-10: load sourcing, truck
  planning and order creation are one feature; code checks and ranks, a model reads documents and may later
  reorder what code already passed, and a person approves every order before McLeod is written.** Plan:
  `docs/plans/architecture/DISPATCH-WORKERS-PLAN.md`.
- **Roadside inspection challenges (DataQs)** — the owner's go, 2026-10-10. FMCSA's public open data
  holds **1,390** roadside inspections for USDOT 1864495 (2023-10-11 → 2026-10-07): 1,422 violations,
  230 out-of-service inspections, and 741 violations in the current SMS snapshot. Nothing in the
  product reads any of it. **D-S360-8: the engine challenges records that are wrong, never records
  that are real.** It detects from FMCSA's feed, freezes our own evidence at detection, decides with
  versioned deterministic rules, and lets AI draft only from findings that are already verified. A
  person files in DataQs under 18 USC 1001. A weak filing costs credibility with the state analyst
  who decides every one that follows, so the engine's first duty is to say "do not file".
  Plan: `docs/plans/safety-dqf/INSPECTION-CHALLENGE-PLAN.md`. The official sources it cites are in
  `docs/regulatory/fmcsa/`.

### Deferred, deliberately

- **SambaSafety MVR** (D-S360-4) — cost. Revival inherits the settled credential decision.
- **Planned/smart fueling** — production says one `fuel_plans` row ever; dormant-bannered
  2026-08-26. Re-validate demand before any build.
- **Adverse action (R10)** — waiting on counsel's FCRA answers, on purpose.
- **C# rewrite** — rejected (D-ARC2). The future TMS consumes the API.

## 4. How plans relate to this document

`docs/plans/<area>/` documents remain the build-level decision logs. This inventory is the map;
a feature not listed here needs a D-S360 decision before its plan starts. The 2026-08-26 truth
pass made the plan corpus trustworthy again — keep it that way: shipping a step means marking it
in its plan the same day.
