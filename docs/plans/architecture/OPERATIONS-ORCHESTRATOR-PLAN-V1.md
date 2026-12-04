> **⚠ SUPERSEDED IN PART, 2026-12-03 — read `OPERATIONS-ORCHESTRATOR-PLAN.md` (v2) first.** The owner corrected
> the direction: AI workers that SOLVE problems inside a harness that bounds them, no Operations pages, no promotion
> ladder (`orchestrator-log/2026-12-03-owner-direction-solve-not-show.md`). This file is kept unchanged below so
> that every D-ORC1–D-ORC45 and Q-ORC1–Q-ORC24 cited in code, migrations and logs still resolves; v2 §10 says, for
> each one, whether it is kept, changed or superseded.

# Operations orchestrator — the fourth layer that watches, verifies, acts, follows up and reports · 2026-12-02

**Status:** PLAN, written 2026-12-02 against `origin/main` `6974764f3` (migrations end at
`0688_equipment_items.sql`). Nothing below is built. **All twelve questions RULED 2026-12-02 by Miki:
"as recommended"** (§7). **Amended 2026-12-02 (owner ruling): drivers are messaged through our own driver app and SMS, never Samsara's in-cab messages** — D-ORC15, D-ORC18, Q-ORC3, Q-ORC4, ORC-M2 and ORC-P2 rewritten (log `orchestrator-log/2026-12-02-driver-channel-ruling.md`). No owner action blocks driver messaging any more.

**Amended 2026-12-03 (enterprise-grade amendment, §4b):** decided under the owner's delegation after the
coordinator's audit (log `orchestrator-log/2026-12-03-plan-amendment.md`).
- New decisions D-ORC31–D-ORC45, covering:
  - a review ledger;
  - harm checks with a breaker;
  - promotion preconditions;
  - suppression;
  - a circuit breaker per data source;
  - deferred actions;
  - cases opened through a capability;
  - section desks;
  - SLOs and alarms;
  - effect measurement;
  - a one-way idle-texts handover.
- New questions Q-ORC13–Q-ORC19, ruled.
- New steps ORC-K5, ORC-K6, ORC-C4, ORC-M4, ORC-P2b and ORC-R2b.
- §8.3 now says exactly what the first promotion needs.

Decision IDs **D-ORC1–D-ORC45**, questions **Q-ORC1–Q-ORC24**, steps **ORC-K\*, ORC-M\*, ORC-C\*, ORC-P\*, ORC-R\*** (lanes, §8).
Progress goes in `docs/plans/architecture/orchestrator-log/` — one file per entry, never into this file's
body (two chats appending one log conflict; memory "plan progress log").

**Where it came from.** The company owner's e-mail of 2026-12-02 ("Silvicom 360 — fully integrated AI-powered
fleet monitoring and automated response system", 13 sections, five phases), and Miki's ruling the same day:

> Collect all data through Silvicom 360's own collectors. Modernise the harness so it works with an
> orchestrator. Add a fourth layer, a modern orchestrator — code that is our intelligence brain. Message and
> track everything from Silvicom 360. Every other connected service is a source of data. The McLeod API Kit
> arrives soon and goes into the orchestrator. Almost everything automated, AI-powered, and controlled.

**Read first, in this order:** `docs/ARCHITECTURE.md` (D-ARC1 three layers) · `AI-NATIVE-PLATFORM-PLAN.md`
(D-AIN3 registry, D-AIN7 autonomy ladder, D-AIN9 no workflow engine, §10 security) ·
`PLATFORM-HARDENING-PROGRAM-PLAN.md` (D-PH11/Q-PH8 module freeze, PH-62 outbox) ·
`docs/plans/maintenance/WARNING-DESK-V2-PLAN.md` · `docs/plans/maintenance/IDLE-TEXTS-PLAN.md`.

---

## 0. The plan in one paragraph

Silvicom 360 already has three layers — collectors, core store, harness (D-ARC1) — and already has the first
pieces of a fourth: `apps/api/src/orchestration/` runs the warning desk and idle texts, the idle-text gate is a
10-check pure function that holds on any missing fact, and the EFS module proves an idempotent action ledger.
This plan turns those pieces into **one engine**: every operational problem becomes a **case** on one desk;
each kind of problem has a **playbook** written in TypeScript (detect → verify → act → wait → recheck →
resolve or escalate); every outside action goes through a typed, idempotent, audited **capability**; every
message to anyone is one row in a **communication ledger**; and each playbook climbs an **autonomy ladder**
(watch → confirm → act) only when its measured precision earns it. Code decides. AI drafts, classifies,
summarises and explains, never chooses an action. No new framework, no new server, no second source of truth.

## 1. Glossary — every word in this plan means exactly this

Chats building this plan use these words and no synonyms. A PR that introduces a different word for one of
these is wrong.

| Word | Means | Stored in | Example |
|---|---|---|---|
| **Signal** | One raw fact that something may be wrong, as a source reported it | The source's own table (`samsara_warnings`, `idle_episodes`, `card_fraud_incidents`, `fuel_exceptions`, …) | Samsara says ATIS lamp on, trailer 5312, 14:02 |
| **Case** | One operational problem a person or a playbook owns until it is closed | `follow_ups` (D-ORC7) | "Trailer 5312 tire warning — driver called, waiting" |
| **Colour** | The case's status for management: GREEN resolved · YELLOW waiting · RED confirmed and unresolved · GRAY false or not enough data | Derived, never stored (D-ORC9) | |
| **Playbook** | The code that handles one kind of case, start to finish | `apps/api/src/orchestration/playbooks/<key>/` + pure logic in `packages/shared/src/ops/playbooks/<key>.ts` | `idling`, `tires`, `low_fuel` |
| **Run** | One playbook working one subject once | `ops_playbook_runs` | truck 765, idle since 14:02 |
| **Step** | One thing a run did, recorded once, never edited | `ops_playbook_steps` (append-only) | `verify` → held "At a pickup" |
| **Gate** | The pure verify function: facts in, `{ act }` or `{ hold: reason }` out | `packages/shared` | `idleTextDecision` |
| **Capability** | One typed action on an outside system or on our own data, with its risk class | Registry in `packages/shared/src/capabilities/` (D-AIN3) | `messaging.message_driver`, `fleetpal.open_work_order` |
| **Action** | One attempt to perform a capability, with its idempotency key | The capability's ledger (D-ORC14) | message to driver 4411, key `run:…:notify:1` |
| **Communication** | One message to or from a person outside the office user's screen, any channel | `communications` + `communication_events` (D-ORC17) | Driver app message, read 14:31 |
| **Mode** | How far a playbook may go for one org: `off · watch · confirm · act` | `ops_playbook_settings` (D-ORC11) | idling = `watch` |
| **Pilot** | The vehicles a playbook in `confirm`/`act` may touch; everything else stays `watch` | same | 20 trucks |
| **Holdout** | Matched vehicles kept in `watch` on purpose, to measure the effect | same | 20 trucks |
| **Policy principal** | The named, non-login identity a playbook acts as, e.g. `policy:idling` | Audit rows (AI-NATIVE §10) | |
| **Briefing** | A scheduled management report, figures computed, prose drafted | Mail + page (D-ORC25) | Daily 07:00 CT |

## 2. What exists today (verified on `origin/main`, 2026-12-02)

| Piece | Where | Reuse as |
|---|---|---|
| Job queue: `jobs` with `run_after`, `dedup_key`, `priority`, leases, retries (`claim_next_job` SKIP LOCKED) | `supabase/migrations/0095_jobs_queue.sql`, `apps/api/src/queue/` | Background work of playbooks. ⚠ Production runs `JOB_EXECUTION_MODE=inprocess`; `run_after` only fires for kinds on `inprocessDrain.ts`'s allowlist (every 2 min). D-ORC4 does not depend on it. |
| Schedulers, one process per lane, leases | `apps/api/src/schedulers.ts`, `platform_scheduler_leases` (0506), lanes `egress · general · mail` | The runner tick (D-ORC4) is one more scheduler in `general` |
| Cross-module chains home | `apps/api/src/orchestration/` (warningDesk, idleTexts, nightlyReconcile, repairShops) | Playbooks live here (D-ORC3) |
| Case table + append-only action log, assignees, call-back, snooze, outcome codes, bulk door | `follow_ups`, `follow_up_actions` (0653), 0665 `act_on_follow_ups`, `apps/api/src/modules/followups/` | THE case table (D-ORC7) |
| Signals from Samsara: alerts, safety, DVIR, ATIS, lamps, HOS | `samsara_warnings` (0653), `modules/samsara/warnings/` | Unchanged; playbooks read them |
| Idle episodes + 10-check gate + Watch/On switch + send path | `idle_episodes`, `idle_texts`, `idle_text_settings` (0677); `packages/shared/src/idleTexts.ts:220`; `orchestration/idleTexts*.ts` | First playbook, ported not rewritten (ORC-P1) |
| Idempotent action ledger | `modules/efs/orchestrator/{ledger,plan,dispatch}.ts`, `efs_card_mutations` (0177, unique `(org_id, idempotency_key)`) | The shape of D-ORC14 |
| Capability contract (writes, EFS only) | `packages/shared/src/efs/types.ts:54` `CapabilityContract` | Generalised by D-ORC13 |
| Assistant read registry (AIN-1) | `apps/api/src/lib/assistantCapability.ts`, `packages/shared/src/assistantContract.ts` | Same registry, read half (D-AIN3) |
| Notifications, push, alert routing | `notify()` (`messaging/notify.ts:62`), `sendAlerts` (0598 routes/contacts/deliveries) | Escalation delivery (D-ORC22) |
| SMS (Telnyx), consent, suppression, quiet hours | `lib/sms.ts`, `sms_outbox` (0376), `driver_text_numbers` (0666), `messaging/driverLine.ts`, `smsQuietHours.ts` | SMS channel adapter (D-ORC18) |
| Driver app messages: office↔driver threads, read markers, private Realtime, push | `messages`, `message_threads`, `thread_participants.read_seq/last_read_at` (0096, 0514), `messaging/messages.ts`, `notify()` push | App channel adapter (D-ORC18) |
| E-mail (Brevo) | `lib/mailer.ts:77` | Briefing delivery |
| Feed freshness | `samsara_feed_alerts` (0321), `samsaraFeedHealth.ts`, `/samsara/feed-pulse` | Stale-data rule (D-ORC6) + connector health |
| AI client, usage ledger, request id, `query_data` | `lib/anthropic.ts`, `ai_assistant_usage` (0584/0669), `middleware/requestId.ts`, `assistantDataQuery.ts` | AI steps (D-ORC23) |
| Audit | `audit_logs`, `writeAudit` (`lib/audit.ts:44` — entityId must be a uuid) | Every act |
| Truck tire pressure | Samsara Readings API `axle{1-6}tirefromleft{1-4}pressure`; 61 trucks (all MY2027 International + 5 Freightliner); 0 psi = sensor dropout | Tires playbook (ORC-P3) |
| Trailer tires | ATIS lamp only (`atisLamp`), 120+ trailers; **0 trailers report pressure** | same |

**Not built anywhere:** a write registry beyond EFS (D-AIN3's
sideEffect/approval/idempotency fields); PH-62's outbox; D-API8's event catalogue (`events` module, API-6);
McLeod write pipeline (D-MK6); server-side "call after text" for idling (D-IT12); escalation columns on
`follow_ups`; any management e-mail report.

## 3. Research the decisions rest on (2025–2026)

| Topic | Finding | Source |
|---|---|---|
| Workflows vs agents | "Workflows: predefined code paths"; use the simplest pattern that works; agents for open-ended problems only | Anthropic, *Building effective agents* — https://www.anthropic.com/research/building-effective-agents |
| Human control | Humans keep control before high-stakes and irreversible actions | Anthropic, *Framework for safe and trustworthy agents* (2025-08) — https://www.anthropic.com/news/our-framework-for-developing-safe-and-trustworthy-agents |
| Tool risk rating | Rate each tool by read/write, reversibility, permissions, financial impact; pause high-risk; escalate after failure thresholds | OpenAI, *A practical guide to building agents* — https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf |
| Gates on tool calls | Scope human approval to specific tool calls, persist state at gates | Microsoft Azure Architecture Center — https://learn.microsoft.com/en-us/azure/architecture/ai-ml/guide/ai-agent-design-patterns |
| Excessive agency | Minimum tools, minimum scopes, human approval for high impact, **authorisation enforced downstream, not by the LLM** | OWASP LLM06:2025 — https://genai.owasp.org/llmrisk/llm062025-excessive-agency/ |
| Agentic threats | ASI01 goal hijack, ASI02 tool misuse, ASI03 privilege abuse, ASI08 cascading failures, ASI09 rubber-stamp approvals | OWASP Top 10 for Agentic Applications (2025-12) — https://genai.owasp.org/ |
| Durable execution | For hundreds of runs/day, own Postgres queue + state table + timers is enough; DBOS (MIT library on our Postgres) is the upgrade path — but its multi-process recovery needs the paid Conductor; Temporal = new cluster; Trigger.dev self-host "not production-ready"; Inngest self-host Postgres "experimental"; Restate not on Postgres | https://www.dbos.dev/dbos-pricing · https://lucumr.pocoo.org/2025/11/3/absurd-workflows/ · https://trigger.dev/changelog/trigger-v4-ga · https://www.inngest.com/changelog/2025-01-20-postgres-self-hosting |
| Outbox | Business write + outbox row in one transaction; relay polls `FOR UPDATE SKIP LOCKED`; NOTIFY only as a doorbell (it takes a global commit lock — Recall.ai outages 2025-03) | https://www.recall.ai/blog/postgres-listen-notify-does-not-scale |
| Idempotency | Persist the key BEFORE the outside call; store the first result; one phase per foreign mutation | https://brandur.org/idempotency-keys · https://docs.stripe.com/api/idempotent_requests |
| Alerts vs incidents | Signals carry a dedup key and group into incidents; acknowledged stops paging; **a resolved alert does not close an accepted incident** — only untouched ones auto-close; maintenance windows suppress | https://docs.pagerduty.com/developer/send-alert-event · https://docs.incident.io/alerts/grouping-alerts |
| Autonomy levels | Five levels by the human's role (operator → observer), emergency off at every level; not an industry standard | Feng, McDonald & Zhang, arXiv 2506.12469 — https://arxiv.org/abs/2506.12469 |
| Staged rollout | Shadow mode can veto, never approve; shadow cannot measure the human response, so a canary/pilot is still needed; minimum sample guards | Practitioner guides (marked third-party) |
| Evals | Regression evals ~100% pass, 20–50 real cases to start, grade outcomes; LLM judges validated against expert labels by precision/recall | https://www.anthropic.com/research/demystifying-evals-for-ai-agents · https://hamel.dev/blog/posts/llm-judge/ |
| AI telemetry | OpenTelemetry `gen_ai.*` conventions still "Development" (2026-11) → our own ledger is the record | https://opentelemetry.io/docs/specs/semconv/gen-ai/ |
| MCP / A2A | MCP spec 2026-07-28, under the Linux Foundation's Agentic AI Foundation; A2A v1.0 (2026-03). Neither inside one product; MCP later as an outside read surface | https://modelcontextprotocol.io/specification/2026-07-28 |
| Samsara messaging *(not used — D-ORC18 amended 2026-12-02; kept as the research behind that choice)* | `POST /v1/fleet/messages` (legacy, `driverIds[]`, ≤2,500 chars, scope Write Messages) **returns no id**; `GET /v1/fleet/messages` has `isRead`, `sender.type`; no webhook — poll; driver app hides messages while Driving | https://developers.samsara.com/docs/driver-dispatch-messaging |
| Samsara limits | 150 req/s per token, 200 per org; per-endpoint tiers (writes ~100/min, most GETs 5/s) **shared with every integration on the account**; 429 + Retry-After | https://developers.samsara.com/docs/rate-limits |
| Samsara webhooks | At-least-once, ~5 retries then dropped, no replay → poll + reconcile | https://developers.samsara.com/docs/webhooks |
| Samsara agents | Agent Studio GA 2026-10-13 (no-code, templates, voice); Samsara MCP GA 2026-09 (40+ read-only tools) | https://www.freightwaves.com/news/samsara-makes-ai-agent-platform-generally-available-reports-7x-adoption-growth · https://www.samsara.com/blog/introducing-samsara-mcp |
| SMS law | FCC revocation rule (2025-04-11): any reasonable opt-out, honour within 10 business days; toll-free verification needs a business registration number from 2026-01-01; unregistered 10DLC blocked since 2025-02-01. In-app (ELD app) messages are outside TCPA by inference only — counsel to confirm | https://activeprospect.com/blog/tcpa-revocation-of-consent/ |
| Idle reduction evidence | Vendor case studies only: −14% to −59% (Geotab California Freight −59% cost); none isolates automated messages → plan on 10–30% and prove with a holdout | https://www.geotab.com/case-study/california-freight/ |
| *2026-12-03:* Shadow → autonomy | Run a new behaviour in shadow mode, then gate the step to less oversight on override rates staying low over a defined period. No source gives an authoritative threshold (ours stay Q-ORC6's) | MLflow guide — https://mlflow.org/articles/tags/canary-prompts/ |
| *2026-12-03:* Review load | Routing everything to people builds a backlog (one report: 14,000 items); undisciplined oversight fatigues reviewers → bounded, sampled review queues | https://dev.to/taimoor__z/-human-in-the-loop-hitl-for-ai-agents-patterns-and-best-practices-5ep5 · Gartner abstract (2026-07) — https://www.gartner.com/en/documents/8109697 |
| *2026-12-03:* Guarded rollouts | A breached guardrail rolls the flag back automatically; a kill switch must wrap the whole path with a tested fallback — a partial kill switch (UI off, backend running) is worse than none | https://docs.datadoghq.com/feature_flags/use_cases/progressive_rollouts/ · https://launchdarkly.com/blog/kill-switches-progressive-rollouts-user-targeting/ · https://vwo.com/blog/feature-flag-best-practices/ |
| *2026-12-03:* Suppression and breakers | Suppressed alerts are stored and viewable, never silently dropped; a circuit breaker stops a pipeline on bad data and needs a reset path | https://support.pagerduty.com/docs/event-management · https://learn.microsoft.com/azure/architecture/patterns/circuit-breaker · https://www.montecarlodata.com/blog-airflow-shortcircuitoperator-data-circuit-breaker |
| *2026-12-03:* Durable deferral | A deferred retry is a row with a due time and a stable identity, not a sleeping worker; external sends stay idempotent | https://oneuptime.com/blog/post/2026-08-14-worker-sleep-vs-delayed-retry-queue/view · https://docs.dbos.dev/python/examples/outbox |
| *2026-12-03:* SMS law, update | FCC order in force since 2026-11-25 (Federal Register 2026-10-26). It replaces the "revoke all" rule. An opt-out from informational messages may be limited to the category that prompted it. Callers may designate an exclusive revocation method (e.g. reply STOP). The order does not cover push or in-app messages; counsel confirms (Q-ORC4) | https://www.faegredrinker.com/zh/insights/publications/2026/10/new-fcc-rule-gives-callers-more-control-over-tcpa-opt-outs-if-they-act · https://natlawreview.com/article/fcc-adopts-overhaul-tcpa-consent-revocation-rules-revoke-all-narrowed-exclusive-opt · https://www.manatt.com/insights/newsletters/client-alert/fcc-replaces-revoke-all-rule-and-permits-callers-to-designate-an-exclusive-revocation-method |
| *2026-12-03:* Texting and driving (CMV) | 49 CFR 392.80: no texting while driving, and a carrier may not allow or require it. "Driving" includes the engine running while stopped in traffic. It excludes a truck moved off the road and halted where it can safely stay | https://www.law.cornell.edu/cfr/text/49/392.80 · https://www.govinfo.gov/link/fr/76/10773 |
| *2026-12-03:* Pilot design | A matched-pair design that pairs on the baseline outcome is the most precise for the average effect. Small pilots give unreliable variance estimates. Difference-in-differences power must account for serial correlation in panel data | https://arxiv.org/abs/2206.07845 · https://arxiv.org/html/2510.20191v2 |
| Parallel AI builds | Contract-first merge, then 2–4 parallel agents in own worktrees with exclusive directories; shared registries collide → additive one-line edits; review is the bottleneck | https://developer.upsun.com/posts/ai/git-worktrees-for-parallel-ai-coding-agents |

## 4. Decisions

### The shape (D-ORC1–D-ORC6)

- **D-ORC1. The orchestrator is a fourth layer above the harness, inside the modular monolith.**
  ```
  COLLECTORS     Samsara · McLeod (+API Kit) · FleetPal · EFS · Pilot · Outlook · DAT/Truckstop (later)
      │          own credentials, rate limits, vendor quirks; also own their WRITE capabilities (D-ORC13)
      ▼
  CORE STORE     one owner per table; signals live here
      ▼
  HARNESS        features and pages people use; the Follow-ups desk is the case desk
      ▼
  ORCHESTRATOR   playbooks: detect → verify → act → wait → recheck → resolve | escalate;
                 calls capabilities, writes cases, communications, steps; never a vendor API directly
  ```
  Dependency direction stays downward. A playbook reads core through module interfaces and acts only through
  capabilities; it never imports a collector's internals or calls a vendor SDK (OWASP LLM06: authorisation
  enforced in code, below the decision). *Why:* D-ARC1 already forbids sideways coupling; the orchestrator is
  the one place cross-module chains are allowed (`orchestration/` header, SEPARATION P1.8).
- **D-ORC2. TypeScript, same repo, same contracts (D-ARC2).** Rust, Go or a separate service was considered
  and rejected: the work waits on I/O (~250 trucks × 1 position / 5 s ≈ 50 events/s), and a second language
  would restate every Zod contract in `packages/shared` by hand.
- **D-ORC3. Where code lives.** Engine (runner, settings, promotion, kill switch) = new module
  `apps/api/src/modules/ops/` owning the `ops_*` tables (Q-ORC1). Playbooks compose several modules, so they
  live in `apps/api/src/orchestration/playbooks/<key>/` (effects) with their pure gate and state logic in
  `packages/shared/src/ops/playbooks/<key>.ts` (testable without a database, like `idleTextDecision`).
  The ads module's own orchestrator (`modules/ads/orchestrator/`, D-AD16) is unrelated and unchanged.
- **D-ORC4. No workflow engine; a runner tick over a run table (D-AIN9 confirmed with 2026 research).**
  - `ops_playbook_runs` holds each run's `state`, `due_at`, `version`; a scheduler in lane `general` ticks
    every 30 s and claims due runs with an RPC using `FOR UPDATE SKIP LOCKED` and a lease, so a second
    process can never run the same run.
  - Timers are rows (`due_at`), so a restart or deploy loses nothing; it does not depend on the job queue's
    in-process mode.
  - Each step is written to `ops_playbook_steps` with unique `(run_id, step_key, attempt)` **before** its
    effect; a replay finds the row and does not repeat the effect.
  - **Trigger to revisit (written down so nobody re-argues it):** a playbook that needs fan-out to more than
    one parallel branch, runs longer than 14 days, or >10,000 runs/day fleet-wide → evaluate DBOS Transact
    (budget its Conductor, since we run more than one process).
- **D-ORC5. Detection is a tick over core tables first; events come later.** O1–O3 playbooks detect by
  reading what collectors already write (idle texts already does this every minute from `vehicle_positions`).
  The event catalogue (D-API8, API-6) is the later upgrade that replaces polling where it pays; it is not on
  the critical path (Q-ORC2).
- **D-ORC6. Stale data never acts.** Every gate's first check is freshness of each fact it reads, with a
  per-fact maximum age declared in the playbook (idle texts: position ≤ 2 min, HOS ≤ 10 min). A stale fact
  is a `hold` with reason, never a guess. A collector whose feed is stale (feed-pulse) pauses every playbook
  that reads it and opens one `connector_stale` case for the office, not one per truck.

### Cases and colours (D-ORC7–D-ORC10)

- **D-ORC7. `follow_ups` is the one case table; signals stay in their source tables.** Same split as
  PagerDuty/incident.io alerts vs incidents. `follow_ups` already has assignee, due, snooze, outcome codes, an
  append-only action log and one bulk door (`act_on_follow_ups`). A new case table would be a second source
  of truth (CLAUDE.md "No workarounds"). Additions (ORC-C1, one migration):
  - `source_kind` + `source_id` (the signal row: `samsara_warning · idle_episode · card_fraud_incident ·
    fuel_exception · tpms_episode · connector`), `run_id` (the playbook run), `escalation_level` smallint,
    `escalated_at`. **No new severity column** (amended 2026-12-02): `follow_ups.severity` already exists
    (0653, CHECK `urgent · high · normal`); D-ORC12's "critical" IS `urgent` — one word, the existing one.
  - `subject_kind` gains `card` and `connector`; Samsara-id subjects stay as they are (D-WD4/D-WD15). The
    existing `subject_samsara_id` text column carries the subject key for the new kinds (card = the canonical
    card id, connector = the source key, e.g. `samsara`); renaming it is a four-step dance and not part of
    this plan. Its comment says so in C1's migration.
  - `card_fraud_incidents`, `fuel_exceptions`, `idle_episodes` keep their own lifecycle as SIGNAL detail;
    the case is the thing people work. A signal table never grows assignee/snooze columns again.
- **D-ORC8. Dedup and grouping.** One open case per `(org, rule_key, subject_kind, subject id)` — the
  existing unique index. A new signal for an open case attaches to it (count + `warned again`), never a new
  case. A signal for a case that was closed **by a person** opens a new case; a case nobody touched may be
  re-opened by its playbook within the rule's window. *Why:* incident.io's "auto-close only untouched" rule —
  a resolved alert must not silently undo a human's decision.
- **D-ORC9. Colours are derived, in one shared function, never stored.**
  `caseColour(case, run)` in `packages/shared/src/followUpCaseColour.ts`:
  - **GREEN** — closed with outcome `fixed` (or the playbook's recheck proved it fixed).
  - **YELLOW** — open, waiting: message sent and recheck pending, called, sent to shop, snoozed.
  - **RED** — open and confirmed, and either past its `due_at`, past its playbook's recheck with the problem
    still present, or `escalation_level > 0`.
  - **GRAY** — closed `not_a_problem`, or the run ended `held` on missing/stale data.
  The web, briefings and Ask 360 all call the same function (D-AIN4: an AI figure is a page figure).
- **D-ORC10. Maintenance windows.** A truck snoozed `unit_in_shop` (0665) suppresses every playbook's
  driver contact for that truck until the snooze ends; critical safety cases still open (D-ORC12).

### Autonomy and control (D-ORC11–D-ORC12)

- **D-ORC11. Modes, per org × playbook × action: `off · watch · confirm · act`** in `ops_playbook_settings`.
  They map onto the AI-native ladder (D-AIN7), which stays the canon:
  | Mode | D-AIN7 | What happens |
  |---|---|---|
  | `off` | L0 | Nothing runs |
  | `watch` | (pre-L4 shadow) | Runs detect and verify, records what it WOULD do, sends nothing. Default for every new playbook |
  | `confirm` | L3 | Prepares the action; a person with the right section confirms it on the desk; then it runs |
  | `act` | L4 | Acts within owner-set limits as `policy:<key>`, through the capability ledger, with kill switch |
  | (later) | L5 | `act` with exception-only review — not in this plan |
  - **Pilot + holdout:** `confirm`/`act` apply only to the pilot vehicle list; the holdout list is forced to
    `watch`; everything else follows the org default.
    - *Amended 2026-12-03 (D-ORC34):* an empty pilot list is nobody, not everybody.
    - Going fleet-wide is an explicit owner act, `pilot: all`. Pilot and holdout are chosen by the owner (Q-ORC5).
  - **Promotion is an owner act, recorded as a row**, and requires measured evidence shown on the screen:
    `watch → confirm` needs ≥ 100 decisions reviewed with ≥ 95% "the problem was real"; `confirm → act` needs
    ≥ 100 confirmed actions with ≥ 98% approved unchanged and **zero harmful sends**. Thresholds are ours —
    no authoritative industry number exists (research §3) — and are a question (Q-ORC6).
  - **Kill switches are read before every action, not at run start:** per playbook × org (mode `off`), a
    global `ops.disabled` setting, and the existing AI kill switches (D-AIN11). Each is tested.
  - **Rate and budget limits per playbook:** max actions per driver per period, per org per day; a breach
    holds and opens one case (OWASP ASI08 cascading failure).
  - **Policy principal:** an `act` writes audit rows naming `policy:<key>`, playbook version, and the hash of
    the facts it decided on (AI-NATIVE §10). No playbook acts with a user's rights.
- **D-ORC12. Critical safety skips the wait, never the person.** A playbook's gate may classify a signal
  `critical` — stored as the existing severity `urgent` (D-ORC7) — (e.g. crash, tire pressure below the critical floor confirmed by two readings, fuel theft
  confirmed by GPS + fill mismatch). Critical skips grouping windows and quiet hours for the **office**
  (urgent bell + SMS to the on-call list), opens RED immediately, and still never auto-acts on the driver or
  a card beyond what the mode allows. *Why:* the boss's §2 "critical alerts without verification delays" —
  the delay removed is ours, the human check is kept.

### Capabilities and actions (D-ORC13–D-ORC16)

- **D-ORC13. One capability registry for reads and writes (D-AIN3), extended with write fields.**
  `packages/shared/src/capabilities/` gains `defineAction({ key, target, intent, input: Zod, risk:
  'read'|'reversible'|'irreversible'|'money', approval: 'none'|'user_confirm'|'second_approver',
  idempotency: 'required', timeoutMs, auditAction, sectionRequired })`. Each collector module that owns the
  vendor credential owns its actions (`modules/samsara/actions/messageDriver.ts`, `modules/fleetpal/actions/
  openWorkOrder.ts`). EFS's `CapabilityContract` is mapped into the same registry, not rewritten. Risk class
  decides the ceiling: `money` and `irreversible` can never be `act` in this plan (card holds stay `confirm`
  with second approver, AIN-7/CCF6).
- **D-ORC14. One ledger interface, storage per target where a plan already ruled it.** The runner talks to
  every action through EFS's `LedgerAdapter` shape (`assertNoneInFlight → insertPending → markSent →
  settle`). Storage:
  - EFS keeps `efs_card_mutations`; McLeod keeps `mcleod_write_requests/_events` (D-MK6 — the register
    outranks this plan on McLeod).
  - Everything else (driver app messages, FleetPal work orders, Outlook drafts, SMS, e-mail) uses one generic
    outbox `ops_actions` + `ops_action_events` — this IS PH-62's outbox, built here (Q-ORC9).
  - The idempotency key is deterministic: `run:<run_id>:<step_key>:<attempt>`, written before the call.
- **D-ORC15. Delivery and read state come from our own channels, not a vendor poll** (amended 2026-12-02;
  the first version reconciled Samsara's `POST /v1/fleet/messages`, which returns no id — dropped with the
  channel, see D-ORC18).
  - **App:** the message is a row in the driver's thread (`messages`), so it has our own id at once;
    `read` is the participant's `read_seq` passing that message's `seq`; a reply is the next driver row.
    Push delivery outcome comes from the push send.
  - **SMS:** Telnyx's message id is stored on the action row before the call returns, and its delivery
    webhook (read with `GET /v2/messages/{id}`, not `detail_records`) settles `delivered`/`failed`.
    SMS has no `read`; a reply arrives on the driver line's inbound webhook.
  - A send whose outcome is unknown after 10 min is marked `unverified` (EFS's "Unverified" outcome) and is
    never re-sent automatically.
- **D-ORC16. A Samsara rate governor in the collector.** One per-org token bucket per endpoint tier in front
  of every Samsara call, honouring 429 Retry-After. Since the 2026-12-02 channel ruling Samsara is read-only
  for the orchestrator, so the governor protects the READS playbooks add (positions, readings, faults); it is
  no longer on the messaging path. The account's budget is shared with
  every other integration (FleetPal reads Samsara too), so we stay under half of each tier by default.

### Communication (D-ORC17–D-ORC19)

- **D-ORC17. One communication ledger, all channels.** `communications` (one row per message: org, channel,
  direction, counterpart kind/id, driver id, vehicle id, case id, run id, action id, template key + version,
  rendered text, provider + provider id or our key) and `communication_events` (append-only: queued · sent ·
  delivered · read · failed · replied · opted_out, with time and raw status). Both append-only, in
  `RETENTION_FORBIDDEN` (they are evidence). Owned by the existing `messaging` module.
  - Existing senders (`idle_texts`, `sms_outbox`, `notification_deliveries`) keep their transport role; each
    send ALSO writes its `communications` row through one function `recordCommunication()`, so history is
    one query. `idle_texts` is frozen (no new writes) once the idling playbook runs (ORC-P1); it is never
    dropped (evidence).
  - The boss's §7 list (truck, driver, phone, issue, time, message, delivery/read, follow-up, resolution) is
    a join of `communications` × `follow_ups` × run steps — a view, not copied columns.
- **D-ORC18. Drivers are messaged through Silvicom 360's own channels only: our driver app, then SMS, then a
  call by a person** (owner ruling 2026-12-02, replacing "Samsara driver app first"). Samsara stays a data
  source; the orchestrator never sends through Samsara.
  - **Driver app:** a message in the driver's own thread plus a push. Ours end to end: our id, our read
    marker, our audit, no vendor scope or vendor rate limit, the same thread the office already uses. The
    driver app's motion lock (enterprise plan S6, above 5 mph) holds composing while moving, which is right
    for a parked-truck playbook. Used when the driver has a live device in the app.
  - **SMS** (Telnyx driver line, `messaging/driverLine.ts`, D-TR19) only to drivers whose number is `agreed`,
    quiet hours (9 am–8 pm local), STOP family honoured. Sent when the driver has no live app device, or the
    app message is unread after the playbook's wait and the playbook allows the fallback.
  - **Call:** a desk line with the phone and script (D-WD16/D-WD28), never automated.
  - *Why our own channels:* every message, read and reply is already in our tables, so D-ORC17's ledger needs
    no reconciliation; and one channel set serves every playbook and the office's own messages.
  - The order app → SMS is the ruled order of Q-ORC4 carried over to our own app. Counsel confirms in-app
    messages are outside TCPA before `act` (Q-ORC4); SMS already runs on recorded consent.
- **D-ORC19. Driver text is data, never instructions.** Replies are stored and shown; a reply never chooses
  a step, a tool or an action. A playbook may classify a reply with a fixed label set (`ok · will_fix ·
  disputes · other`) through a schema-validated model call, and a label only moves the case to a person.
  *Why:* OWASP ASI01 goal hijack; D-AIN8.

### Playbooks (D-ORC20–D-ORC22)

- **D-ORC20. Every playbook declares the same contract** (`packages/shared/src/ops/playbookContract.ts`):
  `key`, `version`, `signals` it reads, `facts` with max ages (D-ORC6), `gate(facts) → act | hold(reason)`,
  `actions` (capability keys), `recheckAfterMin`, `maxAttempts`, `escalation` ladder, `caseCategory`,
  `severityOf(signal)`, `weeklyReport` spec, and its `limits`. A playbook PR without a gate test per hold
  reason and a recorded replay of real signals is not done.
- **D-ORC21. The first five playbooks, in order:**
  1. **`idling`** — port of IDLE-TEXTS (D-IT1–12), channel switched to our driver app first, SMS second (D-ORC18), recheck
     at 15 min, call line at 30 min (D-IT12), weekly repeat-idler report by truck and driver, $ from the idle
     engine's burn rates (`idleBurnRates.ts`, `idleCostBasis.ts`).
  2. **`tires`** — trucks: TPMS on the 61 equipped trucks; ignore 0/near-0 (dropout), require ≥ 2 low
     readings ≥ 10 min apart, severity bands from the cold-pressure baseline per position; trailers: ATIS lamp
     episodes ≥ 10 min (store episodes, not raw rows). Recommends a corrective action from a fixed table by
     severity (check and inflate at next stop / stop at nearest safe place / do not move — call), never a
     roadside call by itself.
  3. **`low_fuel`** — fuel level below the configured floor on a trusted tank sensor (`tank_sensor_reliable`),
     with GPS + recent fills cross-checked; message names the nearest in-network stop on route.
  4. **`fuel_exception`** — card fraud incidents (CARD-FRAUD-ALERTS D-CF1) and out-of-network fills become
     cases; the card hold stays `confirm` + second approver.
  5. **`fault_codes`** — active and recurring codes (Samsara, whole codes kept since #2712) by severity →
     maintenance case → FleetPal work order in `confirm` → downtime clock from case open to unit back in
     service.
  Later, each its own plan section: compliance expirations (DQ, annual inspection), dispatch (late stops,
  broker updates via BROKER-MAIL), finance exceptions (McLeod tie-outs).
- **D-ORC22. Escalation is a playbook step, recipients are derived.** A ladder of `{ afterMin, toRole }`
  per playbook; recipients come from the section × role matrix (`SECTION_ACCESS`) and the existing
  notification routes (0598), never a hand-written list (CLAUDE.md "Deriving beats restating"). Each rung
  writes `escalation_level` and a `follow_up_actions` row, and rings `notify()` with category
  `follow_up_urgent` for RED.

### AI, reporting, observability (D-ORC23–D-ORC27)

- **D-ORC23. AI is used at named steps only, each one bounded.** Allowed: draft a message from a template's
  slots (the template is approved; the model fills tone only), classify a reply (D-ORC19), summarise a case
  history, write a briefing's prose around computed figures, explain a hold. Each call: schema-validated
  output, a prompt version, the model from `AI_MODEL_PROFILES`, recorded on the step row (model, prompt
  version, input hash, tokens, cost, request id) — no separate `ai_runs` table (D-AIN10). A failed or
  refused model call falls back to the plain template; it never blocks a critical step.
- **D-ORC24. Evals before promotion.** Each AI step has a regression set of 20–50 real cases in
  `packages/shared/src/ops/evals/<step>.json`; `pnpm ops:eval` runs them on demand and before a mode
  promotion; graded by outcome with binary criteria. Not in CI (it costs money and calls the network).
- **D-ORC25. Briefings: computed, then written.** Daily (07:00 CT) and weekly (Monday 07:00) per org:
  figures from shared functions the pages use (cases by colour, idle hours and $, tire, fuel exceptions,
  faults and downtime, repeat non-compliance, communications sent/read, connector health), then a model
  writes three short paragraphs around them. Sent through Brevo (`lib/mailer.ts`), so it lands in Outlook;
  readable on a Briefings page. A briefing whose figures fail to compute is not sent; the office gets the
  failure.
- **D-ORC26. Playbook health is measured, not claimed.** Per playbook per week: runs, held by reason, acted,
  GREEN/RED/GRAY rates, driver compliance after message, time to resolve, unverified sends, cost of AI calls,
  holdout vs pilot difference in the target metric (idle hours/truck/day). Shown on the Operations page and
  in the weekly briefing. This is the evidence promotion uses (D-ORC11).
- **D-ORC27. Connector health is one list.** Per source (Samsara, McLeod, FleetPal, EFS, Pilot, Outlook,
  Telnyx, Brevo): last success, freshness vs expected, last error class, rate-limit headroom. Built from the
  existing freshness readers (`samsaraFeedHealth`, job ledger), never a second heartbeat.

### Pages, permissions, process (D-ORC28–D-ORC30)

- **D-ORC28. One Operations page, one desk.** `/operations` (surface `ops.overview`, Q-ORC7): totals
  (trucks/trailers active, assigned/unassigned), cases by colour and category, playbook health, losses and
  verified savings, connector health. Every tile links to the Follow-ups desk filtered — the desk stays the
  only place work is done. Playbook settings (mode, pilot, holdout, limits, promotion) at
  `/settings/operations`, admin-only, every change audited.
  - *Amended 2026-12-03:* the gate is the named admin-only grant `ops.playbooks` (`requireAdminOnly`, ORC-K4b),
    not `manage("settings")`, because fleet managers hold `settings: manage` by default.
  - A promotion also needs a fresh sign-in (D-ORC34).
- **D-ORC29. The boss's phases map onto this plan, not the other way round.**
  | Boss phase | This plan |
  |---|---|
  | 1 API integration, verification, sync | ORC-K (engine), ORC-M2 (driver app + SMS actions), D-ORC6/27 (freshness), McLeod API Kit (its own plan) |
  | 2 Idling + tires, messaging, follow-up | ORC-P1, ORC-P3, ORC-M |
  | 3 Fuel, maintenance, escalation | ORC-P4, ORC-P5, ORC-P6, ORC-C3 |
  | 4 AI dispatch, load optimisation | LOAD-SOURCES (LS0–LS5) + BROKER-MAIL; playbooks added on this engine afterwards |
  | 5 Full orchestration, financial, executive | ORC-R (briefings, Operations page, Ask 360 datasets) + later playbooks |
- **D-ORC30. Samsara Agent Studio is used for what lives only in Samsara; Silvicom 360 owns decisions.**
  Cross-source verification (McLeod stops, EFS fills, FleetPal history, our yard list, HOS) only exists in
  360, so gates, cases, escalation and reports are ours. Agent Studio is a candidate for driver-facing
  chat/voice answers about company policy, if the 2026-12-08 training confirms it can call our API (Q-ORC10).

## 4b. Enterprise-grade amendment — 2026-12-03 (D-ORC31–D-ORC45)

**Why this section exists.** The coordinator's audit on 2026-12-03 ran after K0–K4b, M1–M3, C1–C3 and P1 had
merged and P2 was held (log `orchestrator-log/2026-12-03-plan-amendment.md`). It found:

- five blockers:
  - promotion evidence has no record behind it;
  - the engine cannot open a case;
  - `idling` is a category with no owner;
  - the pilot list needs production data;
  - P1 is not released.
- six promised pieces that no step builds: D-ORC6's feed pause, D-ORC10, D-ORC16, escalation reachability,
  D-ORC19/23/24, and the unread → SMS read;
- three engine defects: confirmed actions are invisible to limits, quiet hours spend an attempt, and the author
  has no name;
- five assumptions that needed a ruling.

Owner, 2026-12-03: *"analyze, research and then update plan with best possible solution and decision, goal is to
have enterprise grade orchestrator and app."* Each decision below is taken under that delegation. What stays
the owner's own act:
- confirming the pilot list;
- approving releases;
- each promotion;
- the counsel review;
- the SMS carrier registration status (IT6);
- the minutes per rung.

Research behind these decisions: §3's rows dated 2026-12-03.

### Evidence and promotion (D-ORC31–D-ORC34)

- **D-ORC31. A review ledger: what Q-ORC6 counts.**
  - **The table.** New append-only `ops_reviews` (lane K, ORC-K5). Columns: org, run id + run created_at, step
    key, attempt, playbook key + version, reviewer, verdict `real · not_real · cannot_tell`, `harmful` + `harm_kind`
    (D-ORC33), a short note, and created_at.
    - A correction is a new row; the newest row per (step, reviewer) counts.
    - The table is in `RETENTION_FORBIDDEN`: it is the evidence a promotion rests on.
  - **The facts are stored.** Each `act` and changed `verify` step stores its gate's inputs (≤ 4 KB, the facts
    the hash already covers) in `detail.facts`. A decision nobody can re-read cannot be reviewed or replayed.
  - **The queue is a bounded random sample, not "review everything".** Per org × playbook × version, per day:
    - up to 20 `would_act` / `acted` decisions and 10 holds, drawn by a seeded pure function in shared, so nobody
      chooses which decisions get graded;
    - plus every decision a driver disputed (D-ORC19) and every send the harm checker flagged (D-ORC33).
    - *Why:* review fatigue is the known failure of human-in-the-loop systems (research §3), so the daily load is
      capped.
  - **Reviewers are derived, never listed.** They are the roles that `manage` the section owning the playbook's
    case category (D-ORC41); for idling that is maintenance. Nobody grades a confirm action they approved
    themselves.
  - **Screen.** `/operations/review`, surface `ops.review` (lane R, ORC-R2b).
- **D-ORC32. Evidence is per playbook version and shows its uncertainty.**
  - **Only the current version counts.** A gate or facts change bumps `version` (D-ORC20), and a promotion counts
    only that version's decisions.
    - A version that changes neither may declare `evidenceCarriesFrom: <n>`.
    - It needs a replay test proving identical decisions on the recorded facts.
  - **Thresholds.** Q-ORC6's numbers stand: ≥ 100 decisions, ≥ 95% "real" (≥ 98% approved unchanged for
    confirm → act), and zero harmful sends.
    - The screen shows the Wilson 95% lower bound beside each rate; 95 of 100 reads as "at least ~89%".
    - The sample must span ≥ 7 calendar days, so one unusual day cannot carry a promotion.
  - **What "approved unchanged" means.** Confirmed with no edit. A rejected or edited confirmation counts
    against. An expired one (nobody acted in its window) is reported, not counted.
- **D-ORC33. Harm is defined, checked by machine, and trips a breaker.**
  - **The harm kinds** (`harm_kind`):
    - `after_opt_out`: sent after the driver opted out of that category (D-ORC37);
    - `quiet_hours`;
    - `driving`: the driver's ELD status was `driving`, or the newest fresh position shows the truck moving
      (D-ORC35);
    - `wrong_driver`: not the driver HOS puts on the truck;
    - `in_shop`;
    - `duplicate`: two sends for one run step;
    - `limit_exceeded`;
    - `wrong_content` and `dispute_upheld`, both flagged by a reviewer.
  - **The checker.** A pure invariant checker in shared runs over every `acted` step's action and its facts at
    send time; reviewers flag the human kinds.
  - **The breaker.** Any harmful send lowers that playbook for that org to `watch` at once and opens one urgent
    engine case (D-ORC40) for the admins.
    - The demotion is an `ops_promotions` row written as `policy:ops-breaker`.
    - Re-promotion is an owner act with fresh evidence.
    - *Why:* guarded rollouts roll back automatically on a guardrail breach (research §3); Q-ORC6's "zero harmful"
      is counted from these rows.
- **D-ORC34. Promotion preconditions, enforced in the database function as well as the route.**
  - **An empty pilot list means nobody** (audit A1; today it means the whole fleet).
    - For a vehicle subject, `effectiveMode` gives `confirm` / `act` only to a vehicle on the pilot list.
    - Going fleet-wide is a separate owner act, `pilot: all`, taken after the pilot week proves the effect.
  - **Pilot and holdout lists.** A vehicle-subject playbook cannot leave `watch` unless:
    - both lists are non-empty;
    - they don't overlap;
    - every vehicle on them is active and the org's own (0701 already checks ownership).
  - **Promotion to `act`** of a driver-facing capability needs an attestation on the promotion row: the counsel
    review's reference and date (Q-ORC4). The function refuses without it.
  - **Fresh sign-in.** Any promotion needs the admin to have signed in within the last 10 minutes (the JWT's `amr`
    timestamp). Otherwise the API answers "sign in again"; raising a privilege takes a fresh sign-in.
  - **Demotion** is always allowed: by settings managers, by the breaker, and by the kill switches.

### Safety rails (D-ORC35–D-ORC37)

- **D-ORC35. One engine-level suppression, read before every driver-facing action.**
  - `subjectSuppression(orgId, vehicleId, driverId, now)` returns a hold for any of these:
    - `in_shop`: an open follow-up snoozed `unit_in_shop`, read through lane C's exported `vehicleInShop`
      (D-ORC10);
    - `inactive`: the truck is inactive or winding down;
    - `driving`: the driver's newest ELD duty status is `driving`.
  - Suppression is recorded as a held step (re-checked every 15 minutes), never dropped silently.
  - Urgent office cases still open (D-ORC10).
  - *Why `driving`:* 49 CFR 392.80 forbids a carrier to allow or require texting while driving. FMCSA's definition
    of driving covers a truck with its engine running while stopped in traffic. It excludes a truck moved off the
    road and halted where it can safely stay (research §3).
    - The ELD status is the closest fact we have to that line.
    - Speed alone is not: a 20-minute traffic jam looks like idling.
- **D-ORC36. A circuit breaker per org × data source.**
  - **Sources.** Every fact declares its `source` (`samsara_positions`, `samsara_hos`, `mcleod`, `fleetpal`, …).
  - **Open and close.** The engine derives one breaker per org × source from the freshness readers that already
    exist (feed-pulse, D-ORC27).
    - It opens when the source's newest data is older than its limit on 2 ticks in a row.
    - It closes on the first fresh read.
  - **While open:**
    - every run reading that source holds `connector_stale` without gathering;
    - the engine opens ONE `connector` case for that org and source, which closes itself when the breaker closes
      if nobody has touched it (D-ORC8).
  - The breaker wraps the whole path (gather and act). A kill switch that stops the action but leaves the logic
    running is worse than none (research §3).
- **D-ORC37. Driver opt-outs are per message category, across every channel.**
  - **Scope.** A STOP on an idle reminder ends idle reminders on SMS AND in the app. Safety and dispatch messages
    are other categories and continue.
  - **Records.** SMS consent stays where it is (`driver_text_numbers`, the STOP family). The category opt-out is
    our own append-only row (`driver_message_optouts`: driver, category, channel `all`, source, time; lane M,
    ORC-M4), honoured by the app channel too.
  - *Why:* the FCC order in force since 2026-11-25 lets an opt-out from informational messages be limited to the
    category that prompted it (research §3). An app reminder after a driver said STOP reads as pressure, whatever
    the law. Counsel's review (Q-ORC4) now covers this order.
  - **Quiet hours** (9 am–8 pm local) apply to both channels for idling. A sleeping driver is resting under HOS
    whatever the channel. This answers P2's Q1 and Q2.

### Engine correctness (D-ORC38–D-ORC40)

- **D-ORC38. A deferred action is not a failure.**
  - **The new outcome.** `OpsExecution` gains `deferred { until, reason }` for quiet hours, a 429 Retry-After, the
    app's motion lock, and suppression.
    - The action stays `pending` with `not_before`.
    - The run waits.
    - No attempt is spent.
  - **Before it runs.** The gate is re-run on fresh facts (D-IT5's live re-check). If it now holds, the action is
    `cancelled` and nothing is sent.
  - **Expiry.** An action deferred past its playbook's `maxDeferMin` ends `expired`. For idling: until the next
    window opens, and only while the stop is still open.
  - *Why:* a durable retry keeps its due time in the row; a worker never sleeps on it (research §3).
- **D-ORC39. A confirmed action is an act, and every act names who.**
  - `resumeAction` writes the `acted` step with `detail.approvedBy`. `recentActs` counts acted steps AND approved
    actions still pending, so `confirm` can never exceed a limit (audit E1).
  - The runner passes the principal to every executor: `policy:<key>@<version>`, plus `approvedBy` in confirm.
    The communication row and the audit row name the playbook (audit E3).
- **D-ORC40. Cases open through a capability, under the mode.**
  - **The capability.** `followups.open_case` is a capability (D-ORC13) owned by lane C in
    `modules/followups/actions/openCase.ts`.
    - Risk `reversible`, approval `none`.
    - It wraps `openOrAttachCase()` with the run's idempotency key.
    - A playbook never calls `openOrAttachCase` directly; P2's rejected shortcut stays rejected.
  - **Playbook cases follow the mode:**
    - `watch` records `would_act`, so the desk shows only real work;
    - `confirm` and `act` open the case.
    - The case IS the human checkpoint, so opening it needs no second confirmation.
  - **Engine cases** (`limit_breach`, `connector_stale`, `harmful_send`, `breaker_tripped`) open in every mode but
    `off`, because they report on the engine itself. There is one per org × playbook × kind, deduped (D-ORC8).
    This is what D-ORC11's "a breach holds and opens one case" and D-ORC6's stale-feed case needed.

### Cases, people and operating the engine (D-ORC41–D-ORC45)

- **D-ORC41. Every case category has an owning section; each section gets a desk; every escalation must be able to
  reach someone.**
  - **The map.** `FOLLOW_UP_CATEGORY_SECTION` in shared:
    | Category | Section |
    |---|---|
    | maintenance | maintenance |
    | idling | maintenance |
    | safety | safety |
    | compliance | safety |
    | route | dispatch |
  - **One desk per section.** Each section with a category gets the one desk component at its own surface,
    filtered to its categories:
    - `maintenance.follow-ups` (exists);
    - `dispatch.route-follow-ups` (exists);
    - `safety.follow-ups` (new).
  - Urgent cases of every category also show to Q-ORC12's on-call roles. That fixes C3's finding that the safety
    managers on call could never open the case.
  - **`idling` joins `FOLLOW_UP_CATEGORIES`.** 0684's CHECK is on production. The Idling tab becomes ONE tab: the
    category's cases on top and, beneath them, the stops being watched (signals, read-only). That is 0684's own
    intent ("beside the stops").
  - **Reachability test.** CI fails when a playbook's escalation rung names a role that cannot view its category's
    section, or when an on-call role cannot see the urgent cases. Recipients stay derived (D-ORC22).
- **D-ORC42. The runner is observable, with SLOs and alarms.**
  - **Per tick, to CloudWatch** (metric filters on structured logs): tick duration, runs claimed, due-run lag (now
    minus the oldest `due_at`), leases expired, executor errors per capability, deferred actions, and open
    breakers.
  - **Internal SLOs:**
    - due-run lag p95 under 90 s;
    - no run stuck in `running` past its lease;
    - executor success ≥ 99%, deferrals excluded.
  - **Alarms** go to the platform on-call through the existing alert path:
    - due-run lag over 5 minutes;
    - no tick for 3 minutes (dead-man);
    - a breaker open over 30 minutes;
    - any `harmful_send`.
  - `/operations` shows the same figures (D-ORC26/27); there is no second heartbeat.
- **D-ORC43. Step volume and retention.**
  - **Volume.** A `verify` step is written when the hold reason or the facts hash changes, and otherwise at most
    once every 15 minutes, not on every re-check.
    - Idling at today's ~299 stops a day: ≤ 3,000 steps a day, an estimate.
    - K3b's every-minute arithmetic gave 6,000–18,000.
    - `budget_rows_per_day` follows the measured figure after the parity week.
  - **Retention.** Runs and steps stay online 13 months, then leave by DETACH after their S3 export (D-PH8).
    - `ops_actions`, `ops_action_events`, `ops_reviews` and `ops_promotions` are evidence and are pinned in
      `RETENTION_FORBIDDEN` (added where missing).
    - `communications` and `communication_events` are already pinned.
- **D-ORC44. The effect is measured: matched pairs, difference-in-differences, and the minimum detectable effect
  first.**
  - **Pairing.** Pilot and holdout trucks are paired on the BASELINE outcome (28-day idle hours a day) within model
    year and lane. A matched-pair design that pairs on the baseline outcome is the most precise for the average
    effect (research §3). P2's `selectPilot` already does this.
  - **Before the pilot starts.** The minimum detectable effect comes from the pre-period's truck-day variance, with
    errors clustered by truck (serial correlation). If 4 weeks cannot detect a 20% reduction, the pilot runs
    longer. It never grows wider before the effect is measured.
  - **Reporting.** The weekly briefing (R4) reports the difference-in-differences estimate with its 95% interval.
- **D-ORC45. The handover from IDLE-TEXTS is one-way, and the playbook owns its signal.**
  - **One-way.** Once idling reaches `confirm` in an org, IDLE-TEXTS' send path is frozen there for good; it
    records `handed_to_playbook`. A demotion, the breaker or a kill switch never hands sending back.
    - A kill switch that silences one sender and wakes another is a partial kill switch (research §3).
    - This answers P2's Q3.
  - **The signal.** The idle-episode detector (`stepEpisodes`) moves into its own tier, owned by lane P. It runs
    while either IDLE-TEXTS or the playbook is not `off`, so the playbook stops depending on IDLE-TEXTS' switch
    (audit A2).
  - **Retirement.** IDLE-TEXTS' send code is deleted, and its tables kept as evidence, after idling has run `act`
    fleet-wide for a month.

## 5. What this plan changes in other plans (and what it does not)

| Plan | This plan takes | Stays there, unchanged |
|---|---|---|
| `docs/ARCHITECTURE.md` | Adds layer 4 to §1 and the `ops` module row to §4 (ORC-K0, after Q-ORC1) | Everything else |
| `AI-NATIVE-PLATFORM-PLAN.md` | Builds the WRITE half of D-AIN3; first L4 policies are playbooks under D-AIN7 | Ask 360, query_data, read registry, generative UI, Q-AI6 (assistant writes stay blocked) |
| `PLATFORM-HARDENING-PROGRAM-PLAN.md` | PH-62's outbox = `ops_actions` (D-ORC14) | Phases 0–5; Q-PH8 applies unless Q-ORC1 rules otherwise; new tables declare lifecycle from birth (PH-28) |
| `INTEGRATION-API-PLAN.md` | — (Q-ORC2 proposes one event catalogue for webhooks and playbooks) | API-1…API-6 as ruled |
| `IDLE-TEXTS-PLAN.md` | Its gate, tables and switch become the `idling` playbook (ORC-P1/P2); D-IT12 is built there | D-IT1–D-IT11 rulings; the Watch week (IT6) still happens first |
| `WARNING-DESK-V2-PLAN.md` | `follow_ups` becomes the case table (D-ORC7); escalation (P-WDA10, deferred there) is ORC-C3 | Desk UI, lanes A–D, rule catalogue |
| `CARD-FRAUD-ALERTS-PLAN.md` | Incidents open cases (ORC-P5) | Detection, recipients, delivery, card hold rules |
| `MCLEOD-API-KIT-PLAN-V2.md` + register | Its write ledger plugs into the runner through D-ORC14's interface | **Everything** — the register outranks this plan on McLeod |
| `BROKER-MAIL-*`, `LOAD-SOURCES-RESEARCH-2026-12-01.md` | Later playbooks on this engine | Their rulings (never auto-send broker mail; no DAT scraping) |
| `ADS-AGENT-PLAN.md` (D-AD16) | Nothing | Its own orchestrator |

## 6. Costs and limits (estimates, labelled as such)

- **Infrastructure:** $0 new — same EC2 hosts, same Postgres, same worker. Table growth: runs/steps ≈ 300–600
  rows/day at today's idle volume (~299 idle episodes ≥ 15 min/day), partitioned by month from birth.
- **AI:** briefings + message drafting + reply classification ≈ 50–150 model calls/day with Haiku-class
  models ≈ **$1–5/month**; a Sonnet-class weekly briefing adds cents. Measured on the step rows (D-ORC23).
- **Samsara:** API use is inside the existing licence; Agent Studio pricing unknown (Q-ORC10).
- **Driver messages:** our driver app is free; SMS is Telnyx per-message fees, only for drivers without a live app device or an unread app message.
- **Build time (estimate, 3 parallel chats):** engine + messaging + cases ≈ 2–3 weeks; idling live on the
  pilot ≈ week 3–4 (blocked on the Samsara scope); tires, fuel, faults ≈ weeks 4–7; briefings + Operations
  page ≈ weeks 5–7. Then each playbook spends ≥ 1 week in `watch` and ≥ 1 in `confirm` before `act`.
  - *Re-estimated 2026-12-03.* The Samsara scope no longer blocks anything (Q-ORC3 withdrawn). Engine, messaging
    and cases through K4b, M3 and C3 are merged.
  - The rails round (K5, K6, C4, M4, P2b, R2b) ≈ 1.5–2 weeks with three chats.
  - Idling `confirm` on the pilot ≈ 3 weeks from now, at the earliest. It also needs:
    - the P1 parity week in production;
    - 100 reviews spread over ≥ 7 days;
    - the IT6 SMS carrier registration.
  - `act` ≥ 2 weeks after that, and only after counsel's review.
- **Row volume (estimate, re-stated 2026-12-03):**
  - Runs: ~300–600 a day at today's idle volume.
  - Steps: ≤ 3,000 a day with change-only verify steps (D-ORC43).
  - Reviews: ≤ 30 a day per playbook (D-ORC31).
- **Hard limits no code removes:** no tire pressure on trailers or on trucks before MY2027; tank sensors not
  trusted on many trucks; APUs invisible to telematics; Samsara token write scopes are the owner's to grant;
  DAT terms forbid bots on its portal; drivers cannot read app messages while Driving.

## 7. Questions — all ruled 2026-12-02 ("as recommended")

Miki, 2026-12-02: *"update plans with recommended proposals"* — every question below takes its
recommendation. The question texts are kept as asked; the **Ruling** line under the table is the decision.

- **Q-ORC1 → (b).** `ops` is the one exception to Q-PH8. Its tables declare lifecycle and monthly partitions
  from birth (PH-28, D-PH8) so Phase 2 never migrates them. Recorded in
  `platform-hardening-log/2026-12-02-q-orc1-ops-module-exception.md`.
- **Q-ORC2 → (a).** One event catalogue (`events` module, table `domain_events`), webhooks and playbooks are
  two consumers; built in API-6's slot after platform Phase 2; playbooks poll until then (D-ORC5). Recorded in
  `INTEGRATION-API-PLAN.md` §8.
- **Q-ORC3 → withdrawn 2026-12-02.** Drivers are not messaged through Samsara (D-ORC18 amended), so the
  Samsara Read + Write Messages scope is not needed and blocks nothing. The production token stays read-only.
- **Q-ORC4 → (a), app = OUR driver app (amended 2026-12-02).** Our driver app → SMS (consented, quiet hours) →
  call by a person. Counsel confirms in-app messages are
  outside TCPA before `idling` reaches `act` — one review covering app and SMS together.
- **Q-ORC5 → 20 pilot + 20 matched holdout**, matched by model year and lane, including MY2027 trucks. Claude
  proposes the list from data in ORC-P1 (log entry); the owner confirms it before ORC-P2.
- **Q-ORC6 → as D-ORC11:** watch→confirm ≥ 100 reviewed at ≥ 95%; confirm→act ≥ 100 confirmed at ≥ 98%
  approved unchanged and zero harmful sends; every promotion is an owner act.
- **Q-ORC7 →** `/operations` viewed by admin, fleet_manager, safety_manager; `/settings/operations` admin only.
- **Q-ORC8 → derived** recipients (section × role + notification routes); the owner sets the minutes per rung
  on `/settings/operations`.
- **Q-ORC9 → (a).** `ops_actions` is PH-62's outbox; EFS and McLeod keep their ledgers behind one
  `LedgerAdapter`. Recorded in `platform-hardening-log/2026-12-02-q-orc1-ops-module-exception.md`.
- **Q-ORC10 →** decided after the 2026-12-08 training; candidate for driver policy Q&A only (D-ORC30).
- **Q-ORC11 →** daily 07:00 CT to admins + fleet managers; weekly Monday 07:00 CT to the owner and Miki.
- **Q-ORC12 → derived** from safety_manager + admin, phones from the roster.

**Questions raised 2026-12-03, by the audit and by P2. Ruled the same day under the owner's delegation (§4b):**

- **Q-ORC13. Who reviews a playbook's decisions?** → Derived: the roles that manage the section owning its case
  category (D-ORC31, D-ORC41). Nobody grades their own confirmation.
- **Q-ORC14. What is a "harmful send"?** → The nine kinds of D-ORC33. Machine-checked where possible, and any one
  of them demotes the playbook automatically.
- **Q-ORC15. Does an empty pilot list mean everybody?** → No: nobody (D-ORC34). Going fleet-wide is an explicit
  owner act.
- **Q-ORC16. Does a STOP on texts also silence the app?** → Yes, for that message category only (D-ORC37).
- **Q-ORC17. May app messages go out outside 9 am–8 pm?** → Not for idling (D-ORC37). A later playbook may declare
  its own window, for example the critical safety exception of D-ORC12.
- **Q-ORC18. Does a kill switch hand trucks back to IDLE-TEXTS?** → No. The handover is one-way (D-ORC45).
- **Q-ORC19. How do on-call safety managers see a case they cannot view today?** → A desk per section, derived from
  the category → section map, `safety.follow-ups` included. A CI test proves every rung and on-call role can reach
  its cases (D-ORC41).

**Raised 2026-12-03 by the messaging audit — RULED 2026-12-03 (Miki): (a), with the trigger below (orchestrator-log `2026-12-03-rulings-q16-q23.md`):**

- **Q-ORC20. Where does the Samsara read governor's bucket live, so "half of Samsara's limit" (D-ORC16) is
  fleet-wide?** Today it is an in-memory Map per process (`samsaraGovernor.ts`, ORC-M4). The worker's `general`
  lane runs every playbook read and every collector, so the playbooks share one bucket; but each api container
  keeps its own, a 429 closes only the bucket of the process that got it, and N processes may together ask for N
  halves of one tier. The code comment says so plainly; nothing routes around it.
  - **(a) A database bucket.** One row per (Samsara org, tier) and one atomic function that refills and takes a
    token (`now()`-based, so the database clock decides). It also records a 429's Retry-After for every
    process. Cost: one new table (RLS on, no client policies), one migration, and one database round trip,
    about 1–3 ms (an estimate, not measured), before each governed read. Governed reads are a few a minute today, so the load is nothing.
  - **(b) A shared cache (Redis/Valkey).** The textbook home for a token bucket. It is a new piece of
    infrastructure to run, secure and pay for, and the platform has none today.
  - **(c) Keep it per process, and give each process a share (half ÷ the number of processes).** A
    workaround: the share is a copy of the deploy's process count, and it goes wrong at the next scale-out.
  - **Recommendation: (a).** It is the store every process already shares. It needs no new infrastructure.
    The in-process bucket stays as the fallback when the function cannot answer. Build it when the api starts
    reading a governed endpoint on a playbook's behalf, or before a second worker process runs `general`,
    whichever comes first. Until then the exposure is the map's and the recon routes' own reads, which ran
    for months under the per-token cadence without a 429 on record.

**Raised 2026-12-03 by the alerts fix (orchestrator-log `2026-12-03-orc-fix-alerts.md`) — RULED 2026-12-03 (Miki): (a), plus the one-click confirmation and the rung fallback (orchestrator-log `2026-12-03-rulings-q16-q23.md`):**

- **Q-ORC21. Q-ORC12 says "phones from the roster"; the on-call text reaches only a number its owner confirmed.**
  The `follow_up_urgent` text goes through messaging's one sender, which texts only a number in
  `notification_contacts` (0598) that its owner verified and has not stopped. A safety manager or admin who never
  confirmed a mobile number on their profile gets the bell and no text, day or night. The roster (`drivers`,
  `org_member_directory`) carries phones nobody confirmed or consented to for alerts, so texting them would bypass
  the confirmation and STOP ledger 0598 exists for (and IT6's 10DLC registration covers consented numbers). Not
  routed around; the build keeps the confirmed-number rule. Candidates:
  - (a) **Keep confirmed numbers only, and make the gap visible**: the Settings › Notifications card for this
    alert names every on-call person without a confirmed number, and the daily briefing (ORC-R1) lists them,
    until each confirms. No schema; one read the card already makes (`textReady`).
  - (b) Text the roster phone as a fallback when no confirmed number exists. Needs counsel (TCPA, consent of an
    office employee's personal phone) and breaks D-NR5's "a text reaches only a number its owner confirmed".
  - (c) Require a confirmed number to hold an on-call role (block the role change until it is confirmed).
  **Recommendation: (a)** — it keeps consent intact and turns a silent gap into a named one; (c) can follow if
  the gap does not close within a release.

**Raised and ruled 2026-12-03 (Miki, "as recommended"; orchestrator-log `2026-12-03-rulings-q16-q23.md`):**

- **Q-ORC22. What does a STOP to a text of some OTHER kind do to the app?** → Q-ORC16 stands as built: a
  STOP ends every text to that number (the number's own STOP), and silences the app only for the category it
  answered. Added: every STOP opens one follow-up case for the people who manage the driver ("replied STOP
  to ___"), through `followups.open_case`, so a driver who stops texts is talked to, never silently
  unreachable. Work instructions in the company app are not opt-outable by a texting keyword.
- **Q-ORC23. Who may confirm or reject a held automatic action?** → The people who MANAGE the section of the
  desk that lists the case (`FOLLOW_UP_CATEGORY_SECTION` × `SECTION_ACCESS`), plus admins — derived, never a
  role list, same shape as Q-ORC13. The preparer never approves their own (K4b). Promotion, pilot/holdout
  lists, limits and the kill switch stay admin-only: confirming one message is operations, changing how far
  a check may act is policy.

**Raised 2026-12-03 by the Q-ORC22 build (orchestrator-log `2026-12-03-ORC-Q22-stop-case.md`) — Q-ORC24 RULED 2026-12-03 (Miki): (b), see the ruling under it:**

- **Q-ORC24. A STOP from a driver Samsara does not know opens no case.** The desk keys a driver case by
  Samsara's id (`follow_ups.subject_samsara_id`, 0653 D-WD4) and resolves the line through
  `readSamsaraSubjects`. A roster driver with no `samsara_driver_id` — a new hire texted a training link — has
  no key, so the STOP still ends the texts but opens nothing; it is logged as `[driver-texts] STOP case not
  opened: the driver has no Samsara id`. Keying the case by our own driver id would show the driver as "not in
  roster" with no phone: a workaround, not built.
  - **(a) A roster key for driver subjects.** `subject_kind driver` accepts `roster:<drivers.id>` beside
    Samsara's id, and `readSamsaraSubjects`/`whoToCall` resolve it by `drivers.id`. No migration (the column
    is text); one resolver branch and its test. Also lets any future non-Samsara driver case reach the desk.
  - **(b) Leave it.** Count the log line for a release; most drivers on the line are Samsara drivers.
  - **Recommendation: (a)** — a STOP case is the first driver case that does not come from Samsara, so the
    desk's driver key should stop assuming it does; (b) leaves exactly the silent gap Q-ORC22 closed.
  - **RULED 2026-12-03 (Miki): (b) — no second driver key.** Drivers' source of truth is McLeod; phones are
    matched from Samsara; drivers are texted from our own system (D-ORC18 re-ruling). So a textable driver
    is a Samsara-matched driver by construction. Measured on production the same day: 201 active drivers in
    the fleet org, 3 without a `samsara_driver_id`, and **none of those 3 has a phone** — no textable driver
    lacks the key, so a `roster:` key would be a second identity for a case that cannot occur. The log line
    stays; if it ever fires, it is a McLeod↔Samsara matching gap to fix at the match, not at the desk.
- **Q-ORC22 build note — the uncategorised STOP's category.** A STOP to a text with no category (office texts,
  training links, or no text in three days) opens a `compliance` case (safety desk): the fact is the driver
  withdrawing consent to our texts. Chosen as the honest fit among the existing five; say if a new
  driver-contact category is wanted instead.
  - **CONFIRMED 2026-12-03 (Miki):** an uncategorised STOP opens a `compliance` case on the Safety desk.
- **D-ORC28 amendment — the `/operations` page is called "Automation" (Miki, 2026-12-03).** The Dashboard already
  has an "Operations" tab, so the sidebar and title say "Automation"; the route stays `/operations` (ORC-R2, #2965).

**Still the owner's own acts (not questions):**
- confirm the pilot list (Q-ORC5) that P2's `selectPilot` proposes from production data;
- approve each release;
- each promotion;
- commission counsel's review (Q-ORC4) covering the in-app messages and the FCC order of 2026-11-25;
- confirm IT6's SMS carrier registration (10DLC/toll-free) is approved;
- set the minutes per rung (Q-ORC8).

The questions as asked:

| ID | Question | Options | Recommendation |
|---|---|---|---|
| **Q-ORC1** | Q-PH8 says no new module until platform Phase 2 is done. The engine needs one (`ops`). | (a) wait for Phase 2; (b) exception for `ops` only, its tables partitioned + lifecycle-declared from birth so Phase 2 never migrates them; (c) put engine tables in `followups` | **(b)** — the boss's directive moves priority; (c) is a workaround (an engine owned by a desk) |
| **Q-ORC2** | One event catalogue for outgoing webhooks (D-API8) and playbook triggers? | (a) yes — `events` module built once, table named `domain_events` (D-API8 amended), webhooks and playbooks are two consumers; (b) separate | **(a)**, built in API-6's slot after Phase 2; playbooks poll until then (D-ORC5) |
| **Q-ORC3** | Samsara token: grant **Write Messages** + **Read Messages** (Driver Workflow) | owner action in Samsara | **Grant now** — blocks ORC-M2/P2 only *(withdrawn 2026-12-02: drivers are not messaged through Samsara)* |
| **Q-ORC4** | Driver channel order app → SMS → call (D-ORC18), counsel to confirm in-app messages are outside TCPA | (a) as written; (b) SMS first | **(a)** |
| **Q-ORC5** | Pilot and holdout trucks | owner picks | **20 pilot + 20 matched holdout** (same model years and lanes), mixed MY2027 so tires can join |
| **Q-ORC6** | Promotion thresholds | as D-ORC11 / stricter / looser | **As D-ORC11** (95% / 98% + zero harmful, ≥ 100 each) |
| **Q-ORC7** | Who sees `/operations` | admin + fleet_manager + safety_manager / all office / admin only | **admin, fleet_manager, safety_manager** (view); settings admin-only |
| **Q-ORC8** | Escalation ladders per category | derived from roles (D-ORC22) / named people | **Derived**, with the owner setting minutes per rung |
| **Q-ORC9** | One generic outbox (`ops_actions`) = PH-62, EFS and McLeod keep theirs behind one interface | (a) as D-ORC14; (b) migrate EFS + McLeod into the generic outbox | **(a)** — EFS's table is frozen evidence; McLeod's is ruled |
| **Q-ORC10** | Samsara Agent Studio role | decide after 2026-12-08 training with the §10 questions | Candidate for driver Q&A only (D-ORC30) |
| **Q-ORC11** | Briefing recipients and times | owner list | Daily 07:00 CT to admins + fleet managers; weekly Monday to the owner |
| **Q-ORC12** | Critical-safety on-call list for D-ORC12 | owner list / derived from safety_manager role | **Derived** from safety_manager + admin, phones from the roster |

## 8. Parallel build — lanes, files owned, order

### 8.1 Rules every chat follows

- Branch from `origin/main` in its own worktree (`git fetch origin && git worktree add ../FuelGuard-orc-<lane> -b claude/orc-<step> origin/main`); never from ambient HEAD. Before a PR: `git log --oneline origin/main..HEAD` shows only this step's commits.
- **Edit only your lane's files (§8.2).** A file two lanes need has one owner; the other lane asks in its PR body and waits.
- **Shared registries are one-line additive edits** and are the only files outside a lane a chat may touch: `apps/api/src/schedulers.ts`, `apps/api/src/app.ts` (router mount), `apps/api/src/queue/handlers/index.ts`, `apps/api/src/modules/org/jobs.ts` + `JOB_KIND_CATALOGUE`, `scripts/table-modules.json`, `scripts/table-writers.json`, `scripts/check-feature-boundaries.mjs` `API_ALLOW`, `packages/shared/src/surfaceCatalogue.ts`, `apps/api/src/testing/routeLedger.ts`, `apps/api/src/modules/org/dataRetentionForbidden.ts`, `notificationsContract.ts` categories. Generated files (`supabase/schema.generated.sql`, `docs/api/ROUTES.generated.md`, baselines) are regenerated after a rebase, never hand-merged.
- **Migrations go in the order of §8.3.** Immediately before merging a migration PR: `git fetch && git ls-tree --name-only origin/main supabase/migrations/ | sort | tail -1`; on a collision follow the renumber recipe (memory "migration number race"). Never take a number lower than main's newest.
- A column and its first reader ship in two merges (`lint:migration-ordering`); new tables are exempt but their reader still ships after `migrate-staging` applied them.
- Targeted tests while coding, ONE `pnpm ci:local` per PR, CI is the full gate.
  - *Amended 2026-12-03 (process v2):* the coordinator merges when CI is green, migration PRs in number order. A
    build chat opens its PR and stops.
- PR title for an office reader; body under the template's four headings.
- Progress: one file per entry in `docs/plans/architecture/orchestrator-log/YYYY-MM-DD-<step>.md`. Never edit this plan's body from a build PR; a finding outside your lane goes in your log entry for the owning lane.
- Every new table: RLS on, no client policies, `table-modules.json` with lifecycle (partition by month for runs/steps/actions/communications events), append-only trigger where it is evidence, matrix in `supabase/tests/ops-*.test.mjs` that prints `RESULT`.

### 8.2 Lanes and the files each owns

| Lane | Owns (edits) | Reads, never edits |
|---|---|---|
| **K · Engine** | `packages/shared/src/ops/**` (except `ops/playbooks/**`), `packages/shared/src/capabilities/**`, `apps/api/src/modules/ops/**`, migrations K2, `supabase/tests/ops-engine*.test.mjs`, `docs/ARCHITECTURE.md` (K0 only) | everything else |
| **M · Messaging** | `apps/api/src/modules/messaging/communications*.ts` (+ tests), `apps/api/src/modules/messaging/actions/**` (driver app + SMS actions), `packages/shared/src/communicationsContract.ts`, the Samsara HTTP client's governor (one file, named in its PR; reads only), migrations M1, `supabase/tests/ops-communications*.test.mjs` | `lib/sms.ts`, `messaging/driverLine.ts`, `messaging/messages.ts`, `notify.ts` (each calls `recordCommunication` through a one-line edit in M3) |
| **C · Cases** | `apps/api/src/modules/followups/**`, `packages/shared/src/followUp*.ts`, `packages/shared/src/followUpCaseColour.ts`, `apps/web/src/features/followUps/**`, `apps/web/src/pages/FollowUp*.vue`, `apps/web/e2e-apply/followUps*`, migrations C1 | `ops` contracts |
| **P · Playbooks** | `apps/api/src/orchestration/playbooks/**`, `apps/api/src/orchestration/idleTexts*.ts` (port), `packages/shared/src/ops/playbooks/**`, `packages/shared/src/idleTexts.ts`, `packages/shared/src/ops/evals/**`, `supabase/tests/ops-playbook*.test.mjs` | engine, messaging, cases |
| **R · Reporting + pages** | `apps/api/src/modules/insights/briefings/**`, `apps/api/src/modules/insights/assistantQueryData*.ts` (datasets), `apps/web/src/features/operations/**`, `apps/web/src/pages/Operations*.vue`, `apps/web/src/pages/settings/Operations*.vue`, `apps/web/e2e-apply/operations*` | everything else |

*Added 2026-12-03 (§4b):*
- **Lane K** also owns the K5 and K6 migrations and the runner's CloudWatch metric filters, in
  `infra/server/cloudwatch/ops-*`; a new file, named in its PR.
- **Lane C** owns `apps/api/src/modules/followups/actions/**`, the `followups.open_case` capability.
- **Lane M** owns the M4 migration (`driver_message_optouts`) and the Samsara read governor.
- **Lane P** owns the idle-episode tier when it moves out of `idleTexts.ts` (D-ORC45).

### 8.3 Steps, waits, and why

```
ORC-K0 ─► ORC-K1 contracts ─► ORC-K2 tables ─► ORC-K3 runner ─► ORC-K4 settings/promotion API
                               │                  │
                               ├─► ORC-M1 tables (after K2 on main: number) ─► ORC-M2 driver app + SMS actions ─► ORC-M3 senders record
                               ├─► ORC-C1 columns (after M1 on main: number) ─► ORC-C2 colour + API ─► ORC-C3 escalation + desk UI
                               └─► ORC-R1 briefings v0 (no new tables; reads today's data)
ORC-P1 idling port in watch (after K3 + C2) ─► ORC-P2 idling confirm→act on pilot (after M2 + IT6 Watch week + Q-ORC5)
ORC-P3 tires (after P1) · ORC-P4 low fuel · ORC-P5 fuel exceptions · ORC-P6 fault codes → FleetPal (each after P1; P6 also needs a FleetPal action in M's pattern)
ORC-R2 Operations page (after C2 + K4) ─► ORC-R3 Ask 360 datasets `cases`, `communications` ─► ORC-R4 briefings v1 (playbook health, D-ORC26)
```

| Step | Lane | Content | Waits on | Proven by |
|---|---|---|---|---|
| **ORC-K0** | K | `ARCHITECTURE.md` layer 4 + `ops` module row (`orchestrator-log/README.md` already landed with this plan) | — (Q-ORC1 ruled) | Docs PR merged |
| **ORC-K1** | K | **Contracts only, no migration:** `playbookContract.ts` (D-ORC20), modes + promotion rules (D-ORC11), `defineAction` + risk/approval (D-ORC13), `LedgerAdapter` generalised (D-ORC14), step/run state machine as a pure reducer with tests | K0 | Unit tests for the reducer: every illegal transition refused |
| **ORC-K2** | K | Migration: `ops_playbook_settings`, `ops_playbook_runs`, `ops_playbook_steps` (append-only), `ops_actions`, `ops_action_events` (append-only), `ops_promotions` (append-only); claim/settle RPCs with SKIP LOCKED + lease; partitions | K1 merged | PGlite matrix: two claimers never get one run; a replayed step key is refused; append-only triggers fire for service role |
| **ORC-K3** | K | Runner scheduler (`general`, 30 s), kill switches read per action, limits, policy-principal audit, stale-fact hold (D-ORC6), `watch` recording | K2 applied on staging | Recorder tests: kill switch mid-run stops the next action; a restart replays nothing |
| **ORC-K4** | K | Settings + promotion API, admin-only; evidence numbers for promotion | K3 | Route ledger + gate tests |
| **ORC-M1** | M | Migration: `communications`, `communication_events` (append-only, RETENTION_FORBIDDEN); `recordCommunication()` | K2 on main (number) | Matrix |
| **ORC-M2** | M | Actions `messaging.message_driver` (thread row + push) and `messaging.text_driver` (driver line, consent + quiet hours); channel choice per D-ORC18; `communication_events` from our read marker, push outcome, Telnyx delivery webhook and inbound replies (D-ORC15). Samsara governor (D-ORC16) for reads may ship here or with the first playbook that adds Samsara reads. *Amended 2026-12-02: was `samsara.message_driver`.* | M1 on staging | Recorder tests: no live device → SMS; unread after wait → SMS only when allowed; `stopped` number never texted; outside quiet hours held; unknown outcome → `unverified`, never re-sent |
| **ORC-M3** | M | Existing senders (driver line, applicant SMS, notify push, alert routing, mailer) write `communications` rows | M1 | One query lists every channel for one driver |
| **ORC-C1** | C | Migration: `follow_ups.source_kind/source_id/run_id/escalation_level/escalated_at` (severity exists, D-ORC7); `subject_kind` + `card`, `connector`. **Not** `FOLLOW_UP_CATEGORIES` += `idling`: that is IDLE-TEXTS D-IT12's merge (the call-line rule is the CHECK's first writer, after 0684 reaches production) — owned by the idle-texts work, amended 2026-12-02 | M1 on main (number) | Matrix; subject_kind CHECK equals the shared list (test) |
| **ORC-C2** | C | `caseColour()` (D-ORC9), API returns colour + source + run; dedup/grouping rules (D-ORC8) | C1 on staging | Table test per colour; re-open rules |
| **ORC-C3** | C | Escalation ladder step + derived recipients (D-ORC22); desk shows colour, source, run timeline, communications | C2 + K3 | e2e-apply spec on the desk |
| **ORC-P1** | P | `idling` playbook in `watch`, reusing `idleTextDecision`; parity check vs `idle_episodes` decisions for 7 days | K3 + C2 | Parity: same decisions as IDLE-TEXTS on recorded days |
| **ORC-P2** | P | `idling` confirm → act on pilot, our driver app then SMS (D-ORC18), 15-min recheck, 30-min call line, weekly repeat-idler report; freeze `idle_texts` writes | P1 + M2 + IT6 + Q-ORC5 | Pilot week: D-ORC26 numbers |
| **ORC-P3** | P | `tires` (D-ORC21.2) | P1 | Replay of 30 days of readings: dropouts never fire |
| **ORC-P4** | P | `low_fuel` | P1 | Replay; untrusted sensor never fires |
| **ORC-P5** | P | `fuel_exception` (card fraud + out of network → cases) | P1 + C2 | Replay of CF incidents |
| **ORC-P6** | P | `fault_codes` → FleetPal work order in `confirm`; downtime clock | P1 + a FleetPal action (M pattern, owned by P in `modules/fleetpal/actions/` — named in the PR) | Replay |
| **ORC-R1** | R | Briefings v0: daily/weekly e-mail from today's figures (idle, fuel, desk counts), Briefings page | K1 | Figures equal the pages' (test) |
| **ORC-R2** | R | `/operations` page (D-ORC28), connector health (D-ORC27) | C2 + K4 | e2e-apply spec |
| **ORC-R3** | R | Ask 360 datasets `cases`, `communications` | C2 + M1 | query_data tests, org-scoped |
| **ORC-R4** | R | Briefings v1 with playbook health (D-ORC26) and holdout comparison | P2 | Weekly briefing shows pilot vs holdout |

#### 8.3b The rails round (added 2026-12-03, §4b)

**State on 2026-12-03:**
- Merged: K0–K4b, M1–M3, C1–C3, P1 and R1.
- ORC-P2 is built and green (#2931), held as a draft until P1's parity week passes in production. Owner ruling,
  2026-12-03: P1 and P2 must not ship in one release.

```
ORC-K5 reviews + evidence + breaker + preconditions ─► ORC-K6 engine rails ─┐
ORC-C4 cases for playbooks ─────────────────────────────────────────────────┤
ORC-M4 opt-outs + read state + Samsara governor ────────────────────────────┼─► ORC-P2b idling complete
ORC-R2b settings + review pages (after K5) ─────────────────────────────────┘
P1 parity week (production) ─► merge ORC-P2 ─► P2b ─► first promotion (gate list below)
```

| Step | Lane | Content | Waits on | Proven by |
|---|---|---|---|---|
| **ORC-K5** | K | Migration: `ops_reviews` (D-ORC31). Version-scoped evidence with the Wilson bound and the ≥ 7-day span (D-ORC32). The harm checker and the breaker's demotion (D-ORC33). The promotion function's preconditions: empty pilot = nobody, pilot ∩ holdout = ∅, the counsel attestation for driver-facing `act`, and the fresh sign-in (D-ORC34). `detail.facts` on act and changed-verify steps. The review sample function and review API. | K4b (merged) | Matrix: an empty pilot promotes nobody; an overlapping list is refused; a harmful send demotes and opens one case; `act` without an attestation is refused. Tests: the sample is reproducible from its seed. |
| **ORC-K6** | K | The engine rails. Suppression hook (D-ORC35). Breaker per org × source (D-ORC36). `deferred` executions (D-ORC38). A confirmed action is an act, and the principal reaches executors (D-ORC39). Engine cases through `followups.open_case` (D-ORC40). Change-only verify steps (D-ORC43). CloudWatch metrics, SLOs and alarms (D-ORC42). | K5 (migration order) + C4 (capability) | Recorder tests: quiet hours defer without spending an attempt; a deferred action whose gate now holds is cancelled; confirm-mode caps count approved actions; a stale source holds every run that reads it and opens exactly one case; `in_shop` and `driving` hold. |
| **ORC-C4** | C | `followups.open_case` capability (D-ORC40). `vehicleInShop` export (D-ORC35). `FOLLOW_UP_CATEGORY_SECTION` and the per-section desks, `safety.follow-ups` new (D-ORC41). `idling` in `FOLLOW_UP_CATEGORIES` with the merged Idling tab. The escalation reachability test. Confirm/Reject on the desk for `awaiting_confirm` actions (K4b's finding). Hold text through `playbookHoldLabel`. | C3, K4b (merged) | Reachability test; e2e-apply: a safety manager opens an urgent case; one Idling tab |
| **ORC-M4** | M | Migration: `driver_message_optouts`, honoured by both channels (D-ORC37). Exports `driverAppLive` and `messageReadState` (the unread → SMS read). The Samsara read governor (D-ORC16): per-org token bucket at half each tier, honouring Retry-After. | M3 | Tests: a category opt-out silences app and SMS for that category only; a 429 defers, never fails |
| **ORC-P2b** | P | Idling complete. The call line through `followups.open_case` (30 min, D-IT12). The unread → SMS fallback. Idling's `holdLabels`. The repeat-idler reader (idle module exports, named in the PR). The episode tier split out of IDLE-TEXTS (D-ORC45). The minimum detectable effect in `selectPilot`'s output (D-ORC44). Version 3. | P2 merged + C4 + M4 + K6 | Replay; an "inert in Watch" test per new path; "never both" kept |
| **ORC-R2b** | R | `/settings/operations`: mode, pilot, holdout, limits, minutes; promotion with evidence, fresh sign-in and attestation. `/operations/review`: the review queue (D-ORC31). | K5 | e2e-apply: promotion refused without evidence; a review recorded |

**What the FIRST promotion of idling needs (watch → confirm, pilot trucks only).** Every line is a fact the
promotion screen shows:
1. P1's parity week passed in production (log `2026-12-03-ORC-P1.md`'s query, every row two-sided within 2 min).
2. K5, K6, C4, M4, P2b and R2b merged AND released.
3. ≥ 100 reviews of idling version 3's decisions over ≥ 7 days, ≥ 95% real, zero harmful.
4. The pilot and holdout lists confirmed by the owner (Q-ORC5), with the minimum detectable effect stated.
5. IT6's SMS carrier registration confirmed, because the SMS fallback needs it.

**`confirm → act` also needs:**
- ≥ 100 confirmed actions, ≥ 98% approved unchanged, zero harmful;
- counsel's attestation (Q-ORC4);
- the fresh sign-in.

**Earliest safe start, in parallel (rulings in, 2026-12-02):** K0/K1 (lane K) and R1 (lane R) now; M and C start as soon as K1 is on
main (contracts first, research §3 "contract-first"); P starts after K3 + C2. Three chats at once is the
sweet spot (2–4, research §3); a fourth only once P opens.

### 8.4 Kick-off message per chat (paste as the first message)

- **Lane K:** "Build OPERATIONS-ORCHESTRATOR-PLAN lane K: ORC-K0 now (Q-ORC1 ruled), then K1, K2 (after K1 merged), K3 (after K2 on staging), K4. Own only lane K's files (§8.2). Follow §8.1. Merge when CI is green."
- **Lane M:** "Build OPERATIONS-ORCHESTRATOR-PLAN lane M: ORC-M1 once ORC-K2 is on main (check §8.1's migration name), M3, then M2 when Q-ORC3 is granted. Own only lane M's files. Merge when CI is green."
- **Lane C:** "Build OPERATIONS-ORCHESTRATOR-PLAN lane C: ORC-C1 once ORC-M1 is on main, C2 once C1 is applied on staging, C3 after K3. Own only lane C's files. Merge when CI is green."
- **Lane P:** "Build OPERATIONS-ORCHESTRATOR-PLAN lane P: ORC-P1 once K3 and C2 are on main; P2 when M2, IT6 and Q-ORC5 are done; then P3–P6. Own only lane P's files. Merge when CI is green."
- **Lane R:** "Build OPERATIONS-ORCHESTRATOR-PLAN lane R: ORC-R1 now (no tables), R2 after C2 + K4, R3, R4 after P2. Own only lane R's files. Merge when CI is green."

*Superseded 2026-12-03 for the rails round* (process v2: the coordinator merges, and Q-ORC3 is withdrawn, so
nothing waits on the Samsara scope):
- **Lane K:** "Build OPERATIONS-ORCHESTRATOR-PLAN §8.3b: ORC-K5, then ORC-K6 once C4 is on main. Own only lane K's files. Open the PR and stop; the coordinator merges."
- **Lane C:** "Build §8.3b ORC-C4. Own only lane C's files. Open the PR and stop."
- **Lane M:** "Build §8.3b ORC-M4. Own only lane M's files. Open the PR and stop."
- **Lane P:** "Build §8.3b ORC-P2b once P2, C4, M4 and K6 are on main. Open the PR and stop."
- **Lane R:** "Build §8.3b ORC-R2b once K5 is on main, then R2. Open the PR and stop."

## 9. What this plan deliberately does not do

- No autonomous LLM agents choosing actions; no agent-to-agent messaging (A2A); no MCP inside the product
  (MCP later as an outside read surface, after D-PH4, AI-NATIVE Q-AIN4).
- No workflow engine, message broker, Kafka, microservice or second language (D-ORC2, D-ORC4).
- No auto-send of broker mail, no money writes, no load creation in McLeod (D-MK4, D-MK5, BROKER-MAIL).
- No card hold, roadside call or work order in `act` mode — `confirm` at most in this plan.
- No storing Samsara video or raw tire readings (D-WD7; truck TPMS memory).
- No replacement of the Follow-ups desk; no second case table; no second recipient list.
- No promotion that a machine check could have refused. No "review everything" queue (D-ORC31). No message to a
  driver whose ELD says `driving` (D-ORC35).

## 10. Samsara AI Agent Studio training, 2026-12-08 — questions to bring

1. Can an Agent Studio agent call an outside HTTPS API (ours) with our credentials, and receive data we push? Or only Samsara data?
2. Pricing for Agent Studio and voice agents — per agent, per run, per minute? Included in our licence tier?
3. Is `POST /v1/fleet/messages` staying on the legacy API, is a v2 with a message id planned, and how quickly does `isRead` update? *(No longer needed: drivers are not messaged through Samsara, D-ORC18 amended 2026-12-02.)*
4. Can the API create or edit an alert configuration's temperature band (the 50–78 °F idling alert lives in the UI only)?
5. Do any of our trailer gateways support tire-pressure sensors, or is the ATIS lamp all we can get?
6. Rate limits for `/alerts/incidents/stream` and `/readings/history` (a 30-day window answers 504 today); can our tier be raised?
7. Can a token be scoped to Write Messages only, without wider write rights? *(No longer needed: drivers are not messaged through Samsara, D-ORC18 amended 2026-12-02.)*
8. Does Samsara MCP expose messages, alerts and readings, and under which user's rights?
9. How does Agent Studio log and audit what an agent did, and can we export that log?

## 11. Log

Entries go in `docs/plans/architecture/orchestrator-log/`, one file per entry.
