# Silvicom 360 — Architecture Contract

**Status: CANONICAL** (like `DESIGN-SYSTEM-CONTRACT.md` and `MIGRATION-DISCIPLINE.md`). Written
2026-08-26 from the re-founding decision, after a full audit of the codebase, schema, and plan
corpus found the mess was structural, not local: 151 flat files in `apps/api/src/services`, the
`drivers` table touched by 54 API files, one compliance fact stored in two unsynchronised places,
and four tables shipped with zero application code. This document names the architecture those
symptoms were missing. Decision IDs are `D-ARC*`; cite them the way `D-DQ6` and `D-DS11` are cited.

**The standing rule of this repo applies to this document too: gates outrank prose.** Where a
`lint:*` script and this document disagree, the gate is the contract and this file has rotted —
fix the file. §6 lists which gates enforce which decision, and which decisions are not yet
gate-backed (those are the ones a reviewer must hold by hand until the gate lands).

**Amended 2026-08-27** per `docs/plans/architecture/SEPARATION-PROGRAM-PLAN.md` (decisions
D-SEP1–12): three stale "lives in" paths corrected, two table ownerships transferred to their
measured writers, `manual-uploads` struck as a phantom, and the finance/maintenance modules
added to the matrices. Once `scripts/table-modules.json` lands (program step P0.2), that
manifest — not these tables — is the machine-read source of ownership and layer
(raw|core|derived); these matrices become its rendering.

---

## 1. The shape — D-ARC1

Silvicom 360 is a **data platform with a product on top**, and the architecture says so in three
layers:

```
  COLLECTORS        one module per external source; owns its raw/staging tables,
      │             its credentials, its rate limits, its vendor quirks
      ▼
  CORE STORE        the canonical entities every feature reads; each table has
      │             exactly one owning module
      ▼
  HARNESS           the features and reports sold to the user; reads core,
                    never a collector's internals
```

Dependency direction is **downward only**: harness → core → nothing; collectors → core (they
write canonical rows through core's interfaces). A collector never imports harness code; a
harness feature never imports a collector's internals or reads its staging tables. Two harness
features never import each other's internals — coupling between features goes through core or
through `packages/shared`.

**Amended 2026-12-02 — a fourth layer, the ORCHESTRATOR (D-ORC1,
`docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md`).** It sits below the harness in the
diagram because it depends on everything above it and nothing depends on it:

```
  COLLECTORS        …as above; each also owns its WRITE capabilities (D-ORC13) — the
      │             vendor credential and the vendor call stay in the collector
      ▼
  CORE STORE        …as above; signals (samsara_warnings, idle_episodes, …) live here
      ▼
  HARNESS           …as above; the Follow-ups desk is the one case desk (D-ORC7)
      ▼
  ORCHESTRATOR      playbooks: detect → verify → act → wait → recheck → resolve | escalate.
                    Reads core through module interfaces; acts ONLY through capabilities
                    (typed, idempotent, audited, risk-classed); never imports a collector's
                    internals or calls a vendor SDK.
```

Code decides; AI drafts, classifies, summarises and explains, and never chooses an action
(D-AIN7, D-ORC23). The orchestrator is still this monolith — TypeScript, same repo, same
contracts (D-ORC2), no workflow engine (D-ORC4: a 30-second runner tick over a run table, timers
as rows). Its two homes: the engine is the `ops` module (§4); playbooks compose several modules,
so they live in `apps/api/src/orchestration/playbooks/<key>/` with their pure gate logic in
`packages/shared/src/ops/playbooks/` — `orchestration/` was already the one place cross-module
chains are allowed (SEPARATION P1.8), and the warning desk and idle texts are its first tenants.

**This is a modular monolith, not microservices, on purpose.** One deploy, one Postgres, one
transaction boundary — but each module is shaped as if it could be extracted: own tables, own
interface, no reaching into a sibling. The EFS module (`apps/api/src/efs/` —
`capabilities/`, `harness/`, `orchestrator/`, `registry.ts`) is the proof this team can build
that shape; D-ARC1 generalises it instead of leaving it a one-off.

**D-ARC2 — the language stays TypeScript.** The single most valuable structural asset in this
repo is `packages/shared`: one set of Zod contracts consumed by the API, the web SPA, and the
React Native driver app. A backend rewrite in C# (considered 2026-08-26 because the future TMS
will be C#) would split that into two hand-synced languages — the exact disease the admin
console already demonstrates (seven types defined twice, drifted). The future TMS integrates
over the API surface this architecture produces; it does not dictate this codebase's language.

## 2. Collectors — one module per source

A collector owns: its credentials (dedicated `*_credentials` table with secretBox envelopes —
the 0091/0116/0012 precedent, reaffirmed when the SambaSafety fork was settled), its raw/staging
tables, its schedulers and pollers, its vendor error vocabulary, and the mapping into core rows.
Nothing outside the collector parses a vendor payload.

| Module | Today lives in | Sources | Staging/owned tables |
|---|---|---|---|
| `efs` | `apps/api/src/modules/efs/` (carved 2026-08-26 — registry, services, SOAP lib, card routes) | EFS SOAP + transaction feed | `efs_transactions`, `efs_processing_runs`, `efs_cards`, `efs_card_mutations`, `efs_card_control_settings`, `efs_card_control_approvers`, `efs_capability_promotions`, `efs_capability_proofs`, `efs_soap_credentials`, `efs_soap_client_certs`, `card_write_counters`, `imports` (transferred 2026-08-27 at the manual-uploads strike-out — its only writers are efs ingest services) |
| `samsara` | `apps/api/src/modules/samsara/` (carved 2026-08-26) | Samsara telematics | `samsara_warnings` (0653, the warning desk's staging — alert incidents, safety events, DVIR defects, ATIS/engine lamp episodes, HOS violations; read by the desk only through `modules/samsara`'s exported reads), `samsara_ifta_fetches`, `samsara_ifta_jurisdiction_miles`, `samsara_documents` (0445, 2026-10-08 — the driver documents drivers submit in Samsara's app, staged with photo ids and never vendor urls; the document reader's intake, `docs/plans/document-reading/DOCUMENT-READER-PLAN.md` Step 0.1), `hos_duty_segments`, `driver_hos_clocks` (0450, 2026-10-09 — each driver's remaining drive / shift / cycle / break time, current state overwritten by the clocks poll; the dispatch board's HOS column, `docs/plans/dispatch-loads/DISPATCH-BOARD-PLAN.md` DB3), `fuel_events` (transferred from `fuel` 2026-08-27 at P1.5 — its only writer is the Samsara webhook, and a collector owns its raw feed). (Corrected 2026-08-26 at the `idle` carve-out: `vehicle_engine_days` and `idle_telemetry_windows` went to `idle`. Corrected again 2026-08-27: `duty_equipment_segments` went to `driver-app` — its only writers are the duty RPCs of 0143, called exclusively from `modules/driver-app/dutySessions.ts`; nothing in `modules/samsara` touches it.) |
| `mcleod` | `apps/api/src/modules/mcleod/` (carved 2026-08-26) | McLeod SQL (via carrier VPN) | `tms_movements`, `mcleod_settlements`, `mcleod_ap_vouchers`, `mcleod_billing`, `load_external_payloads`, `tms_fleets` (0450, 2026-10-09 — which McLeod dispatcher login runs each TMS fleet code, an office-confirmed link like `tms_dispatchers.user_id`; DISPATCH-BOARD-PLAN DB2) |
| `psp` | `apps/api/src/modules/psp/` (carved 2026-08-26) | FMCSA PSP via vendor API | `psp_requests`. (`driver_authorizations` transferred to `recruiting` 2026-08-27 — recruiting is its only writer, `modules/recruiting/routes/authorizations.ts`; psp only reads it, `pspOrder.ts:197`.) |
| `medstop` | `apps/api/src/modules/medstop/` (2026-10-13, MEDSTOP-PLAN MS1) | Med-Stop C/TPA (`api.med-stop.com`, `Authorization: ApiKey`, key IP-bound to `api`) | `medstop_credentials` (sealed per-org key, D-MS2) · `medstop_employees` · `medstop_pools` · `medstop_selections` — a SNAPSHOT of Med-Stop's roster, random pools and selections, replaced whole by `medstop_replace_snapshot` on every hourly sweep · `medstop_requests` · `medstop_tests` (MS2, 0464) · `medstop_applicant_creates` (UX5c, 0471: one create attempt per application, claimed before the one POST) — MERGED by `medstop_merge` from a 400-day window, never deleted; `medstop_tests.result` is a testing record, read only through `canReadTestingRecords`. Read-only toward Med-Stop through MS2. New results act after each sweep (`outcomes.ts`: file the hiring `drug_test`, alert the DER); dispatch's return-to-duty door reads a violation through `medstopViolationOn`. The scheduler tells admins when the key nears expiry or the sweep fails or stops (`connectionAlert.ts`, `medstop_connection`, 0477). Read by Safety › Drug & Alcohol through `/api/drug-alcohol/program`. |
| `inspections` | `apps/api/src/modules/inspections/` (2026-10-11, IC1 of `docs/plans/safety-dqf/INSPECTION-CHALLENGE-PLAN.md`) | FMCSA open data on data.transportation.gov (six Socrata datasets, `FMCSA_DATASETS`) | `fmcsa_fetch_runs`, `fmcsa_raw_rows` (0457 — our roadside inspection record, versioned as served, append-only and RETENTION_FORBIDDEN; D-IC2). `roadside_inspections`, `roadside_inspection_units`, `roadside_violations`, `roadside_citations` (0458, IC1b — the typed record projected from it by `roadside_project`, each unit matched to a vehicle or trailer with its method; derived, rebuildable, a vanished record marked not deleted). Their first reader, 2026-10-13: `/api/roadside-inspections`, the §6 inbox's first slice and the Operations tab's Roadside card, and `/:id`, one inspection with its units, violations and court results — and, since 2026-10-14, each violation's CSA points from `@silvicom/sms-engine` (`read/inspectionSms.ts`, the package's first reader). `inspection_attributions` and `inspection_evidence_snapshots` (0473, IC5 — who was driving at each inspection and when, read from Samsara's assignments and GPS, both append-only and RETENTION_FORBIDDEN; the frozen Samsara answers themselves are gzipped in the private `inspection-evidence` bucket, not in the database; a person confirms or corrects the reading on `/:id` with `POST /:id/attribution`, a new row restating it, since 2026-10-14). Reads Samsara only through the collector's exported `makeSamsaraRawFetcher` (`inspections -> samsara`). Files an inspection's paper — ticket, court result, officer's copy — in `documents` (subject `roadside_inspection`, 0476) only through `evidence`'s `registerDocument`/`listDocuments`/`signDocumentDownload` (`inspections -> evidence`, IC2, since 2026-10-15); the compliance route, gated on `roster`, refuses that subject. The case and filing tables land in IC4, owned here |
| `hazmat-data` | `packages/hazmat-data`, `packages/hazmat-engine` | Versioned regulatory data | (pure packages, no tables — and gate-enforced to stay that way) |
| `sms-engine` | `packages/sms-engine` (2026-10-11, IC3 of `docs/plans/safety-dqf/INSPECTION-CHALLENGE-PLAN.md`) | FMCSA SMS Methodology v3.21 + Appendix A (generated from `docs/regulatory/fmcsa/`) | (pure, deterministic, no tables; `lint:boundaries` holds both. Parity with FMCSA's own snapshot is its test, `SMS_PARITY` says which BASICs are exact). Read by `inspections` only, in the API: the web shows its answers, never runs it |
| ~~`manual-uploads`~~ | — | — | **STRUCK 2026-08-27 (D-SEP12)** — it was a phantom: no `services/import*` ever existed at the carve-outs' end; `imports` is written only by `modules/efs` ingest services (ownership transferred there), and `import_rows` has zero application references (build-or-drop decided in program step P1.9). |
| `posted-prices` | `apps/api/src/modules/posted-prices/` (carved 2026-08-27, program step P1.5) | Pilot/Love's/Kwik Trip/Road Ranger posted fuel prices | `fuel_prices`, `fuel_prices_posted` (both moved with their only writers). Its five `fuel_stations` collector→core writes are pinned by name pending the P6.1 interface pass. |
| `fleetpal` | `apps/api/src/modules/fleetpal/` — **in build from 2026-09-10**, plan `docs/plans/maintenance/FLEETPAL-INTEGRATION-PLAN.md` (steps F0–F15, D-FP1–14); the module directory does not exist until F2 | FleetPal maintenance API (`openapi.fleetpal.io/v1`, bearer key) | planned: `fleetpal_credentials` · `fleetpal_sync_state` · `fleetpal_units` · `fleetpal_webhook_deliveries` (F2), then `fleetpal_work_orders` · `fleetpal_jobs` · `fleetpal_job_items` · `fleetpal_service_history` · `fleetpal_meters` · `fleetpal_pm_schedules` · `fleetpal_vendors` · `fleetpal_shops` (F6) and `fleetpal_defects` · `fleetpal_issues` · `fleetpal_expirations` (F7). **The collector writes no table it does not own** (D-FP2): stock and catalogue changes go through `modules/maintenance/inventory`'s exported `recordMovement` / `createPart`, and roster identity resolves inside `fleetpal_units` rather than as a column on `vehicles`/`trailers` (D-FP7). — **operational, not financial** (D-INV10, ruled 2026-09-08). What FleetPal owns is the repair job: work orders, PM schedules, DVIR defects, and what a job consumed. What it does NOT own is money. The financial contract this row carried from 2026-08-27 until 2026-09-08 — that a FleetPal work-order expense must project into `financial_entries` under a `maint:<vendor-invoice-or-wo-ref>` dedup_key computed identically for the McLeod AP voucher billing the same wrench — is **deleted**, not deferred: the 2026-09-03 fleet ruling (D-FLEET2, `docs/plans/financial/FINANCE-FLEET-REPORT-PLAN.md`) made `mcleod_gl_totals` × `mcleod_gl_accounts` the whole financial input, so there is no second door left for a dedup contract to guard. Parts cost does not arrive here either (D-INV11): GL `30230000 Shop Parts` already carries $270,670.22 inside a $1.42 M maintenance family tied to the printed income statement, and D-FS1's canonical index plus D-FLEET1/D-FLEET8 close the rest. D-SEP8's gate survives in its operational half — FleetPal still may not land a first row before its ingest contract is written, it is now an ownership contract against `maintenance` (the shelf is ours, the job is FleetPal's) rather than a dedup one against `financial`. **⚠ Per-unit repair COST is nevertheless built** (D-FP3, ruled 2026-09-10): FleetPal is the only source in the stack that knows what one truck cost to repair — `mcleod_gl_totals` has no equipment dimension at all — so `/v1/service-history` is staged and reported in the Maintenance section, **never in `financial_entries` and never in the fleet report**, and never without the coverage ratio that says what fraction of the GL maintenance family FleetPal actually saw (D-FP4). That is an operational number beside a completeness measure, not a second financial source, so D-FLEET1/D-FLEET2/D-FLEET8 are untouched. Plan: `docs/plans/maintenance/FLEETPAL-INTEGRATION-PLAN.md` (supersedes `INVENTORY-PLAN.md` §I14 as the queue; §2.7 there remains the ownership statement). **`repair_bill_mails` (0743, REPAIR-WORKER-PLAN RW-B3a, D-RW23/D-RW35)** — one row per repair bill file that reached 360 by mail (message × SHA-256), its `document_sources` id and the bills worker's outcome; written only by `modules/fleetpal/bills/` through `record_repair_bill_mail` and the worker's settle; a settled outcome is final. |
| `overture` | `apps/api/src/modules/overture/` (2026-12-07, RW-S1a = REPAIR-SEARCH-PLAN RS4, D-IRS10) | Overture Maps open data (places + divisions themes), extracted monthly by `.github/workflows/overture-places.yml` and published as a release asset of this public repository | `overture_releases`, `overture_places`, `overture_localities` (0739) — **global**, no org: open data that is the same for every carrier, like `fuel_stations`. One release serves at a time; a newer one is staged under its own key and flipped in by `overture_finish_release` only when its counts equal the extract's, keeping one previous release. No vendor key, no DuckDB in the app. Read by `roadrepair`'s location ladder and shop search (RS2 rungs 2/3/5, RS6) through this module's exported reads. |
| `fmcsa` | — not built | Clearinghouse §382.701, MCMIS | none yet |
| ~~`samba`~~ | — | SambaSafety MVR | **DEFERRED 2026-08-26** on cost (see DQF-EXECUTION-PLAN Phase E banner) |

## 3. Core store — every table has exactly one owner (D-ARC3)

The audit's sharpest finding: `fuel_transactions` is written by 35 API files and read directly
by five web features, and CDL/medical expiry lives in BOTH `drivers.*` columns (0098) and
`certifications` rows (0127) with nothing syncing them — a §391.51 compliance surface with two
disagreeing sources. That is what "no owner" costs.

**The rule:** every table is owned by exactly one module. Only the owner writes it. Readers
outside the owner go through the owner's exported interface (service function or RPC), not raw
`.from("table")`. RLS does not save us here — the API reads with the service role, which
bypasses RLS; ownership is the discipline that replaces it.

| Core module | Owns |
|---|---|
| `org` (identity & platform; carved 2026-08-27, `apps/api/src/modules/org/`) | `organizations`, `memberships`, `invites`, `org_modules`, `org_integrations`, `integration_credentials`, `api_keys`, `api_key_requests`, `api_key_usage_daily` (INTEGRATION-API D-API1/D-API19/D-API20, 0680), `org_usage_month`, `platform_admins`, `platform_audit_log`, `support_impersonation_grants`, `audit_logs` (append-only), `jobs`, `migration_markers` |
| `roster` (carved 2026-08-27, `apps/api/src/modules/roster/`) | `drivers`, `vehicles`, `trailers`, `driver_vehicle_assignments`, `driver_time_off` |
| `fuel` (carved 2026-08-27, `apps/api/src/modules/fuel/`) | `fuel_transactions`, `fuel_events`, `declined_transactions`, `fuel_cards`, `fuel_stations`, `station_geocode_learned`, `fuel_prices`, `fuel_prices_posted`, `fuel_price_days`, `fuel_discount_rules` |
| `evidence` (carved 2026-08-26, `apps/api/src/modules/evidence/` — first core-store module) | `documents`, `certifications`, `qualification_records`, `dq_exports` — the append-only set pinned in `RETENTION_FORBIDDEN` |
| `loads` (carved 2026-08-27, `apps/api/src/modules/loads/`) | `loads`, `load_stops`, `load_events`, `load_stop_photos`, `load_stop_eta_predictions` (0453, 2026-10-10 — the dispatch board's ETA to each truck's next stop, recorded hourly by `livemap`'s recorder through this module's index so DB7 can score it against the arrival; `docs/plans/dispatch-loads/DISPATCH-BOARD-PLAN.md`), `load_charges` (0639, 2026-11-20 — what each loaded McLeod load pays, projected from the raw mirror; API-only, sent only to holders of `dispatch.load_rates`; `docs/plans/dispatch-loads/LOAD-RATES-PLAN.md`) |
| `financial` | `financial_entries` (staging feeds arrive via the `mcleod` collector) |
| `document-reading` (planned 2026-10-08, D-DR1; `apps/api/src/modules/document-reading/` arrives at Step 1.3 of `docs/plans/document-reading/DOCUMENT-READER-PLAN.md`) | `document_sources`, `document_pages`, `document_page_classes`, `document_assemblies`, `document_assembly_pages`, `document_reads`, `document_read_reviews` (0448 + 0449, 2026-10-09, schema-only Step 1.2; 0454 + 0455, 2026-10-10) — every received paper as bytes in the private `document-intake` bucket (one file = one source), its canonical pages, every verdict on a page's class (the classifier's and each person's override, newest per page wins through `document_page_current_class`; Q-DR12), each version of which pages in which order are one document (an edit is a new assembly superseding the last, written only through `document_assembly_create`; D-DR14), each read under a profile (of one source, or since 0455 of one assembly — exactly one of the two), and each person's verdict on a field. Sources, pages, page classes, assemblies and reviews are append-only by trigger (a source's `matched_driver_id` alone may move, for the roster merge); a read is inserted queued and moved only by `document_read_transition`. Sources, page classes, assemblies and reviews are pinned in `RETENTION_FORBIDDEN` beside `hazmat_documents`. Features call the module's interface; none reads these tables (D-ARC1). |

† resolved: `terminals` was DROPPED at the roster carve-out (0259, 2026-08-27) after measuring zero
rows and zero FK references in production — a future terminals feature recreates it WITH a
producer, an ordering `lint:table-producers` now guarantees.

**The CDL/medical dual-source resolves toward `evidence`** when `roster` and `evidence` are
carved out: `certifications` is what the qualification gate (§391) already reads, so it is the
source of truth; the `drivers.cdl_*`/medical columns become a synced projection or are dropped.
Until that carve-out lands, treat `certifications` as authoritative in new code.

## 4. Harness — the features

Harness modules read core through owners' interfaces, own their feature-specific tables, and map
1:1 with `apps/web/src/features/*` (and `apps/driver/src/features/*`) on the client side.

| Module | Owns | Client feature(s) |
|---|---|---|
| `anomalies` (carved 2026-08-27, `apps/api/src/modules/anomalies/`) | `anomalies`, `anomaly_transitions`, `anomaly_thresholds`, `scoring_attempts`, `case_pattern_reports`, `pattern_sweep_requests`, `card_fraud_incidents`, `card_fraud_incident_attempts` | anomalies, dashboard |
| `fuel-spend` (carved 2026-08-26, `apps/api/src/modules/fuel-spend/`) | `fuel_statements`, `fuel_statement_lines`, `fuel_spend_days`, `fuel_recon_runs`, `fuel_exceptions`, `fuel_exception_events` | reconcile, reports, fuel |
| `ifta` | `apps/api/src/modules/ifta/` (built 2026-08-27, program step P1.10) — serves the 0256/0258 period reads via `/api/ifta/period`; the browser→staging path is closed. The RPCs' own samsara-staging reads remain the tolerated read, grandfathered at the SQL boundary. | ifta |
| `idle` (carved 2026-08-26, `apps/api/src/modules/idle/`) | `idle_events`, `idle_park_sessions`, `idle_rollup_days`, `idle_settings`, `idle_telemetry_windows`, `vehicle_engine_days`, `weather_cache` — sync and rollup deliberately together; the collector/harness seam inside idle runs through shared windows and evidence versions | fleet, dashboard |
| `performance` (carved 2026-08-27, `apps/api/src/modules/performance/`) | `driver_scores`, `driver_performance_weeks`, `driver_performance_settings` | drivers; driver-app score |
| `compliance` (DQF, binders) | (reads `evidence`; folded INTO `evidence` at the carve-out — binder rendering lives at `modules/evidence/dqBinder/`, routes mounted as `complianceRouter`; corrected 2026-08-27, the old `services/dqBinder/` path is dead) | compliance |
| `recruiting` (carved 2026-08-27, `apps/api/src/modules/recruiting/`) | `driver_applications`, `application_drafts`, `application_invitations`, `application_captures`, `applicant_dispositions`, `employer_inquiries`, `driver_employment_history`, `esign_consents`, `sms_consents`, `seven_day_statements`, `driver_authorizations` (transferred from `psp` 2026-08-27 — recruiting is its only writer). **Planned 2026-11-01 (D-AD17, `docs/plans/recruitment/ADS-AGENT-BUILD-WORKFLOW.md` D0):** `hiring_profiles` + `hiring_profile_versions`, `recruiting_openings` + `recruiting_opening_versions`, `recruiting_leads`, `recruiting_contacts` (append-only), `lead_match_verdicts`, `lead_conversions`, `recruiting_ai_outputs` — written from `modules/recruiting/leads/`, which implements the two seams `ads` defines (`AdBriefSource`, `LeadSink`) | recruitment, apply |
| `ads` (planned 2026-11-01, D-AD17; `apps/api/src/modules/ads/`, build steps A1–F1 of `docs/plans/recruitment/ADS-AGENT-BUILD-WORKFLOW.md`) | `ads_platform_connections` (sealed tokens, one per org × platform), `ads_settings_versions` (append-only; newest row is current, kill switch included), `ad_brand_kits` + `ad_brand_kit_versions`, `ad_concept_presets` + `ad_concept_preset_versions`, `ads_campaigns`, `ads_creatives`, `ads_approvals` (append-only), `ads_actions` (append-only — every vendor call that can move money or delivery), `ad_generations` (append-only — every Claude and Higgsfield call, the ads module's AI provenance), `ads_spend_hourly`, `ads_outcome_events` (append-only), `ads_market_wages` (global cache of BLS wage series for the planner's market evidence, 0630, D-AD35), `ads_swipe_entries` (the swipe file: pages and ad pictures a recruiter saved, read in place by the Researcher and the Swipe reader, 0632, D-AD36) | ads (settings, brand kit + presets, campaign flow); the leads queue is recruitment's |
| `hazmat` (carved 2026-08-27, `apps/api/src/modules/hazmat/`) | `hazmat_loads`, `hazmat_documents`, `hazmat_policies`, `hazmat_reviews`, `hazmat_runs` | hazmat |
| `dispatch` | (reads `loads`; carved UNDER `loads` — code lives at `modules/loads/dispatchLoads/`, mounted as `dispatchRouter`; corrected 2026-08-27) | dispatch |
| `messaging` (carved 2026-08-27, `apps/api/src/modules/messaging/` — took `device_push_tokens` from driver-app parking, its writers live here) | `message_threads`, `messages`, `message_reports`, `thread_participants`, `notification_events`, `notification_preferences`, `notification_reads`, `notification_dedupe_keys` | messages; driver-app messages |
| `driver-app` (server side; carved 2026-08-27, `apps/api/src/modules/driver-app/`) | `driver_app_features`, `driver_app_feature_overrides`, `driver_duty_sessions`, `driver_write_counters`, `duty_equipment_segments` (transferred from `samsara` 2026-08-27 — written only via the 0143 duty RPCs this module calls) | the driver app |
| `routing` (carved 2026-08-27, `apps/api/src/modules/routing/`, program step P1.7) | `geocode_cache`, `route_geometries`, `route_fuel_settings`, `fuel_plans`† (1 production row measured at the carve-out; the drop is the owner's call — program plan §6 Q8) | fueling |
| `insights` (carved 2026-08-27, `apps/api/src/modules/insights/`) | `ai_assistant_usage` (0584, F21 R2 — Ask AI's per-answer cost ledger, written only by `record_assistant_answer`, which also adds to org's `org_usage_month`; moves with the assistant to `modules/assistant` at PLAN Step 2b) — otherwise the cross-cutting read-only harness (reports, askData, AI route); its remaining raw reads are pinned for the P6.1 burn-down | reports, dashboard |
| `accounting` (planned 2026-08-27, D-SEP6/7; program steps P3–P5) | the reporting/config tables it creates (CPM rules, allocation rules) — reads `financial` + `mcleod` through owner interfaces | accounting |
| `billing` (planned 2026-08-27, D-SEP6/7; program steps P3–P5) | the AR/invoice surfaces it creates — reads `financial` + `mcleod_billing` through owner interfaces; projects revenue onto `loads` | billing |
| `followups` (built 2026-11-26, `apps/api/src/modules/followups/`, `docs/plans/maintenance/WARNING-DESK-PLAN.md`) | `follow_up_rules`, `follow_ups`, `follow_up_actions` (0653) — the warning desk: one follow-up per repeating Samsara warning, worked by a person in Maintenance. Reads `samsara_warnings` only through the collector's exported reads, composed in `orchestration/warningDesk.ts`; `follow_up_actions` is append-only (WD011) and written only by `transition_follow_up`. | maintenance |
| `roadrepair` (built 2026-11-30, D-S360-9; `apps/api/src/modules/roadrepair/`, `docs/plans/maintenance/REPAIR-SEARCH-PLAN.md`) | `repair_shops`, `repair_shop_claims` (0673); `breakdowns`, `breakdown_events` at RS5 — breakdowns and repair search. Imports no other module: FleetPal's repair stores (`fleetpal`'s `readRepairVendorLocations`) and chain stores by number (`fuel`'s `readChainStations`) are wired in by `orchestration/repairShops.ts`, which the FleetPal sweep job calls after each sweep. `repair_shop_claims` is append-only (RS001). | maintenance + dispatch |
| `broker-mail` (built 2026-11-24, `apps/api/src/modules/broker-mail/`, `docs/plans/dispatch-loads/BROKER-MAIL-READER-PLAN.md`; the mail gateway `apps/mail-gateway/` writes only through `mailgw_*` functions, D-BMR3) | `mail_gateway_config`, `mail_gateway_mailboxes`, `mail_gateway_cursors`, `mail_gateway_cycles`, `broker_mail_messages` (0643); `broker_mail_settings` (0649); `broker_mail_backups` (0651); `broker_mail_drafts`, `broker_mail_compose_usage` (0656); `mail_gateway_list`, `mail_gateway_list_events`, `mail_attachment_inbox` (0738, REPAIR-WORKER-PLAN D-RW22/Q-RW14) — the ONE list of mailboxes 360 reads, each with its purposes (`broker_mail`, `repair_bills`), and the inbox a repair bill's bytes cross on their way to `document-reading`'s intake. The list is written only by `mail_gateway_set_mailbox`/`mail_gateway_remove_mailbox`; `mail_gateway_list_events` is append-only. | dispatch (broker mail) + maintenance (repair bills) |
| `ops` (planned 2026-12-02, D-ORC3; `apps/api/src/modules/ops/`, lane K of `docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md`) — **layer 4, the orchestrator's engine, not a harness feature**; listed here because it is a module like these. The one exception to Q-PH8's module freeze (Q-ORC1, ruled 2026-12-02, `platform-hardening-log/2026-12-02-q-orc1-ops-module-exception.md`), on condition that every table declares its lifecycle in `scripts/table-modules.json` from birth and the high-growth ones are partitioned by month from their first migration | planned at ORC-K2: `ops_playbook_settings` (mode `off · watch · confirm · act` per org × playbook, pilot, holdout, limits — D-ORC11), `ops_playbook_runs` (one playbook working one subject; claimed by the runner with `FOR UPDATE SKIP LOCKED` + a lease), `ops_playbook_steps` (append-only — each step written BEFORE its effect, unique per run × step × attempt), `ops_actions` + `ops_action_events` (append-only) — **PH-62's generic outbox** (Q-ORC9 (a)) for every target that has no ruled ledger of its own; EFS keeps `efs_card_mutations` and McLeod keeps D-MK6's tables, both behind one `LedgerAdapter` interface (D-ORC14) — and `ops_promotions` (append-only — each mode promotion is an owner act with its evidence, D-ORC11). Contracts (playbook contract, modes + promotion rules, run state machine, `defineAction`) in `packages/shared/src/ops/` and `packages/shared/src/capabilities/` (ORC-K1). | operations (lane R), settings › operations |
| `maintenance` (built 2026-08-27, D-SEP8; program step P5.3, `apps/api/src/modules/maintenance/`) | **Four tables today:** `maintenance_inspectors`, `vehicle_inspections`, `vehicle_inspection_items`, `maintenance_print_profiles` (plus, since 0526 on 2026-10-28, `print_stations`, `printers`, `print_defaults` and `print_jobs` — printers chosen once in Settings and the server-side print queue behind every Print button, `docs/plans/maintenance/PRINTERS-AND-SCANNERS-PLAN.md`; written only by `modules/maintenance/printing/`, and read by the print station program through `/api/print-station`) — the §396.17 annual inspection (D-S360-6, `docs/plans/maintenance/ANNUAL-INSPECTION-PLAN.md`), its first owned tables. The print-profiles hedge this row carried ("only if the office keeps printing onto pre-printed stock") is retired: A8 was ruled against, then reversed when the owner used the page — the truck copy IS printed onto the pre-printed pads, and 0283 shipped (that plan's §8 B5). **Four of inventory's ten have ARRIVED** (D-S360-7, `docs/plans/maintenance/INVENTORY-PLAN.md`): `stock_locations`, `parts`, `part_stock` and `part_movements` shipped at step I2 (migration 0331, 2026-09-09), and step I3 mounted `/api/maintenance/inventory/…` over them, so the module owns **eight tables today**. `part_movements` is append-only by trigger (`IV011`) and is the ledger `part_stock.quantity_on_hand` projects from — `record_part_movement` is its only writer (D-INV4). Six still to come: `stock_count_sessions` (I5), `asset_types`, `inventory_assets`, `asset_movements`, `kit_expectations` (I7), `inventory_settings` (I11). That plan's step text says "nine", counting the nine that land through I7; the tenth is I11's settings row on `idle_settings`' shape. Repair spend still arrives as McLeod AP via `financial` (`category='maintenance'`) — and stays the only door: the `fleetpal` collector is operational-only (D-INV10) and parts cost never reaches Finance (D-INV11). ⚠ The inspection feature writes NO table it does not own: the report PDF is filed through `evidence`'s interface, the expiry through `roster`'s (D-AVI10). Inventory holds the same line — equipment is read through `roster`'s interface (I9 adds `listEquipmentIdentities` there first), and no inventory table takes a `drivers` FK at all (D-INV3: an asset's holder is a unit, never a person). **360 repair work orders** (RW-W1, migration 0737, `docs/plans/architecture/REPAIR-WORKER-PLAN.md` D-RW24): `repair_work_orders` and append-only `repair_work_order_events` (`RW005`) — every repair is drafted here (by the `repair_bills` worker from a bill, the `repairs` worker from a breakdown case, or a person) and reaches FleetPal only after a holder of `maintenance.approve_work_orders` approves it; an approved order reaches FleetPal through the `repair_work_orders` playbook (D-RW31, RW-W4: its subject is the order, its detector sweeps every order waiting or approved, and it plans `fleetpal.open_work_order`), which records the FleetPal ids back through `act_on_repair_work_order` — Approve itself only moves the order. `draft_repair_work_order` and `act_on_repair_work_order` are the only writers; routes live in `modules/maintenance/workOrders/` (RW-W2). 0742 (RW-W1b, D-RW33) adds FleetPal's three required fields — `priority`, `repair_priority_class`, `started`, value sets from FleetPal's live-spec enums — which a drafter may propose and without which `approved` is refused. The `fleetpal` collector still writes no table it does not own (D-FP2). | maintenance |

† Known-dead or near-dead per the 2026-08-26 audit (`ai_verifications` was dropped at 0260;
`fuel_plans` has one production row ever). Each module's carve-out PR decides build-or-drop;
this matrix records ownership, not endorsement.

This matrix is the **initial assignment**, made from the audit's read of who actually writes
what. A carve-out PR may move a table with a stated reason — what it may not do is leave a table
unowned or co-owned.

**D-AD17 (2026-11-01) · `ads` is industry-neutral; recruiting plugs into it through two
interfaces.** `ads` knows platforms, campaigns, creatives, spend, rules, outcome feeds and the
orchestrator, and nothing about drivers: no `ads` file imports `modules/recruiting`, and no `ads`
table has a `drivers` or `driver_applications` FK. What it advertises arrives as an
`AdBriefSource` (an opening's facts, allowed claims, area and form questions); every platform lead
leaves as a call to a `LeadSink`, which hands stage changes back for the outcome feed. Both
interfaces live in `packages/shared/src/ads/contracts.ts`; recruiting implements both in
`modules/recruiting/leads/`. A second brief source (a fuel-card offer, a customer campaign) plugs
into the same module. The ads module's AI provenance is `ad_generations`, not
`recruiting_ai_outputs` — a model call made to compose an ad is an ads fact, and writing it into a
recruiting table would be the cross-module write D-ARC3 forbids.

## 5. Migration strategy — strangler, not rewrite (D-ARC4)

The 258 migrations and their commit narratives encode incident-bought knowledge (the 46× SQL
inlining regression, the PostgREST `p_org` default, the McLeod batch-settlement timestamps). A
rewrite discards the knowledge and keeps the authors. So:

1. **New code lands inside a module.** A new service file in a flat directory is a review
   rejection once the module skeleton for its area exists.
2. **Old code moves when touched.** Fixing a bug in `services/fuelReconRun.ts` means moving it
   into `fuel-spend` in the same PR, budget permitting.
3. **Active streams carve out first.** Fuel/IFTA is under active development — it proves the
   module rules the way EFS proved the folder shape. Dormant areas move last.
4. **One module per carve-out PR**, and the carve-out PR is where that module's known schema
   defects (§3, §4 daggers) get resolved — not in a separate big-bang schema cleanup.

## 6. Enforcement — what is gated vs. hand-held

| Decision | Gate | Status |
|---|---|---|
| Feature isolation, web + driver | `lint:boundaries` (`check-feature-boundaries.mjs`) | live |
| Hazmat purity | same script | live (gap: `hazmat-placards` unscanned) |
| RLS on every table | `check-rls.mjs` | live |
| Migration numbering | `check-migration-versions.mjs` | live |
| File/function budgets | `lint:filesize` / `lint:funcsize` | live — **and the gap this row claimed is closed**, re-measured 2026-09-08 while writing INVENTORY-PLAN I0. `check-file-size.mjs` scans `SCAN_DIRS = ["apps", "packages"]` (`:57`) over `SOURCE_EXT = .ts, .tsx, .vue` (`:122`), so web `.vue`, driver `.tsx` and `packages/shared` are all inside the 500/450 budget; `.tsx` was added at the point it was found to be silently exempting all 68 driver UI files (that script's header, `:26`). `lint:funcsize` is still `apps/api/src` only, by design — a router factory is a flat list, not a function to budget. The inventory forms are extracted from the first commit because `.vue` counts. |
| **apps/api module isolation** | `check-feature-boundaries.mjs`, armed for `apps/api/src/modules` | live 2026-08-26 — fires on the first carve-out |
| **Table ownership** (write-site freeze: a new writer is a deliberate manifest edit) | `check-table-writers.mjs` + `scripts/table-writers.json` | live 2026-08-26; **collapsing as promised** — the out-of-owner grandfather list went 70 → 63 across Phases 1–6 (P1 moves, P1.4b/P2.5 owner interfaces, P6.1 settings endpoints + one-shot deletions), with the remaining clusters named in the program plan's P6.1 marker |
| **Every table has a producer** (would have caught `financial_entries`, `terminals`) | `check-table-producers.mjs` | live 2026-08-26 (6 waivers after 0259 retired terminals, each naming the plan that owes the producer) |
| Contracts only in `packages/shared` + vendor parsers never in a browser bundle | `check-shared-contracts.mjs` (`lint:shared-contracts`) | live 2026-08-27 (P6.2) — the last hand-held rule is gated; it caught two live name collisions during its own authoring |
| **Table→module→layer manifest** (D-SEP2) | `check-table-modules.mjs` + `scripts/table-modules.json` | live 2026-08-27 (P0.2) — chained onto `lint:table-writers` |
| **Table access respects layers** (D-SEP1) | `check-table-access.mjs` over `.from()` literals, dynamic-`.from()` indirection AND new migration SQL | live 2026-08-27 (P0.3) — chained onto `lint:boundaries` |
| **SECTION_ACCESS matrix ↔ RLS policy role lists in sync** | `lint:section-policies` (`check-section-policies.mjs`) | live 2026-08-27 (P0.4) — chained onto `lint:rls`; route-mount half lands at P4.2 as a runtime test |

All three re-founding gates run in CI since 2026-08-26 (`.github/workflows/ci.yml`), alongside
the three design gates (`lint:codegen`, `lint:token-schema`, `lint:light-dark`) that had existed
since 2026-08-23 without ever being wired in. What remains hand-held is the contracts rule — and
this repo's own history (`gates-outrank-the-design-contract`) says hand-held rules rot, so it is
the natural next gate.

## 7. Related canon

- `docs/SILVICOM-360.md` — what the product is; the feature inventory this architecture serves.
- `docs/MIGRATION-DISCIPLINE.md` — schema change rules (unchanged by this document).
- `docs/DESIGN-SYSTEM-CONTRACT.md` — UI canon (unchanged).
- `docs/plans/mcleod/FINANCIAL-STORE-PLAN.md` — the `financial` core module's build plan.
- `docs/plans/architecture/SEPARATION-PROGRAM-PLAN.md` — the active program (D-SEP1–12) finishing
  the data-layer separation and building `accounting`/`billing`/`maintenance` on it; its §4
  execution protocol governs every step referenced above.
- Root `CLAUDE.md` — the enforced-rules digest; its `src/features/<name>` rule becomes true for
  `apps/api` only as carve-outs land.
