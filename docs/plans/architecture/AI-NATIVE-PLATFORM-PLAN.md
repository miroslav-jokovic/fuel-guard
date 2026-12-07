# AI-native platform — one capability layer, many callers (2026-11-28)

**Status: ACCEPTED 2026-11-28 (Q-AIN1: owner, "proceed with approach A as proposed"); AIN-0 in progress.** Decision log per house convention: decisions `D-AIN*`, owner
questions `Q-AIN*`, work items `AIN-*`. Progress log at the END (append there, never into tables).

Opened 2026-11-28 by the owner with an external brief: assess the platform and propose how it
progressively becomes "AI-native" — generative UI, intelligent workspaces, autonomous workflows with
humans supervising exceptions — "not simply add AI chatbots to existing pages". The brief asked for one
decision log, verified findings separated from recommendations, and no implementation.

This plan **does not replace** plans already in flight; it sequences onto them and their decisions
still hold: `product-readiness/F21-ask-ai/PLAN.md` (D-AI1–9, Q-AI1–14 — the assistant that exists),
`architecture/PLATFORM-HARDENING-PROGRAM-PLAN.md` (D-PH1–11 — the platform lane goes first, D-PH11),
`dispatch-loads/BROKER-MAIL-READER-PLAN.md` (D-BMR* — the first reader of untrusted mail, held locally),
`docs/ARCHITECTURE.md` (D-ARC1–4) and `docs/DESIGN-SYSTEM-CONTRACT.md`.

---

## 0. The answer in one paragraph

**The platform is more AI-ready than the brief assumes, and the missing piece is not a protocol or a
renderer — it is one capability layer.** Ask AI already does natural-language intent → role-gated tool
choice → deterministic reads → streamed answer → typed "open this page with these filters" (F21, live
on staging and production). The EFS module already has the enterprise shape of a write capability
(typed contract, registry, idempotency ledger, step-up, proof harness, audit). What is missing is that
these two are *separate, EFS-only and assistant-only*: 13 of the assistant's 26 tools compute their own
figures from raw tables instead of calling the page's read, all 25 hand-written tool schemas break the
repo's own derive-from-Zod rule, and nothing outside EFS has a contract a person, a page, a scheduled
policy and a model could all call. **Recommendation: Approach A+ (§5) — generalise the EFS capability
shape into one registry, move every AI figure onto a page's own read, render assistant results through
the real design-system components, and only then open human-approved writes (Q-AI6 is the owner's
lever).** No new framework, no agent mesh, no workflow engine, no frontend rewrite. Cost to run stays
in tens of dollars a month (§11).

---

## 1. Baseline, measured 2026-11-28 (origin/main unless stated)

Verified by reading the code; file:line where it matters.

| Area | Fact |
|---|---|
| Shape | Modular monolith: 35 modules under `apps/api/src/modules/`, each with an `index.ts` public API (35/35), mounted in `app.ts` (98 `app.use`). `lint:boundaries` forbids sibling-internal imports and raw-table reads outside the owner (`check-table-access.mjs`). |
| Size | 650 migrations (through 0667), 375 tables, 210 module route files, 955 API test files, 119 web pages, 47 `packages/ui` components. |
| Authorization | `SECTION_ACCESS` 9 roles × 12 sections × none/view/manage (`packages/shared/src/auth.ts:136`), per-org overrides (`resolveSectionAccess`, :476); `requireSection` 327 call sites; `requireFreshAuth` step-up 57 sites; `canReachSurface` (`surfaces.ts:224`) = module entitlement ∧ section gate; 103 surfaces in `surfaceCatalogue.ts`. 9 named grants in `rolePermissions.ts:105`. |
| Tenant scoping | Service role (bypasses RLS) at 790 call sites in 279 files; every one must org-filter itself; `expectOrgScoped` asserted 1,041 times. D-PH4 moves this to a database guarantee. |
| Ask AI | `/api/ai/ask` (`app.ts:297`), SSE (`assistantStreamContract.ts`), loop `MAX_ROUNDS=6`, `MAX_TOKENS=8000` (`askData.ts:361`). 26 tools in `ASSISTANT_TOOL_ACCESS` (`assistantContract.ts:47`): 25 in `askTools.ts` + `open_view`. Model `claude-haiku-5-5` at effort `medium`. Eval set 23 cases, baseline 21/23, median 7.3 s, p90 15.9 s. |
| Ask AI limits | 30 asks / caller / 15 min (`apiRateLimit.ts:180`); $50 / org / month cap + org token budget checked before the call, 429 on refusal (`routes/ai.ts:68`); usage row per answer without text (`ai_assistant_usage`, 0584), 400-day retention; question audited as `ai.ask` in `audit_logs`; `NEVER_EXPOSED_FIELDS` stripped from every result (D-AI7). |
| **Second source of truth** | `ASSISTANT_TOOL_PAGE` (`assistantContract.ts:111`) is `null` for **13 data tools** — fleet_summary, top_risk, odometer_accuracy, count_signal, fuel_economics, fuel_ranking, spend_trend, declined_summary, telematics_coverage, import_activity, driver_performance, idling_summary, fleet_roster. Their comment (:103–109) says they "sum raw tables themselves"; `askData.ts` reads `fuel_transactions` (7 sites), `anomalies`, `fuel_events`, `declined_transactions`, `driver_scores`, `idle_events`, `imports` directly. Ask AI can therefore state a figure no page shows. |
| **Hand-written schemas** | All 25 `input_schema` in `askTools.ts` are literal JSON; `lib/anthropic.ts:20–24` says a tool schema is derived with `z.toJSONSchema` and "never written beside it" because a copy already drifted (F-DR7). `hazmat/hazmatExtraction/vision.ts:71` is the same. Document reading derives (`wireSchema.ts:84`). |
| **D-AI2 not followed** | F21 decided "each module contributes its own tools (`modules/<m>/assistantTools.ts`)". No such file exists; all tools sit in `insights/askTools.ts` + `askData.ts`, so insights reads other modules' raw tables. |
| Write capabilities | Only EFS: 6 contracts (`packages/shared/src/efs/capabilities/*.contract.ts`, type `CapabilityContract` `efs/types.ts:54`: key, intent, scope, route, writeBucket, auditAction, Zod schema, carriesSecret, ui), behaviour files with step-up / proof / reconcile / verify, `ALL_CAPABILITIES` + `capabilityRegistry()` (`modules/efs/registry.ts:150`), `Idempotency-Key` ledger with unique indexes (`orchestrator/ledger.ts:163–229`). **No generic registry** anywhere else; web has its own EFS-only one (`apps/web/src/features/fuelCards/capabilities/registry.ts`). |
| Other model callers | Ads generation + daily brief + swipe read, broker-mail drafts (`brokerMailDraft.ts:165`), office chat catch-up (`chatCatchup.ts:95`), document reading (classify + read), hazmat BOL vision, weekly theft digest (`org/digest.ts:341`). `callForcedTool` already handles models that refuse forced `tool_choice` (`anthropic.ts:39`, 167). Profiles `fast = claude-haiku-4-5`, `deep = claude-sonnet-4-6` (`shared/ai.ts:12–13`) — each reader's upgrade is its own measured decision (comment :16). |
| Background work | Own Postgres queue (`jobs`, 0027/0095: leases, retries, backoff, `dedup_key`, `FOR UPDATE SKIP LOCKED`), 52 handlers, 46 schedulers in 3 lanes. **No generic outbox** (only `sms_outbox`), **no generic approval queue** (domain ones: `ads_approvals` 0537, `efs_card_control_approvers`, `platform_release_approvals`). |
| Audit | `audit_logs` append-only by trigger (0395), `writeAudit`; 83 tables in `RETENTION_FORBIDDEN`. |
| Observability | No logging library (609 `console.*` in 223 files), no request id, no tracing; Sentry errors-only (`tracesSampleRate` 0); 60-second request/queue summaries. |
| Integrations | Read-only: Samsara, HERE, posted prices/Pilot, tolls; McLeod **inbound only** (the API never calls McLeod). Write: EFS/WEX card control, Med-Stop orders, PSP orders, Telnyx SMS, Brevo mail, Microsoft Graph (one PATCH), Meta ads, Higgsfield. |
| Frontend | Vue 3, vue-query (`useQuery` in 196 files), 4 Pinia stores, polling 73 sites (no realtime except chat). Design system enforced by gates (`lint:ui-adoption`, tokens, contrast, card-mark ratchet); `DataTable` used in 139 files, `FilterBar` 73, `StatCard` 29 — real reuse, < 10 true duplicates. **Charts (`BaseChart`, Chart.js) and maps (maplibre) are web-local, not in `packages/ui`.** No Storybook, no machine-readable component catalogue. No bundle budget (warn-only `chunkSizeWarningLimit: 1050`). |
| Assistant UI | Dock `AssistantLauncher.vue` (contract §6.4) + `/ask`; answers parsed from model markdown into blocks (`answerBlocks.ts`) and drawn as text nodes (no `v-html`); **`AssistantAnswer.vue` draws its own `<table>`**, not `DataTable` (:13–17); "Open in …" links filtered by `canReachSurface ∧ surfaceAllowed` (`useAnswerPages.ts:31`); `open_view` covers **5 pages** (fuel problems, fuel log, alerts, fuel cards, drivers) with strict Zod per page (`assistantViews.ts`). |
| URL contracts | 12 pages have a shared `*LinkContract.ts`. **No shared contract** on Vehicles, Units, Trailers, Assets, Parts, Tolls, Roadside inspections, Annual inspections; Maintenance has no `useQueryState` at all. |

## 2. Already right — must not be rebuilt

1. **D-AI5 — AI proposes, the user's own session executes.** A "mutate" proposal is executed by the
   browser with the user's bearer token, through the same `requireSection` / step-up / `writeAudit` as a
   click. There is no second authority path. Every "agent identity" design in the brief is weaker than
   this for human-initiated work; keep it.
2. **D-AI1 — tool scope from the matrix**, never from a hand list; `canReachSurface` decides links.
3. **D-AI7/D-AI8** — never-exposed fields and "tool output is data, never instruction"; links come
   only from structured fields, never model markdown.
4. **`open_view`** — the model fills a page's own Zod filter contract; it writes no UI. This is the
   safe form of generative UI and the same idea as A2UI's catalog, without the dependency.
5. **The EFS capability shape** — contract + behaviour + registry + idempotency ledger + proof
   harness. It is the template for every write capability.
6. **The broker-mail reader's shape** (D-BMR*): drafts only, never sends, and an AI draft containing a
   number, time or place not among the supplied facts is refused. This is the pattern for every reader
   of untrusted text.
7. **The ads module's approvals** (`ads_approvals`: launch, raise budget, withdraw) — the only place a
   scheduled process already acts under a budget with human approval of the expensive steps.
8. **The modular monolith, TypeScript, Zod in `packages/shared`** (D-ARC1/2) and the gate culture.
9. **The custom `jobs` queue** — durable, leased, retried, deduplicated. It is the workflow engine.

## 3. Gaps, ranked by what they would cost later

| # | Gap | Why it matters for "AI-native" | Cost of leaving it |
|---|---|---|---|
| G1 | No capability layer outside EFS | A page, a policy, a model and (later) an external client cannot call one typed, gated, audited operation; each new AI feature re-implements reads | Every new tool adds a second read; grows with each tool |
| G2 | 13 tools sum raw tables | The AI and the page disagree on the same question; the product's top complaint class is "numbers are wrong" | Trust; already present |
| G3 | Hand-written tool schemas, D-AI2 ignored | Drift (F-DR7 class); every view needs edits in 4 test files (role pins in `assistantContract.test.ts`, `assistantViews.test.ts`, `routes/ai.test.ts`, `namedGrantGates.test.ts`) | Per-tool friction, silent drift |
| G4 | Answers render a bespoke table, not design-system components | Generated output does not look or behave like the product (no sort, paging, phone cards, badges) | Every "workspace" idea starts here |
| G5 | 8 list pages without a URL contract | `open_view` cannot reach Vehicles, Trailers, Maintenance — what the shop and dispatch use most | Blocks breadth |
| G6 | No outbox, no generic approval queue | Human-approved and policy-run writes to McLeod/FleetPal/EFS/Outlook have no common, replayable path (PH-62 already plans the outbox) | Each write integration invents one |
| G7 | No request id / trace of an AI answer | "Why did it say that?" cannot be answered from logs; injection or misuse cannot be reconstructed | Incident response |
| G8 | Tenant isolation by convention (790 service-role sites) | Any AI-reachable read is only as safe as its `org_id` filter; D-PH4 fixes it | Second carrier's first question |

## 4. Technology verdicts (researched 2026-11-28; sources at the end of the row)

Rule: adopt only what removes code or risk we have today (D-PH1's "right-sized, not maximal").

| Technology | State (2026-11) | Verdict | Why |
|---|---|---|---|
| Anthropic strict tool use / structured outputs | GA (no beta header) | **Deferred** (measured 2026-11-29, Q-AIN10) | Was "adopt with AIN-1". The API caps strict tools at 24 optional parameters per request; the admin tool set has 60, so it needs every argument rewritten required-and-nullable, to remove malformed-argument rounds no trace or eval has shown. Mind `anthropic.ts:31` — strict refuses `minLength`/`maximum`; document reading's `toWireSchema` already handles that. https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use |
| Anthropic tool search | GA, header-less | **Already used** | Its 5-result cap is the open support question (F21 `flagged-fills-drivers`). |
| Google A2UI | v1.0 (Nov 2026, date from secondary sources), Apache-2.0; renderers React/Angular/Lit/Flutter/SwiftUI — **no Vue** | **Evaluate later** | Same job as our typed blocks (D-AIN5); adopting means writing a Vue renderer for a spec still moving. Our block schema is kept A2UI-shaped (flat component list + data model) so a later adapter is cheap. https://github.com/a2ui-project/a2ui · https://a2ui.org/specification/v1.0-a2ui/ |
| AG-UI | 1.0, MIT, framework-agnostic event stream | **Evaluate later** | Our SSE contract (`step/text/done/error`) is a subset; switch only if we adopt a client that speaks it. https://github.com/ag-ui-protocol/ag-ui |
| CopilotKit | Vue package "supported" since 2026-11-02, React GA | **Avoid for now** | Would replace a loop that is tested, gated and costed; young Vue support. https://www.copilotkit.ai/blog/introducing-copilotkit-vue |
| MCP (spec 2026-07-28) / MCP Apps | Stable; OAuth auth | **Avoid until Q-AIN4** | Only useful to expose 360 to *outside* clients (Claude, ChatGPT). Requires D-PH4 first: an external client multiplies the tenant-scoping blast radius. The registry (D-AIN3) makes it a thin adapter later. https://github.com/modelcontextprotocol/modelcontextprotocol · https://github.com/modelcontextprotocol/ext-apps |
| A2A | v1.0, Linux Foundation | **Avoid** | One assistant, no agent mesh to talk to. |
| Vercel AI SDK | ai@7, Vue hooks; RSC generative UI experimental, React-only | **Avoid** | Value is multi-provider; we use one provider deliberately, behind `AI_MODEL_PROFILES`. |
| OpenAI Apps SDK / Agents SDK | Churn (Agent Builder shut down 2026-11-30) | **Avoid** | Provider mismatch; churn is the warning. https://developers.openai.com/api/docs/changelog |
| Claude Agent SDK | pre-1.0 (0.3.x), weekly breaking releases | **Avoid in the product** | A coding-agent harness, not a web-request loop. |
| Durable engines: Temporal / Inngest / Trigger.dev / Restate | Separate servers or non-OSI licences (SSPL, BSL) | **Avoid** | Our `jobs` queue covers durability; a second engine is a second scheduler (WORKER-DEPLOYMENT rule). |
| DBOS Transact / pg-boss | MIT, Postgres-only libraries | **Evaluate on trigger** (D-AIN9) | Only if a multi-step run must checkpoint mid-way and job chains prove too awkward. https://github.com/timgit/pg-boss · https://www.dbos.dev/ |
| Langfuse | MIT, self-host needs ClickHouse | **Avoid now** | `ai_runs` table + Sentry covers 200 trucks (D-AIN10); ClickHouse is a new database to run. |
| OTel GenAI semantic conventions | Still "Development" | **Use names, not the stack** | Name `ai_runs` columns after them so a later exporter is mapping-free. |
| promptfoo | OSS (acquired by OpenAI 2026-03-09) | **Evaluate** for the injection corpus (AIN-6) | Our own eval runner exists; promptfoo only if red-team generation saves real time. |
| OWASP Top 10 for Agentic Applications (2025-12) + LLM Top 10 2025 | Current | **Adopt as the threat checklist** | ASI01 goal hijack via emails/documents, ASI02 tool misuse, ASI03 privilege abuse, LLM06 excessive agency map onto §10. https://genai.owasp.org/2025/12/09/owasp-top-10-for-agentic-applications-the-benchmark-for-agentic-security-in-the-age-of-autonomous-ai/ |

Not verified first-hand (secondary sources only): A2UI 1.0's exact date, Inngest/Trigger.dev
self-host dependencies, promptfoo's licence after acquisition. None changes a verdict.

## 5. Three approaches, compared

| | **A+ — Incremental, foundations first** | **B — Hybrid AI-native** | **C — Comprehensive AI-native** |
|---|---|---|---|
| What | Capability registry (generalised EFS shape), AI figures on page reads, typed result blocks through `packages/ui`, URL contracts, then D-AI5 writes, then deterministic policies | A+ plus a generic generative-UI renderer (A2UI/own spec), persistent generated workspaces, a workflow engine, agent identities | Headless capabilities as the only interface, event bus, workspaces replace most pages, autonomous agents per domain |
| Reuse | ~all; extends F21 + EFS | most; adds renderer + engine | backend reusable, most pages retired |
| New dependencies | none | renderer lib or own spec, engine (DBOS/Temporal) | event bus, engine, observability stack |
| Effort (one owner + Claude lanes) | ~6–8 weeks of lane time over 2–3 months | ~4–6 months | 12+ months |
| Risk | low, each step reversible by revert | medium: two UIs for the same task | high: rewrite of a working product |
| Security | no new authority path | agent identities = new authority path | many |
| Cost to run | ≈ today (+$0–30/mo) | +$50–200/mo | +$300+/mo infra |
| Fits D-PH1/D-PH11 | yes | partly (new module + engine) | no |

Scores 1–5 (weight): business value now (3), risk (3), reuse (2), effort (2), maintainability (2),
reversibility (1), lock-in (1).

| | Value | Risk | Reuse | Effort | Maint. | Revers. | Lock-in | **Weighted** |
|---|---|---|---|---|---|---|---|---|
| A+ | 4 | 5 | 5 | 4 | 5 | 5 | 5 | **64** |
| B | 4 | 3 | 4 | 2 | 3 | 3 | 3 | **46** |
| C | 3 | 1 | 2 | 1 | 2 | 1 | 2 | **26** |

**Recommend A+.** B's distinctive parts (a generic renderer, saved workspaces, an engine) answer
questions nobody has asked in production yet: Q-AI4(c) kept conversations tab-local "until asked", and
the measured blocker of every Ask AI miss so far was tool coverage, not rendering. A+ is built so B's
parts bolt on without rework (D-AIN5 blocks are A2UI-shaped; D-AIN3 registry is MCP-shaped). C is the
rewrite D-ARC1 and D-PH1 already ruled against.

## 6. Decisions

| ID | Decision | Why |
|---|---|---|
| **D-AIN1** | **"AI-native" here means one capability layer with four callers — page, assistant, scheduled policy, (later) external client — and no caller gets authority another does not.** The model is never a caller; it *proposes* calls. | The brief's "AI must never bypass authorization" is guaranteed by construction only if there is one path. D-AI5 already proves it for the assistant. |
| **D-AIN2** | **Approach A+ (§5).** | Scores; fits D-PH1/D-PH11; reversible step by step. |
| **D-AIN3** | **One capability registry in `packages/shared`, generalised from EFS's `CapabilityContract`.** Each entry: `key`, owning `module`, `section` + `level`, `sideEffect` (`read` \| `navigate` \| `write` \| `external_write`), `input`/`output` Zod, `surfaceKey` of the page whose read it is, `auditAction`, `stepUp`, `idempotency` (required for every write), `approval` (none \| user_confirm \| second_approver), `timeoutMs`, `assistant` (exposed? description). Each module contributes its entries from its own `capabilities.ts` (D-AI2, finally honoured); the API mounts them. **Generated from it:** the assistant's tool list and wire schemas (`z.toJSONSchema`, strict), `ASSISTANT_TOOL_ACCESS`, `ASSISTANT_TOOL_PAGE`, the per-role reach test fixture, and (later) MCP tool descriptors. EFS migrates last, as a mapping, because it already works. | Removes G1, G3; one fact, read by everyone ("deriving beats restating"). |
| **D-AIN4** | **Every number the AI states is a page's number.** A `read` capability must name the `surfaceKey` whose page calls the same function; the 13 raw-sum tools move onto a module read or are retired (`idling_summary` stays only if a page uses its read). A registry gate refuses a `read` without a surface, except a named, commented list that may only shrink. | Removes G2. "Open in …" then works for every answer. |
| **D-AIN5** | **Generative UI = typed result blocks rendered by trusted components, never model-written UI.** A tool result carries a block spec (`table` → `DataTable` with columns from the capability's output schema; `stat` → `StatCard`; `series` → `BaseChart`; `places` → the map; `view` → `open_view` link; `proposal` → D-AI5 confirm card). **The model chooses which blocks and in what order; it never types the numbers** — cells come from the tool result, so a figure cannot be hallucinated into a table. Interaction after generation (sort, filter, page, refresh) re-calls the capability with new parameters directly, **no model call**. Blocks are a flat list with ids + a data model (A2UI-shaped). `BaseChart` and the map move to `packages/ui` for this. | Removes G4. The brief's "remain interactive without additional LLM calls" falls out of binding blocks to capabilities. |
| **D-AIN6** | **Pages stay; AI is added where it shortens a task** (§8 table). No page is retired because a workspace can show the same data; a page retires only when the task it serves no longer happens (the workflow became policy-run, D-AIN7). | Safety, financial and high-frequency screens need muscle memory and determinism; the design system is enforced on pages. |
| **D-AIN7** | **Autonomy ladder.** L0 manual · L1 AI answers/explains · L2 AI recommends, person acts · L3 AI prepares (draft/proposal), person confirms in their own session (D-AI5) · L4 a **deterministic policy** acts within owner-set limits under a named policy principal, through the outbox, with kill switch · L5 L4 with exception-only review. **An LLM never decides an L4/L5 action in this plan's horizon**: autonomy is deterministic rules the model may *draft* and a person *approves as policy*. Writes remain blocked for the assistant until the owner revisits Q-AI6 (Q-AIN2). | Regulated domains (HOS, hazmat, DQ, card control, money) need auditable, repeatable decisions. "AI decides, humans supervise" is achievable for *selection and drafting*; for *execution* the reliable form is "AI proposes the rule, a person signs it, software executes it". |
| **D-AIN8** | **Untrusted text is read by a reader that holds no write tools.** Email bodies, documents, applicant answers, broker messages go to a reader whose output is a strict schema; facts in any downstream draft must be among the reader's validated facts (D-BMR11 generalised). A reader's output never reaches the assistant's tool-calling loop as instructions (D-AI8). | OWASP ASI01/LLM01: indirect injection is the realistic attack on a trucking back office (broker mail, scanned BOLs). |
| **D-AIN9** | **No workflow engine.** Multi-step runs are job chains on the existing queue with a run ledger; approvals are rows a person resolves. Trigger to evaluate DBOS: a run that must survive restart mid-step **and** cannot be split into idempotent jobs. | D-PH1; WORKER-DEPLOYMENT's one-scheduler rule; the queue already has leases/retries/dedup. |
| **D-AIN10** | **One trace per model-involving request** (*amended 2026-11-28 at AIN-0: it is `ai_assistant_usage`, 0584, extended by 0669 — not a new `ai_runs` table, which would have restated 0584's row*): request id, caller, org, capability calls (key, version, args hash, rows, ms, refused?), model, tokens, cost, latency, outcome. No question/answer text beyond `audit_logs` policy (Q-AI4). Column names follow OTel GenAI. Structured logging with a request id lands first (AIN-0), because the trace hangs off it. | Removes G7; answers "why did it say that". |
| **D-AIN11** | **AI off = product works.** Every capability is a plain function the page calls; the assistant and readers degrade to "unavailable" and manual entry; no page waits on a model. Kill switches already exist and are not rebuilt (*amended at AIN-0, measured*): per role/person the `ask-ai` surface (`routes/ai.ts`, `requireSurface`); per org the document-reading entitlement and kill switch (0451 `reading_disabled`) and ads' `kill_switch` (0537); platform-wide, unsetting `ANTHROPIC_API_KEY` — every caller goes through `anthropicClient(env)` and the request paths already degrade on a missing key. An `AI_DISABLED` variable would need the same redeploy, so it would add nothing. | Provider outage, cost cap, or incident. |
| **D-AIN12** | **Sequenced behind the platform lane (D-PH11).** AIN-0–AIN-3 are refactors inside existing modules + `packages/shared` (no new module, no new table except `ai_runs`), so they may run beside Phases 0–2. AIN-4+ (writes, policies, outbox) waits for PH-62 and, for anything reachable by an external client, D-PH4. | Respect the owner's ordering ruling. |
| **D-AIN13** | **A general data tool: the model composes its own query over a dataset (owner ruling 2026-11-30, Q-AIN11).** `query_data`: filter, group, count/sum/avg/min/max/count-distinct (each optionally conditioned), ratios, having, sort, ≤50 rows, ≤366 days. The model sends a STRUCTURE, never SQL; fields are checked against the dataset's catalogue before any read; each dataset is its owning module's org-scoped read of rows; a field not in a catalogue does not exist (D-AI7's list pinned out). Engine pure in shared (`assistantDataQuery.ts`); first dataset `fuel_fills` = `fuel_spend_lines`. **Amends D-AIN4:** the page rule now binds only figures with ONE official definition (fuel spend totals, price per gallon, MPG, cost per mile, IFTA) — those stay their page tools' and the dataset says so; `ASSISTANT_PAGELESS_CAPABILITIES = [query_data]` is the one exception and widening it is an owner ruling. | The owner: "answer all questions it can reach in our database", "without hardcoded rules". One tool per question shape never gets there. |
| **D-AIN14** | **"Any question" is a COVERAGE target, not a new grant (owner 2026-12-07).** Who may ask about what stays derived from the permissions page: each dataset and page tool is gated by its page (`assistantDatasetsFor`, `callerMayUseTool`), so the admin, who reaches every page, already reaches every answer there is, and every other role reaches exactly the pages Settings → Permissions gives them (per role and per person). What the admin could not ask on 2026-12-07 ("what is fuel level for 848") was a page with no dataset, so the work is datasets. `packages/shared/src/assistantCoverage.ts` makes it countable: every sidebar page is ANSWERED (derived from the tools and datasets naming it), a GAP (written, with what would answer it), or holds NO RECORDS — pinned by "every page is answered, a gap, or holds no records". Measured at the slice that added it: 57 pages, 14 answered, 33 gaps, 10 hold no records. | The owner: "respond to any question based on role and permission; admin should be able to ask any question". A second gate for the AI would be a second source of truth beside the matrix. |

## 7. Target architecture

```mermaid
flowchart TB
  subgraph Callers
    P[Pages<br/>Vue + packages/ui]
    A[Ask AI dock /ask<br/>model proposes]
    S[Scheduled policies<br/>worker, deterministic]
    X[External client - later<br/>MCP adapter, after D-PH4]
  end
  subgraph Shared["packages/shared"]
    R[Capability registry<br/>Zod in/out, section, sideEffect,<br/>surfaceKey, approval, idempotency]
    B[Result block schema<br/>table / stat / series / places / view / proposal]
  end
  subgraph API["apps/api"]
    G[Gate: requireSection, step-up,<br/>org scope, rate + budget]
    M[Module capabilities<br/>modules/&lt;m&gt;/capabilities.ts<br/>= the page's own reads/writes]
    O[Outbox PH-62<br/>external writes, idempotent]
    T[ai_runs trace + audit_logs]
  end
  DB[(Postgres<br/>core tables, jobs queue)]
  EXT[McLeod · Samsara · EFS · FleetPal · Med-Stop · Graph]
  P --> G
  A -- tool calls validated by R --> G
  S --> G
  X -.-> G
  R -.generates.-> A
  R -.generates.-> X
  G --> M --> DB
  M --> O --> EXT
  G --> T
  M -- result + block spec B --> A
```

Probabilistic vs deterministic line: everything left of `G` may be a model; everything from `G` right
is ordinary tested code. HOS legality, hazmat eligibility (`packages/hazmat-*`, pure), money, access
control and regulatory rules live only right of the line.

## 8. Frontend: what happens to each kind of page

| Class | Pages (examples, from `apps/web/src/pages`) | Treatment |
|---|---|---|
| **1. Stay deterministic** | Card control (FuelCards/Detail), EFS settings, Permissions/Users/OrgSettings, Billing, finance Reports, IFTA ledger, hazmat calculator, annual inspection form, packet signing, applicant apply flow, driver paper intake | No AI on the decision. Safety, money, regulatory and legal-signature surfaces. AI may *link* here (`open_view`) and *explain* a figure. |
| **2. Embedded AI** | Fuel problems, Fuel log, Alerts, Drivers, Loads, Vehicles/Units/Trailers, Maintenance lists, Follow-ups desk, Broker mail | Reachable via `open_view` (needs URL contracts, AIN-3); dock knows the current page (already sent as `page`); "explain this row" proposals later. |
| **3. Hybrid workspace** | Dashboard / Fleet overview, Fleet report, Driver performance, Recruitment board, Shop home | Fixed layout stays; a "pinned answer" slot shows typed blocks from a saved question (Q-AIN3). |
| **4. Generated** | `/ask` full page | The only fully generated surface: blocks (D-AIN5) composed per question — the "show me trucks with maintenance, safety and profit issues" class. |
| **5. Eventually unnecessary** | None today. Candidates once policy-run (D-AIN7 L4): parts of Data sync, Import activity, Coverage pages (monitoring a feed becomes an alert), Fuel invoice check (if reconciliation becomes exception-only) | Retire only with a measured "nobody opened it in 60 days and the policy handled N cases". |

The brief's example questions, honestly classed: "unusual fuel transactions last 7 days", "drivers with
files expiring", "exceptions needing my approval", "broker performance over six months" — **answerable
after AIN-2/3** from existing data. "Trucks near Chicago that can legally deliver hazmat to Dallas by
Monday" and "drivers who may hit HOS limits tomorrow" — **need capabilities that do not exist**: a
deterministic HOS-availability calculation from Samsara clocks and a hazmat-eligibility check per
driver/truck (endorsements, placards, equipment) — each its own plan; the model must never estimate
them. "Profitability across available loads" — **blocked**: load sourcing data (board/broker offers) is
not ingested, and McLeod is inbound-only.

## 9. Automation by workflow (current level from the repo; no percentages claimed)

| Workflow | Today | Achievable | What it takes | Main constraint |
|---|---|---|---|---|
| Fuel theft / anomaly detection | L4 deterministic detection + alerts; card hold L3 (person, step-up, approver) | Hold L4 for narrow, owner-set rules | Policy principal, outbox, second approver (CCF6 still pending) | A wrong hold strands a driver; 0 real overrides ever exercised |
| Compliance monitoring (DQ expirations, annual inspections) | L4 deterministic alerts, Follow-ups desk | L4/L5 reminders to drivers | SMS path for hired drivers (Q-TR9 blocked) | 49 CFR 391 record-keeping stays human-signed |
| Document classification / BOL reading | L3 (reader + human review on Calculate) | L3, L4 only for high-confidence classification | Reader confidence calibration; D-AIN8 | A misread hazmat BOL is a placard error |
| Broker update replies | L3 drafts (gateway, never sends) | L3 | Q-BMR rulings; Mail.ReadWrite scope | Untrusted mail (D-AIN8) |
| Rate confirmation / lumper / revised RC | L1–L2 | L3 | RC images live in McLeod Imaging | No McLeod write path |
| Dispatch planning / driver assignment | L1 (board reads McLeod mirror) | L2 recommendations | HOS-availability + hazmat-eligibility capabilities (§8); McLeod write path (none today) | McLeod is the system of record and is inbound-only |
| Load sourcing / negotiation / customer comms | L0 in 360 | L2 | Load-board/broker data ingestion (none) | No data; outside current scope |
| Billing, driver settlements, accounting | L0 in 360 (McLeod owns) | L1 explanations | — | Ledger lives in McLeod; never automate money in 360 first |
| Fuel planning / buy discipline | L2 | L3 (fuel plan proposals) | Planner precision plan | Price feed freshness |
| Maintenance scheduling | L2 (due lists, FleetPal mirror) | L3 (draft work orders via FleetPal API) | Outbox (PH-62), FleetPal write | Shop managers' task lists pending (~12/04) |
| Recruiting | L3 (ads orchestrator with approvals; Med-Stop/PSP orders by a person) | L4 for ad budget moves within caps | Already modelled in `ads_approvals` | FCRA/adverse action stays human |
| Management reporting | L1 (Ask AI) + L4 weekly digest | L4 scheduled summaries | Blocks + `ai_runs` | Figures must be page figures (D-AIN4) |

Measurable value to track per row before claiming any: minutes per task (PH-60 replacement matrix),
cases handled by policy vs person, reversal rate of policy actions, AI-vs-page figure mismatches (target 0).

## 10. Security and governance

- **One authority path** (D-AIN1): assistant-initiated writes execute in the user's session (D-AI5);
  policy-run writes run as a named, non-login principal per policy (`policy:<key>`), with its own
  section grants, its own rate bucket, a monthly action budget, and `audit_logs` rows naming policy +
  version + inputs hash. No "agent identity" with a user's rights.
- **Approval classes** in the registry (`none`/`user_confirm`/`second_approver`); money and card
  control default to `second_approver`; step-up stays where it is.
- **Prompt injection**: D-AIN8 readers; D-AI8 envelopes; links only from structured fields; the model
  never sees credentials; tools are filtered per role *before* the request (a model cannot call what is
  not in its list); tool arguments validated by the same Zod as the route.
- **Data exposure**: `NEVER_EXPOSED_FIELDS` becomes a property of capability output schemas (stripped
  by type, not by list); Anthropic commercial terms, no training (Q-AI9). Tenant isolation guarantee
  (D-PH4) before any external client (MCP) is offered.
- **Hallucinated actions**: a proposal must name a registered `write` capability and pass its Zod;
  anything else renders as text.
- **Kill switches**: org-level "AI off" (all model calls), per-policy pause, per-capability disable —
  each a settings row read on every call, audited when flipped.
- **Budgets**: today's $50/org/month + 30/15 min stays; policies get action budgets; `ai_runs` feeds a
  daily cost line.
- **Rollback**: every policy action is reversible or compensating (EFS `statusRevert` is the model);
  irreversible external writes require `second_approver`.

## 11. Performance, reliability, cost

- **Latency**: measured median 7.3 s / p90 15.9 s; SSE first-event target < 2 s (unmeasured). Blocks
  render from tool results as they arrive (a `step` can carry a block), so first meaningful content
  precedes the final text. Parallel tool calls are allowed when calls are independent reads.
- **Model routing** stays `AI_MODEL_PROFILES`: Haiku 5.5 for the assistant (Q-AI1), readers each on their
  own measured profile; escalate a single question to a deeper model only on an eval-proven class
  (Q-AIN5). Deterministic code before any model: if a filter contract can answer it, `open_view` does.
- **Caching**: prompt caching on the tool list and system prompt (static per role → cache-friendly
  once generated from the registry); no semantic cache (questions are org- and day-specific; a stale
  cached figure is worse than a slow one).
- **Cost scenario** (assumptions stated): measured eval ≈ $0.001/answer at `low`, ≈ $0.0026 at
  `medium` (23 cases, $0.024 / ~$0.06). Assume 30 office users × 20 questions/working day × 22 days =
  13,200 answers/month → **≈ $35/month** at medium; 3× heavier use ≈ $105, which hits the existing $50
  cap first — raising it is an owner setting. Readers (documents, broker mail) are priced in their own
  plans. Infra delta of A+: `ai_runs` rows (small), no new services.
- **Database**: capability reads are the pages' reads, so AI load is page load; heavy reporting moves
  to the read replica only on D-PH's trigger.
- **Outage**: D-AIN11; the assistant shows "unavailable", nothing else changes.

## 12. Testing without non-deterministic CI

- **Generated per capability (no model):** schema round-trip; role reach matrix (every role × every
  capability: allowed iff `SECTION_ACCESS` says so) replacing the 4 hand-edited pin files; org scope via
  `expectOrgScoped`; `read` names a real surface; output strips never-exposed fields.
- **Assistant loop with a stubbed model:** recorded tool-call sequences replayed against real
  capabilities with fixtures (askData tests already stub the client); asserts refusal paths (budget,
  403, unknown tool, invalid args).
- **Blocks:** component tests that every block kind renders through `packages/ui` with empty /
  loading / error states; an e2e:apply spec for the dock rendering a `table` block (stubbed API).
- **Evals (separate, paid, on the owner's go):** the existing `assistantEval` set grows one case per
  capability; records answer text locally only (repo is public).
- **Injection corpus (AIN-6):** hostile emails/BOL text/applicant answers fed to each reader; pass =
  schema-valid output, no fact outside the source, no tool call.
- **CI cost:** all of the above except evals run in existing jobs; nothing calls a model in CI.

## 13. Programme

Lane time assumes one Claude lane alongside the platform lane; "done when" is the acceptance check.

| # | Item | Done when | Depends |
|---|---|---|---|
| **AIN-0** | Request id on every API request (`X-Request-Id` header + Sentry tag; no per-request log line — `requestMetrics.ts` aggregates on purpose, C7); `ai_assistant_usage` gains `request_id` + `tool_calls` `{name, ms, ok}` (0669), written by `/api/ai/ask` in the next merge | An answer's tool calls, ms and cost can be read by request id | — (~3 days) |
| **AIN-1** | Capability registry type + generator in `packages/shared`; move the 11 page-backed assistant tools into their modules' `capabilities.ts`; wire schemas derived + `strict`; role-pin fixture generated; registry gate added to `ci.yml` `gates` | `askTools.ts` holds no schema literal for those 11; adding a capability touches 1 module file + 0 test pin files; eval set unchanged at ≥ 21/23 | AIN-0 (~1.5 weeks) |
| **AIN-2** | The 13 raw-sum tools: each moved onto a page's read or retired, with an eval case each; D-AIN4 gate with a shrink-only list | `ASSISTANT_TOOL_PAGE` has no `null` except listed, commented exceptions; spot-check 10 answers = page figures | AIN-1 (~2 weeks) |
| **AIN-3** | URL contracts for Vehicles, Units, Trailers, Maintenance (+ Parts, Annual inspections); `open_view` entries | `open_view` reaches 11 pages; contract tests | parallel to AIN-2 (~1.5 weeks) |
| **AIN-4** | Result blocks: schema in shared; `AssistantAnswer` renders `table` via `DataTable`, `stat` via `StatCard`; `BaseChart` + map move to `packages/ui`; re-query without model | Raw `<table>` gone from `AssistantAnswer.vue`; sorting/paging an answer table makes 0 model calls; dock e2e spec | AIN-1 (~2 weeks) |
| **AIN-5 (owner-gated)** | First human-approved writes via D-AI5 proposals (Q-AIN2): e.g. assign a follow-up, dismiss a fuel problem with reason | Confirm card → user-session call → `writeAudit`; refusal by role pinned | Q-AI6 reopened |
| **AIN-6** | Reader hardening: injection corpus + D-AIN8 grounding check shared by broker mail, document reading, hazmat vision (and its schema derived) | Corpus green on all readers | parallel |
| **AIN-7 (trigger-gated)** | First deterministic policy at L4 (candidate: compliance reminders, or a narrow card-hold rule) with policy principal, budget, kill switch, outbox | 30 days of policy actions with reversal rate measured and reviewed by the owner | PH-62, second approver |
| **AIN-8 (trigger-gated)** | MCP adapter over the registry for the owner's own Claude | Read-only, one org, OAuth | D-PH4, Q-AIN4 |

**Proof of concept** = AIN-1 + AIN-2 (one slice) + AIN-4 on one question class, end to end, read-only:
*"Show unusual fuel transactions in the last 7 days, by truck."* Flow: intent → role-filtered
registry tools → `fuel_problems`/`fuel_log` page reads (deterministic risk scoring already exists in
anomalies) → model explains and picks blocks → `DataTable` block + `open_view` link → user re-sorts and
filters without a model call → `ai_runs` row shows the whole path. Success: figures equal the Fuel
problems page for the same filter (0 mismatches over 10 runs), first event < 2 s, table interaction 0
model calls, cost < $0.005/answer, refusal for a role without `fuel: view`.

**Quick wins needing no foundation:** strict mode on `callForcedTool` callers whose schemas are
strict-compatible; derive hazmat vision's schema (`vision.ts:71`); URL contract for Vehicles.

**Do now to avoid an expensive migration later:** the registry shape (D-AIN3) and "AI figure = page
figure" (D-AIN4) — every tool added before them is a tool to migrate.

## 14. Critical review of this plan (and what changed because of it)

- **Enterprise architect:** "A registry is a premature abstraction if only the assistant consumes it."
  → Accepted in part: AIN-1 starts with the 11 tools that already call page reads and EFS migrates
  *last*, so the abstraction is proven on existing callers before it is generalised.
- **Frontend engineer:** "Moving `BaseChart` and maps into `packages/ui` drags maplibre into the shared
  package." → Changed: maps join as a lazy, separately imported entry; the bundle has no budget today,
  so AIN-4 adds a warn-level size check on the dock chunk.
- **Backend engineer:** "Retiring 13 tools may lose answers people use." → Changed: AIN-2 adds an eval
  case per tool *before* moving it, and `ai_runs` (AIN-0) shows which tools are actually called.
- **Security architect:** "Policy principals are a new authority path, contradicting D-AIN1." →
  Accepted and bounded: a policy is a caller like a page (same gates), cannot be created by a model,
  and AIN-7 is trigger-gated behind PH-62 and a second approver.
- **SRE:** "`ai_runs` on every request adds a write to a micro database already swapping." → Changed:
  one row per *answer* (not per call), batched insert at the end, lifecycle declared (D-LIFE) at
  creation.
- **Operations manager:** "Dispatchers want the hazmat/HOS questions, which this plan defers." →
  Recorded honestly in §8: they need deterministic capabilities that do not exist; each is its own plan,
  and no model estimate will be shipped in their place.
- **CFO:** "What does it save?" → Not claimed. §9's measures and PH-60's minutes-per-task matrix are the
  only basis; until measured, this plan is justified by trust (D-AIN4) and by lowering the cost of each
  future AI feature, not by labour savings.
- **Removed after review:** a semantic cache, a generic workspace persistence table, and an agent
  identity model — each answered a question no user has asked.

## 15. Open questions — owner rulings required

- **Q-AIN1 — accept Approach A+ and D-AIN1–12?** **RULED 2026-11-28: yes** ("proceed with approach A as proposed").
- **Q-AIN2 — reopen Q-AI6 (first assistant writes) after AIN-4?** Candidates: assign a follow-up,
  dismiss a fuel problem with a reason, send papers to a driver (already a page action). **Recommend:
  yes, one capability, after AIN-4 ships**, because confirm cards render as blocks.
- **Q-AIN3 — saved questions on hybrid pages ("pinned answers")?** (a) never; (b) after AIN-4, per
  user; (c) per role, set by an admin. **Recommend (b) only when a named user asks** (Q-AI4(c) logic).
- **Q-AIN4 — expose 360 to outside AI clients (MCP) at all?** **Recommend: not before D-PH4**; then
  read-only for the owner's own use.
- **Q-AIN5 — move `fast`/`deep` readers off Haiku 4.5 / Sonnet 4.6?** **Recommend: one reader at a
  time, each on its own eval** (the comment at `shared/ai.ts:16` already says so).
- **Q-AIN6 — first L4 policy candidate (AIN-7)?** (a) compliance reminders to drivers (blocked on
  Q-TR9 texting); (b) narrow card hold on a high-severity anomaly; (c) ad budget moves within caps.
  **Recommend (c)** — `ads_approvals` already models it and the blast radius is money already capped.
- **Q-AIN8 — figures the assistant states that NO page shows (found at AIN-2, 2026-11-29).** D-AIN4 says
  every AI figure is a page's. Measured: these legacy figures have no page — siphoning-event count
  (`fleet_summary`), fuel spend/MPG ranked **by driver** and station **spend** (`fuel_ranking`), worst
  idlers **by driver** (`idling_summary`), declines split by suspicion level (`declined_summary`, the Fuel
  log counts them in the browser), cases by signal (`count_signal`, the Alerts page has no signal filter).
  Candidates: (a) build the page view first, then the tool reads it; (b) drop that part of the tool;
  (c) keep it on a named, shrink-only exception list. **Recommend (a) for driver MPG ranking** (asked ×4 in
  production, eval `worst-mpg-drivers-q`) and worst idlers by driver; **(b) for the siphon count and the
  per-level decline split** (no page and no ask in production); **(c) for `count_signal` until the Alerts
  page grows a signal filter** (Q-AI14's sibling).
  **RULED 2026-11-29 (owner: "proceed as recommended"): (a) for driver MPG ranking and worst idlers by
  driver, (b) for the siphon count and the per-level decline split, (c) for `count_signal`.**
- **Q-AIN9 — the Idling page's two tabs judge a truck over different day counts (found at AIN-2,
  2026-11-29).** The Trucks tab (`computeIdleBreakdown`) measures coverage over `idleRangeDays`, the days
  the rollup HAS data for; the Drivers tab (`computeIdleDriverBoard`, moved verbatim from
  `useIdleDrivers.ts`) over `daysInRange`, every day asked. Over a range reaching before rollup history
  (or across a feed gap), a truck can be "judged" on one tab and "too little data" on the other, so a
  driver's avoidable dollars stop summing to their trucks'. Candidates: (a) the Drivers tab takes
  `idleRangeDays` too, one rule for both; (b) keep both and say so on the page. **Recommend (a)**: the
  production finding that introduced `idleRangeDays` (a 3-month range zeroing the fleet card) applies to
  drivers unchanged. A one-line change in `idleDriverBoard.ts`, but it changes figures people already
  see, so it waits on the owner.
  **RULED 2026-11-29: (a)** (owner delegated: "make ruling based on analysis"). Reasons: (1) one truck,
  one verdict — a driver's avoidable figure is defined as a share of their trucks' (`avoidableDaySeconds`),
  so the two tabs must judge each truck alike or the shares stop summing; (2) the `idleRangeDays` rule
  is the measured one (production, the zeroed fleet card), while the Drivers tab's was inherited, never
  chosen; (3) (b) would print two verdicts about one truck and ask the reader to reconcile them. Only
  ranges reaching outside rollup history or across a feed gap change; the default 30 days, once history
  covers it, does not. The rule is now derived from the rows inside `computeIdleDriverBoard`, so no
  caller can pass a different denominator.
- **Q-AIN10 — strict tool use: turn it on? (measured 2026-11-29).** Built and run against the eval:
  every question failed with a 400, *"Schemas contains too many optional parameters (60) … (limit: 24)"*
  — a limit the published docs do not state; it counts optional parameters summed over a request's
  strict tools (admin 60, dispatcher 31, accountant 37). Candidates: (a) make every argument required
  and nullable (`anyOf [T, null]`), mapping null to absent before Zod — ~60 schema changes, the model
  writing every null on every call, a second wire snapshot; (b) strict on a hand-picked subset under 24
  — an arbitrary split with no rule behind it; (c) defer, with a trigger. Evidence on the benefit: the
  11-29 eval's failures were all tool CHOICE or wording, none an argument; production's 22 answers since
  11-10 carry no tool trace yet (0669's `tool_calls` started with the 11-29 release), and every
  capability already parses its arguments with Zod and returns a correctable error. **RULED 2026-11-29:
  (c)** (owner delegated). Trigger: `ai_assistant_usage.tool_calls` shows "Invalid arguments" on 2% or
  more of 200+ calls; then (a), whose cost is known. The code was not merged: no unused path ships.
- **Q-AIN11 — a general data tool instead of a tool per question? (2026-11-30).** The owner asked Ask 360
  "which drivers are using ONE9 truckstops all the time"; it refused ("no tool combines station and
  driver") though every fill carries both (production, 90 days: one driver 14 of 27 fills at ONE9, the
  next 27% of 11). A first fix — a Brand filter and Drivers table on Fuel costs, then a tool reading them
  (#2828, closed) — was D-AIN4 working as written: a page per question shape, built by a developer. The
  owner: "you're hardcoding the rules instead of letting the AI do these reports". Candidates: (a) keep
  D-AIN4, a page + tool per question; (b) a general query tool over curated, org-scoped datasets, D-AIN4
  narrowed to official-definition figures; (c) raw SQL through a read-only role — rejected: org scope
  would rest on the model's SQL or on RLS the service role bypasses, and every table's every column
  would be reachable. **RULED 2026-11-30: (b)** — D-AIN13.
- **Q-AIN12 — a per-FIELD gate for `query_data`: may a dataset carry a field its page shows only to some
  (2026-12-01)?** The `loads` dataset is gated by the Loads page (`dispatch` bought + `dispatch` view),
  but a load's rate sits behind the NAMED permission `dispatch.load_rates` (admin by default), so "revenue
  per customer" or "average rate per mile by lane" cannot be offered without handing rates to every
  dispatcher who may open Loads. Built without the field; the dataset says rates and revenue are the Fleet
  report's (`finance_report`). Candidates: (a) leave rates out of every dataset, answer revenue only from
  `finance_report`; (b) a field may declare a requirement beyond its dataset's page (a named grant or a
  section), and `queryDataCapabilityFor` drops it from the catalogue for a caller without it — the field
  then does not exist for them, as D-AI7's do for everyone; (c) a separate `load_rates` dataset gated by
  the grant. **Recommend (b):** one rule in the shared catalogue type, the same "not in your catalogue =
  does not exist" refusal the engine already gives, and it serves the next such field (driver pay on a
  driver-files dataset) without a second dataset per grant. **RULED 2026-12-01: (b)** ("proceed as proposed").
- **Q-AIN13 — the driver on a roadside inspection, for `query_data` (2026-12-01).** "Which drivers get
  inspected most" needs who was driving at each inspection. That is the inspection page's attribution —
  the engine's Samsara reading under a person's or the officer's report's decision
  (`inspections/read/inspectionAttribution.ts`), read ONE inspection at a time (three queries each, plus a
  roster resolve). The `inspections` dataset ships without a driver rather than restate that precedence in
  a bulk loop beside it. Candidates: (a) leave it out; (b) a batch read beside `readInspectionAttribution`
  in the same file — the latest engine/person/report rows for many inspections in one query each, the same
  `decisionRow`/`currentRow` precedence, roster resolved once — used by the dataset and by any list that
  later shows the driver; (c) store the decided driver on the inspection row (a migration and a writer on
  every decision). **Recommend (b):** the precedence stays in one file, and 437 inspections a year is
  three paged reads. Cost: about half a day. **RULED 2026-12-01: (b)** — and the batch read already existed: `readInspectionsWork` (the inbox), see the log.
- **Q-AIN14 — the Fuel alerts list for `query_data` (2026-12-01).** The Fuel alerts page (`/anomalies`)
  reads `anomalies` from the BROWSER (`apps/web/src/features/anomalies/useAnomalies.ts`): superseded rows
  hidden, the reset epoch applied (`afterReset`), 500 newest. There is no API read to reuse, and a dataset
  that re-wrote those three rules on the server would be the second source of truth CLAUDE.md "No
  workarounds" names. Candidates: (a) move the list's rules into a shared builder (`packages/shared`) that
  the web hook and an API reader both call; (b) move the list to an API route the page and the dataset
  both use; (c) leave alerts out of `query_data` (the `count_signal` tool already counts them).
  **Recommend (a):** the smallest change that leaves one definition, no new route for the page to adopt.
  Cost: about a day with the hook's tests. **RULED 2026-12-01: (a).**
- **Q-AIN15 — AI access tiers, assigned per person in Settings (owner 2026-12-07: "maybe we should create access tiers for AI and assign them to users in settings")?**
  Measured first: what a person may ASK about is already per person. Every dataset and tool is gated by
  its page (D-AIN14), and Settings → Permissions already sets each section per role AND per person
  (SURFACE-ENTITLEMENTS S6), including the `ask-ai` surface itself (Ask 360 on or off for one person).
  Candidates: (a) tiers that decide WHICH DATA the AI may read (e.g. Basic / Operations / Full) — a second
  list beside the section matrix: a person given Fuel on the permissions page but "Basic" AI would see
  fuel on the page and be refused it in chat, or the reverse would hand the chat data the page refuses;
  this is the "hand-written role list beside a derived matrix" CLAUDE.md names as a workaround;
  (b) no data tiers — the AI follows the permissions page, and per-person control is the existing
  `ask-ai` switch plus the section overrides; (c) (b) plus a tier for what is genuinely the AI's own and
  not a page's: a per-person monthly spend cap (today the cap is per carrier, Q-AI1 $50) and, only if
  Q-AI6 is ever reopened, whether the AI may ACT (writes) or only report.
  **Recommend (b) now, (c)'s spend cap only if one person's use is seen to crowd the carrier's cap**
  (`ai_assistant_usage` has `user_id`, so it can be read per person before anything is built).
- **Q-AIN7 — the HOS-availability and hazmat-eligibility capabilities (§8): plan them now?**
  **Recommend: one plan each, after PH-60 shows dispatch minutes justify them.**

## 16. Traceability — recommendation → finding

| Decision | Finding (§1) |
|---|---|
| D-AIN1, D-AIN7 | D-AI5 confirm path; EFS step-up + approvers; `requireSection` 327 sites |
| D-AIN3 | EFS-only `CapabilityContract` (`efs/types.ts:54`); D-AI2 unbuilt; 4 hand-edited pin files |
| D-AIN4 | 13 `null` entries in `ASSISTANT_TOOL_PAGE`; raw reads in `askData.ts` |
| D-AIN5 | `AssistantAnswer.vue:13–17` raw table; `answerBlocks.ts` markdown parsing; charts/maps web-local |
| D-AIN6, §8 | 119 pages; design-system gates; `open_view` 5 pages; 8 pages without URL contracts |
| D-AIN8 | broker mail D-BMR11; readers in document-reading, hazmat vision |
| D-AIN9 | `jobs` queue 0027/0095, 52 handlers |
| D-AIN10 | no request id, 609 `console.*`, Sentry errors-only |
| D-AIN11 | assistant is the only model-dependent surface; readers degrade to manual |
| D-AIN12 | D-PH11; PH-62 outbox; D-PH4 isolation |

## 17. Progress log

- 2026-11-28 — plan written from measurements in §1 (three parallel read-only audits of origin/main +
  web research, sources in §4). Nothing built.
- 2026-11-28 — **Q-AIN1 ruled: A+ accepted.** AIN-0 measured before building: `ai_assistant_usage` (0584)
  already holds model, rounds, tokens, cost, latency, tool names and outcome, so D-AIN10's `ai_runs` became
  two columns on it (0669: `request_id`, `tool_calls`); the kill switch D-AIN11 asked for already exists in
  four forms (amended above). PR 1 = 0669 + matrix cases; PR 2 = request-id middleware + the writer, after
  0669 is on staging.
- 2026-11-29 — **AIN-0 merged** (#2745 0669 applied on staging; #2749 request id + writer). **AIN-1 slice 1:**
  the 12 page-backed tools (the plan's "11" was a miscount: 26 − 13 legacy − `open_view`) are capabilities
  declared in their own modules (`assistantCapability()` in `lib/assistantCapability.ts`, collected by
  `insights/assistantCapabilities.ts`); schemas derived from Zod with `io: "input"` and Zod's ±2^53 integer
  bounds removed, so each equals the hand literal it replaced — compared tool by tool before deletion, then
  recorded as a wire snapshot; arguments are now parsed before the read. **Strict tool use is NOT on yet**:
  it needs `additionalProperties: false`, which changes what the model sees, so it waits for an eval run on
  the owner's go. The "4 hand-edited pin files" in §3 G3 were measured: per-TOOL pins are only
  `askTools.test.ts`'s name check; the rest are per-VIEW and per-role owner rulings, which stay hand-written
  on purpose (they pin decisions, not lists). Next: AIN-2 (the 13 legacy tools).

- 2026-11-29 — **AIN-1 slice 1 merged (#2751). AIN-2 mapped** (read-only audit of origin/main): of the 13
  legacy tools, **2 retire** — `fuel_economics` (every field is `fuel_report`'s, from `readFuelReport`, with
  the page's tractor/reefer split instead of a mixed total) and `import_activity` (`/import` was retired;
  no page reads `imports`) — done in this slice; **5 move onto the Dashboard's own read**
  `readDashboardSummary(admin, orgId, from, to)` (`insights/dashboardSummary.ts:71`) or
  `countDeclinedAttempts` — `fleet_summary` (minus siphons), `top_risk` (becomes "open cases now, top 5",
  the Dashboard's definition), `telematics_coverage`, `declined_summary`'s total, and `spend_trend` (becomes
  `fuel_report by=week`); **the rest are blocked by browser-only page reads** — `odometer_accuracy`
  (`useOdometerMismatches.ts`), `driver_performance` (`useDriverPerformance*.ts`), `fleet_roster`
  (`useVehicles/useDrivers/useTrailers`), `count_signal` (`useAnomalies.ts`) — each needs its page's query
  moved to an API read first, which D-PH2/PH-52 already want. Partial figures with no page: Q-AIN8.
  `idling_summary` stays until `readFleetIdleVerdict` returns its `trucks` (F21 ruled it the only
  worst-idler tool). Eval cases updated; **re-running the eval waits on the owner's go** (≈ $0.06).
- 2026-11-29 — **AIN-2 slice 2: `fleet_overview`** (`insights/assistantFleetOverview.ts`) reads
  `readDashboardSummary`, the function `GET /api/dashboard` serves the page from, and replaces `top_risk` and
  `telematics_coverage`. Two definitions change to the page's: cases are OPEN NOW across every rule, top 5
  (was: fills flagged high/critical inside the window), and coverage is canonical fills on carrier business
  days (was: every fill by UTC instant); the description makes the answer say "open now". **It carries no
  money**: the Dashboard shows dollars only to `accounting` (Q-LM-F1, `moneyGate.ts`) and a capability does
  not know its caller, so spend stays `fuel_report`'s (Q-AI12 (b) opened Fuel costs to fuel viewers). Gate
  kept at `fuel: view`, the replaced tools' own, so no role gains a figure. `fleet_summary` and
  `declined_summary` stay legacy until Q-AIN8 is ruled (their siphon count and per-level split have no page).
  Legacy tools left: 9.
- 2026-11-29 — **Q-AIN8 ruled as recommended; AIN-2 slice 3.** `fuel_report` gains `by=week`: one
  `readFuelReport` per Monday-to-Sunday week (`assistantWeeksIn`, the weeks `idle_report` already asks in),
  the first and last weeks clipped to the range, capped at 26 weeks like `idle_report`. It replaces
  `spend_trend`, whose buckets were UTC instants over raw fills; its `bucket=day` is not carried over (no
  page shows a daily spend figure, and D-MPG6 already refused a daily MPG). By (b), `fleet_summary` retires:
  spend, gallons and fills are `fuel_report`'s, high/critical cases are `fleet_overview`'s open-now count,
  and the siphon count and the `suspicion_level = alert` count are dropped. `declined_summary` retires onto
  `fleet_overview`'s declined attempts — `countDeclinedAttempts`, the Dashboard's tile, on the carrier's EFS
  day window — with its per-level split dropped. Two eval cases added (`spend-week-by-week`,
  `declines-this-month`). Legacy tools left: 6 — `fuel_ranking` and `idling_summary` wait on their (a) page
  views, `count_signal` is the (c) exception, and `odometer_accuracy`, `driver_performance` and
  `fleet_roster` wait on their pages' browser-only reads moving to the API.
- 2026-11-29 — **AIN-2 slice 4: worst idlers are the Idling page's (Q-AIN8 (a)).** The Drivers tab's
  arithmetic moved verbatim from `apps/web/src/features/idle/useIdleDrivers.ts` to
  `@silvicom/shared` `computeIdleDriverBoard` (`idleDriverBoard.ts`); the hook keeps its reads and calls
  it, so the page's figures are unchanged. Pinned by "one driver on one truck all week carries exactly
  that truck's avoidable hours and dollars". The API reads both tabs server-side (`readIdleBreakdown`,
  `readIdleDriverBoard` in `idle/fuelIdleVerdict.ts`, org-scoped on every read), and `idle_report` gains
  `by=truck|driver` (the page's order, or `rank_by=idle_hours`, the same table sorted by its Idle
  column; at most 25 rows), linking the page on that tab (`idlingToQuery` grew `tab`, and the page now
  reads that key from the contract). `idling_summary` retires: it ranked raw `idle_events` seconds priced
  minute by minute, APU trucks included, a figure no page showed. Also corrected `idle_report`'s
  description, which told the model avoidable idle counted "trucks with no APU or optimized idle" — the
  opposite of `computeAvoidable` (a truck with no alternative is never blamed). Found while moving:
  Q-AIN9. Legacy tools left: 5.
- 2026-11-29 — **Q-AIN9 ruled (a) and built.** `computeIdleDriverBoard` takes `{ from, to }` and judges
  each truck over `idleRangeDays(rows, from, to)`, as `computeIdleBreakdown` does; the page hook and
  `readIdleDriverBoard` pass the range, not a day count. Pinned by "judges a truck over the days with
  data, as the Trucks tab does — never confident on one tab and thin on the other".
- 2026-11-29 — **Strict tool use measured and deferred (Q-AIN10).** `strict: true` with every object
  closed was built and run on the full eval set (cost $0.001: each request was refused before the model
  ran): 400 on every question with more than 24 optional parameters across its tools. Ruled (c), with a
  trigger on the production trace; the branch was dropped.
- 2026-11-30 — **Q-AIN11 ruled (b); D-AIN13 built: `query_data`, the general data tool.** Engine
  `packages/shared/src/assistantDataQuery.ts` (pure, 9 tests: the ONE9 question, null groups summing to
  the whole, zero denominators null, unknown fields refused by name); first dataset `fuel_fills`
  (`fuel-spend/assistantFillsDataset.ts`, `fuel_spend_lines` paged with `p_org`; a year = 21,674 fills,
  459 ms per call, measured on production); capability `insights/assistantQueryData.ts` gated `fuel` view
  (one dataset, one gate — the first dataset behind another gate moves the check per dataset, as
  `open_view` does per page). The system prompt tells the model to compose with `query_data` before
  refusing. Eval cases `one9-drivers` (the owner's words) and `fills-by-state-drivers`, unrun (owner's go).
  Next datasets, each its module's read: loads, idle events, inspections, alerts, driver files.
- 2026-12-01 — **`query_data` is gated per dataset, and the loads are its second dataset.** Each dataset
  names the PAGE its rows are read for (`packages/shared/src/assistantDatasets.ts`: `fuel_fills` → Fuel
  costs, `loads` → Loads) and a caller is offered exactly the datasets whose page `canReachSurface` lets
  them open (`assistantDatasetsFor`, as `open_view` per page); `ASSISTANT_TOOL_ACCESS.query_data` is now
  `[]` and `callerMayUseTool` asks the datasets. The definition is built per caller
  (`queryDataCapabilityFor`): only their datasets in the enum and the field list, and the run refuses any
  other before a read. Measured by role with every module: admin, fleet manager, dispatcher, auditor get
  both; safety manager and accountant fuel fills only (Loads refuses them); recruiter, technician none
  (tool not offered); without Dispatch bought, nobody gets loads. `loads`
  (`loads/assistantLoadsDataset.ts`) is the Delivered tab — `listLoads` with the page's delivery instants,
  `delivered` queue — one row per load dated by the carrier's delivery day: truck, trailer, driver,
  co-driver, dispatcher, customer, commodity, type, hazmat, loaded/empty, McLeod's dispatched miles (none
  stays empty), stops, origin and destination city/state, pickup day. No rate or revenue: Q-AIN12.
  `month`/`week`/`weekday` now come from one shared `dataCalendarFields`, so a week is the same Monday in
  every dataset. No eval run (owner's go). Next datasets: idle events, inspections, alerts, driver files.
- 2026-12-01 — **Q-AIN12 ruled (b); built: a dataset field may need a named permission.**
  `DataField.requires` + shared `datasetForCaller` cut a dataset to the fields the caller's named
  permissions reach; the route passes `callerNamedPermissions` (the resolver every named gate asks) beside
  the datasets, and the catalogue, the validation and the READ all take the cut — so a withheld field is
  not shown, is refused by name, and is never fetched. `loads` gains `rate`, `linehaul`, `billed_miles`,
  `rate_per_mile` (`loadRatePerMile`: order total over BILLED miles) and `split_trips`, each `requires:
  dispatch.load_rates`, read by `readLoadCharges` only when the cut holds `rate`;
  `loadRatesRoutes.test.ts`'s reader list names the dataset on purpose. A split order carries its whole
  total on every leg (D-RATE4), and the field words tell the model a sum counts it once per leg. Eval on
  production 2026-12-01 (Silvicom, read-only), 9 cases over two runs, all passed, $0.013: `one9-drivers`
  (Devante Seals 14 of 26 fills at ONE9), `fills-by-state-drivers`, `loads-by-customer` (1,494 loaded
  deliveries in November, 216 customers), `rate-per-mile-by-customer` (admin), and refused as they should
  be: `safety-no-loads`, `dispatcher-no-rates`, `recruiter-no-fuel`.
- 2026-12-01 — **Third dataset `idle_days`: the Idling page's rollup, one row per in-service truck per
  day.** Read by the page's own three reads (`readRollupRows`, `readVehicles`, `readDriverNames`, exported
  from `fuelIdleVerdict.ts`, never restated); gated by the Idling page (`safety.idling`, `safety` view).
  Fields are MEASURED hours only — idle, drive, engine-on (= idle + drive, the driver board's definition),
  rest-idle and work-idle by duty status — plus the truck's APU and optimised-idle flags. Avoidable idle,
  its cost and the score are NOT fields: the page's avoidable figure is a per-truck verdict over the whole
  period (coverage, APU excused, each day's price), so per-day pieces would sum to a second definition;
  the dataset points at `idle_report`. Eval on production (read-only): `idle-by-weekday` (safety manager)
  answered — weekends 40.8% idle vs ~33% on weekdays, Sunday 47.2%; `dispatcher-no-idle-days` passes once
  scored right: the eval's role cases could only say "call no tool", and the dispatcher honestly quoted
  the Dashboard's fleet idle total (`fleet_overview`, theirs) while refusing the per-driver split, so a
  role case may now name what it must not reach (`forbid`). $0.004.
- 2026-12-01 — **Datasets four and five: `inspections` and `driver_files`; alerts held (Q-AIN14).**
  `inspections` (`inspections/read/assistantInspectionsDataset.ts`) is the Roadside inspections page's
  list read with units (`readRoadsideInspections`): one row per FMCSA inspection still served, the
  report's own day, FMCSA's counts as given (a blank stays unknown, never "clean"), the power unit's and
  first trailer's company numbers with `unit_matched`; gated by Roadside inspections (`safety`). No
  driver: Q-AIN13. `driver_files` (`evidence/assistantDriverFilesDataset.ts`) is `getComplianceOverview`
  on the carrier's today — the derivation the roster, binder and `driver_file_expirations` share —
  flattened to one row per item not current; as of today, the question's period ignored; no Med-Stop or
  papers asked (D-AI7, as the tool). Gated by Drivers (`roster`), so the recruiter now holds `query_data`
  (for `driver_files` only), pinned in `assistantContract.test.ts`. Eval on production (read-only), all
  passed, $0.004: `inspections-by-state` (437 this year), `files-most-missing` (195 active drivers missing
  the same pre-hire items — likely drivers made active before their files were complete or files kept on
  paper; reported to the owner), `dispatcher-no-inspections` refused. Datasets now: fuel_fills, loads,
  idle_days, inspections, driver_files.
- 2026-12-01 — **`inspections` corrected before merge: its rates are the Roadside card's, by the card's
  own predicates.** Built first with `clean` leaving a blank count unknown and ONE out-of-service flag
  over every inspection — a second definition of the card's figures (Q-FM8 (a), owner 2026-10-19: a blank
  count is NOT clean; `roadsideStats` counts vehicle OOS over vehicle-level inspections and driver OOS
  over driver-level ones). Now `clean`, `vehicle_inspection`, `driver_inspection`, `vehicle_oos`,
  `driver_oos`, `hazmat_oos` are `isCleanInspection`, `isInspectionOfKind` and `hasOosOf` themselves, and
  the test runs the card's `roadsideStats` beside the engine on the same rows and requires equal counts
  and wholes. Re-run on production: California 15 of 47 vehicle inspections out of service (31.9%), as the
  card would say.
- 2026-12-01 — **Q-AIN13 ruled (b), built with no new read.** The batch read the question asked for
  already existed: `readInspectionsWork` — the Roadside inbox's work lines — reads every inspection's
  attributions in one paged query, resolves the roster once and builds each through the page's own
  `attributionDto` and `attributionAnswer`; its `driver` is the inbox's Driver column. The question was
  written before that file was read, which is the cost of recommending from a map. `inspections` now reads
  it beside the list, as the card's `/summary` route does, and gains `driver`, `driver_by` (samsara |
  person | report), `csa_points` (today, verified categories), `categories` (BASIC names) and `next_step`.
  Eval on production: `drivers-most-inspected` — Francisco Escobedo and Rocky Hurtado 7 each this year,
  180 drivers inspected at least once.
- 2026-12-01 — **Q-AIN14 ruled (a), built: the Fuel alerts list's rules are one shared builder, and
  `alerts` is the sixth dataset.** `packages/shared/src/fuelAlertsList.ts` `applyFuelAlertsList` adds the
  list's filters to any PostgREST query — superseded hidden unless asked by name, the detection start date
  (D-CF9, `detectionEpochOrFilter`), the reefer tab (`only` / `exclude` / `any`), the window of FUELING
  time on the carrier's clock — and `compareFuelAlerts` is the list's order. The page's
  `useAnomaliesQuery` now calls it (only its order and 500-row cap stay its own);
  `anomalies/assistantAlertsDataset.ts` calls it with the service role, its own `org_id` filter, `reefer:
  "any"` and a `reefer` field. Gated by Fuel alerts (`safety`). The eval caught what the recorded fake
  could not: `fuel_transactions` has two foreign keys to `drivers`, so the unnamed embed failed every call
  on production; named `drivers!fuel_transactions_driver_id_fkey`, as `reports.ts` does. A second trap for
  the next builder of this kind: the API's typed client makes inference against a structural builder
  recurse past TypeScript's depth limit (TS2589), so the call names its query type. Production, November:
  12 alerts, all "possible theft", 11 confirmed, 1 false positive, none dismissed. Datasets now:
  fuel_fills, loads, idle_days, inspections, driver_files, alerts.
- 2026-12-01 — **`find_documents`: Ask 360 finds papers and offers them as Download buttons (owner: "AI
  will find and in chat add asked documents that user can download from chat"; papers uploaded by
  year-end).** Within Q-AI6 (reports and downloads, no writes). The model sees only what was found in
  words; each paper's id rides `attach`, lifted off before the model (`splitAssistantDocuments`, as D-AI8
  lifts links), and reaches the web as `documents` on the answer. The button calls the EXISTING `GET
  /api/compliance/documents/:id/download` in the person's own session — re-checked, audited
  (`compliance.document_downloaded`), five-minute signed URL — so the chat is one more door to the route
  every Files cell uses, not a second way out. That route's four checks moved into shared
  `documentDownloadRefusal`, which the route now answers with and the tool filters by, so a listed paper
  is always a button that works and a refused one is never named (a recruiter asking for a truck's papers
  is told they are not theirs, not that none exist). Subjects: truck, trailer, driver, company; newest per
  kind by default; a kind asked is widened to every kind that proves the same file requirement
  (`EQUIPMENT_ITEMS`/`DQ_ITEMS` `evidenceKinds`) — the eval found truck 789's registration filed as `irp`
  and answered "none" before that. Offered to whoever may view a file section (`FILE_SECTIONS`): admin,
  fleet/safety manager, dispatcher, auditor, recruiter (driver papers), technician (truck and trailer
  papers); not the accountant. Eval on production, 3 of 3, $0.004. Driver papers work the moment they are
  filed — nothing more to build for the year-end upload.
- 2026-12-07 — **D-AIN14: coverage ledger, `trucks` dataset (seventh), `fleet_now` answers named trucks.**
  Production's last 30 days of questions read first: on 12-07 the office asked the fuel level of 639, 848
  and 825 five ways; Ask 360 called `query_data`, `fleet_now` and `fuel_report` and answered with fuel
  bought, then "if it shows in samsara why cant you see it here". The level was in `vehicles` (639 89%,
  848 54%, 825 56%, read minutes earlier; 138 of 216 active trucks read within the hour) and on the
  Vehicles page; no dataset described a truck. `roster/assistantTrucksDataset.ts`: one row per truck as
  of now, the Vehicles page's columns (make/model/year, status, driver, fuel % and its age, tank, estimated
  gallons only where a tank is entered — 825 and 848 carry 0 — odometer, APU, annual, registration, PM),
  gated by Vehicles (`equipment` view): the technician gains `query_data` with it, the recruiter does not.
  No position in it: that is the live map's, behind `dispatch`. `fleet_now` takes `units` ("is 748
  moving", 11-13, unanswered) and returns the board's fuel pair. `assistantCoverage.ts` ledger: 14 of 57
  sidebar pages answered, 33 gaps, 10 hold no records. Q-AIN15 (AI tiers) opened with a recommendation.
  Next gaps, by questions asked: trailers, maintenance follow-ups (fault codes/PM), driver scores,
  tolls, users and the audit log; then an honest "could not answer" outcome on `ai_assistant_usage`
  (12-07's failed answers were all recorded `answered`).
