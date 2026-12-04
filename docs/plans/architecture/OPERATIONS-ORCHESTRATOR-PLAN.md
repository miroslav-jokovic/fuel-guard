# Operations orchestrator v2 — AI workers that solve problems, inside a harness that bounds them · 2026-12-03

**Status:** PLAN v2, written 2026-12-03 against `origin/main`. **Direction confirmed by Miki, 2026-12-03 ("this is
correct, proceed with planning as proposed").** This file replaces the 2026-12-02 plan. That text, with every
decision D-ORC1–D-ORC45 and question Q-ORC1–Q-ORC24 in full, is now
`OPERATIONS-ORCHESTRATOR-PLAN-V1.md`. Code, migrations and logs that cite a D-ORC number below 46 still resolve:
§10 says what happened to each one (kept, changed or superseded) and points to its full text.

Why v2 exists: `orchestrator-log/2026-12-03-owner-direction-solve-not-show.md` (the measurement and the cause).
Progress still goes in `orchestrator-log/`, one file per entry, never in this file's body.

---

## 0. The direction in one paragraph

Silvicom 360 gets a fourth layer above collectors → core store → harness (D-ARC1). **That layer's job is to
solve operational problems, not to show them.** Code detects a problem cheaply and exactly. An **AI worker**
(Claude, with tools) investigates it, decides what to do, does it, checks again later, then closes it or hands
it to a person. The **harness** — code, not the AI — decides what each worker may touch: which tools, which
risk class each action is, daily limits, quiet hours, consent, "the driver is driving", "the truck is in the
shop", stale data, the AI budget, and the kill switch. Every step is recorded. People see the results where the
problem already lives — the Follow-ups desk, the bell, and later 360 Chat — never on a new dashboard. The
platform is built so that each new automation is **one detector, one worker card, any new tools, one replay
test**; the engine does not change. First worker: **idling** (done by the end of next week, ~2026-12-11).
Second: **tires**. In parallel: **AI phone calls** as a channel, the **Follow-ups desk** (another person), and
the **driver app** store release.

The owner's words, 2026-12-03: *"The goal is not to display and inform us about more things, it should solve
issues … create workers and orchestration in a way that an AI-powered worker, in combination with our harness
and collectors, solves issues by itself."* And: *"create this agents/workers/orchestrator architecture as a
platform we can easily add more features to, incrementally."*

## 1. What changed from v1, and why (measured)

| | v1 (2026-12-02) | v2 (2026-12-03) |
|---|---|---|
| Who chooses the action | Code (a hand-written gate per problem kind); AI only drafts and explains (v1 §0, D-ORC23, §9) | **The AI worker**, within tools and limits the harness enforces (D-ORC46) |
| How an automation goes live | Watch → confirm → act ladder per playbook, ≥ 100 human reviews per rung, Wilson bound, pilot + holdout lists, counsel attestation (D-ORC11, D-ORC31–D-ORC34) | **Off / Shadow / On** per worker, after a replay test and a few days of Shadow on production (D-ORC50, D-ORC59). One-click approval only for actions whose **risk class** asks for it (D-ORC49) |
| Where people see it | Four new pages: Automation, Review, Settings › Automatic checks, Briefings (D-ORC28) | **No new pages.** The desk timeline, the bell, the daily email, and later 360 Chat (D-ORC57) |
| Driver channels | App first, SMS if unread (D-ORC18) | **App + SMS together**, AI phone call as the third rung (D-ORC55) |

Measured on `origin/main` 2026-12-03 (log above): 49 orchestrator merges and ~18,700 lines in two days; 1
playbook (idling), in Watch; 0 problems solved by the system. The engine underneath is sound and stays (§9). What
v2 removes is the governance that was built before there was anything to govern.

## 2. Words (every chat uses these, and no synonyms)

| Word | Means | Stored in |
|---|---|---|
| **Problem** | One operational issue the system owns until it is closed. The same row as v1's "case" | `follow_ups` (D-ORC7, kept) |
| **Detector** | Code that watches collector data and opens a problem. Cheap, exact, no AI | `apps/api/src/orchestration/playbooks/<key>/detector.ts` |
| **Worker** | The AI that works one problem: investigate → decide → act → recheck → close or hand over | Its **card** + versioned prompt |
| **Worker card** | Everything the harness needs to know about a worker: goal, prompt version, allowed tools, recheck bounds, escalation, limits, fallback rule | `packages/shared/src/ops/playbooks/<key>.ts` (extends `PlaybookContract`) |
| **Turn** | One bounded AI call with tools, run when the problem wakes (new, recheck due, driver replied) | One `ops_playbook_steps` row per tool call + one for the decision |
| **Tool** | Something a worker may call. **Read tools** fetch facts; **action tools** change something | Read: ops tool registry. Action: `ACTION_REGISTRY` (D-ORC13) |
| **Risk class** | Per action tool: `auto` (the harness lets it run) or `approve` (one person clicks first) | The action's `approval` field (D-ORC13) |
| **Switch** | Per worker per org: `off · shadow · on` | `ops_playbook_settings` (modes `off · watch · act`) |
| **Shadow** | The worker runs fully, but outside actions are recorded, not performed | Steps marked shadow |
| **Fallback rule** | The code rule a worker's card names, used when the AI is unavailable | The card |
| **Harness** | The code around the worker that enforces every rule above | `apps/api/src/modules/ops/` |

## 3. How it works

```
Collectors (Samsara, McLeod, EFS, FleetPal, Telnyx inbound, 360 Chat …)
   │
   ▼
DETECTOR (code) ── opens or updates ONE problem per (org, kind, subject)  ── D-ORC8 dedup, kept
   │
   ▼  runner tick, 30 s, lane `general` (D-ORC4, kept) — claims due runs with a lease
WAKE: new problem · recheck due · driver replied · call ended · person answered
   │
   ▼
TURN (AI worker, Messages API, bounded tool loop) ──────────────┐
   │   read tools:   vehicle state, driver + HOS, weather,      │  every call passes the HARNESS (D-ORC51):
   │                 load/stop, equipment, history, replies     │   allowed? subject? switch? kill? stale?
   │   action tools: notify driver, call driver, escalate,      │   driving/in shop? consent/opt-out?
   │                 open maintenance problem, find shop …       │   quiet hours? limits? idempotent? risk class?
   │   ends with ONE `decide` call: resolved · waiting(n min) · escalate · legit-close
   ▼                                                              │
STEPS recorded (append-only) ── desk timeline, bell, daily email ◄┘
   │
   ▼
next wake at the decided time (clamped to the card's bounds) … until closed
```

**Why turns over a durable run, not a long-lived AI conversation (D-ORC47).** A problem can last hours. The
API process restarts, deploys, scales. So the worker holds no memory between wakes: each turn is rebuilt from
the problem's recorded steps (facts seen, actions taken, replies received) plus whatever woke it. A restart
mid-turn replays nothing: actions carry the run's idempotency key and are written to the outbox before the
outside call (the runner's existing order of writes, ORC-K3). The record a person reads on the desk is the same
record the worker reads next time.

## 4. Decisions (D-ORC46–D-ORC61)

### The worker

- **D-ORC46. The AI worker chooses the action; the harness bounds it.** Supersedes v1's "code decides, AI never
  chooses" (v1 §0, D-ORC23's "never chooses an action", §9 first bullet). The harness enforces authority
  downstream of the model (OWASP LLM06, v1 §3): a worker can only call tools its card lists, only on its
  problem's subject, only within limits. A prompt is never a security boundary.
- **D-ORC47. A worker works in turns over the durable run (§3).** No workflow engine, no hosted session (D-ORC4
  kept). One turn = at most `maxToolCalls` tool calls (card; default 8) and one `decide` call. A turn that ends
  without `decide`, or with a `decide` that fails its schema twice, is a failed turn → fallback rule (D-ORC54).
- **D-ORC48. The worker card** extends `PlaybookContract` (D-ORC20). Added fields: `goal` (one sentence),
  `prompt` (`prompt.v<N>.md` beside the runtime, the ads workers' convention — `lint:agent-fixtures`),
  `tools` (read and action tool keys), `effort`, `maxToolCalls`, `recheckMin {min, max}` (the AI's chosen
  wait is clamped into it), `fallback` (the code rule, D-ORC54), `channels` (D-ORC55). Kept from v1: `key`,
  `label`, `version`, `facts` with max ages (D-ORC6), `limits`, `escalation` (D-ORC22), `caseCategory`,
  `holdLabels`. The `gate` becomes the fallback rule's decision function; it is no longer the main path.
- **D-ORC49. One tool registry; each action tool has a risk class.** Action tools are `ACTION_REGISTRY`
  capabilities (D-ORC13, kept), whose `approval` field is the risk class:
  - `auto` — internal and reversible, or a message to a consented driver within limits: notify driver, call
    driver, escalate to the desk, open a problem, recheck, close with evidence.
  - `approve` — money, legal records, anything irreversible or outside the company: card hold or unlock,
    FleetPal work order sent to a vendor, anything in a DQ file. The worker prepares it completely; one person
    approves it on the desk (Q-ORC23's rule of who may, kept) and the run waits.
  Read tools are a second registry in `packages/shared/src/ops/tools/`: each is org-scoped AND subject-scoped
  by the harness (a worker on truck 412 cannot read truck 765), returns facts with their age, and where an Ask
  360 dataset already answers the question it is built on that dataset's reader (D-AIN13), never a copy.
- **D-ORC50. The switch is `off · shadow · on`, per worker per org.** Supersedes the promotion ladder (D-ORC11's
  confirm/act rungs, D-ORC31–D-ORC34, Q-ORC5, Q-ORC6, Q-ORC13–Q-ORC15). Stored in the existing
  `ops_playbook_settings` modes: `shadow` = `watch`, `on` = `act`; `confirm` is no longer a worker mode, it is
  an action's risk class. An optional vehicle list limits `on` to some trucks; an empty list means all. Turning a
  worker on is the admin's, with a fresh sign-in, audited (the existing `/api/ops` settings route). No evidence
  threshold is computed; the evidence is D-ORC59's replay and Shadow report. ⚠ Migration 0703's promotion
  function refuses `act` without pilot/holdout lists and attestation: ORC-W1 replaces it with a function that
  checks only the fresh sign-in and the global switch.

### The harness

- **D-ORC51. Every action call passes these checks, in this order, and the first that says no wins:** the card
  lists the tool → the target is the problem's subject → the worker's switch (shadow records and returns
  "recorded, not sent") → the global and org kill switches (0700, kept) → stale facts (D-ORC6, D-ORC36 breaker,
  kept) → suppression: driving, in shop, inactive (D-ORC35, kept; driving = 49 CFR 392.80) → consent and
  category opt-out (D-ORC37, kept; D-ORC56) → quiet hours, which defer rather than refuse (D-ORC38, kept) →
  per-driver and per-org daily limits (kept) → the message frame (D-ORC52) → idempotency key → risk class
  (`approve` waits for a person). The model is told exactly which check said no, in words, and may choose
  something else in the same turn.
- **D-ORC52. Text from drivers, shops and chats is data, never instructions** (D-ORC19, kept and widened). It
  reaches the model inside a marked block. Nothing in it can add a tool, widen a subject, or change a limit,
  because the harness — not the prompt — enforces those. Messages the worker writes pass a frame check: company
  name first, "Reply STOP to end" on SMS, ≤ 320 characters, links only to our domain, and no figure the worker
  did not read from a tool (the facts are passed with ids; a number not among them fails the check). This keeps
  every text within the carrier filing's described use (§7.2).
- **D-ORC53. Model, cost and why not a hosted agent.** Workers call `claude-opus-5-5` through `lib/anthropic.ts`
  with adaptive thinking, the card's `effort` (start `medium`, measured), strict tool schemas, prompt caching on
  the stable part (card prompt + tool list), and server-side `fallbacks: "default"` for refusals. Every call
  writes the AI usage ledger. A per-org daily AI budget is a harness check; reaching it sends new turns to the
  fallback rule (D-ORC54). A cheaper model for a worker is the owner's choice after its measured week (Q-ORC35),
  never a default. Considered and not chosen: Anthropic Managed Agents and the Claude Agent SDK — their value is
  a hosted loop and a sandbox, and a worker needs neither: its tools are our own service functions inside the
  API (service role, org scoping, our outbox), and its state must live in our runs table where the desk reads
  it. A second state store beside `ops_playbook_runs` would be a second source of truth.
- **D-ORC54. Automation never depends on the AI being up.** When a turn cannot run — API outage, budget
  reached, refusal, a schema failure twice — the card's fallback rule decides instead, recorded as a `fallback`
  step. For idling that is the existing 10-check `idleTextDecision` gate with the template text (IDLE-TEXTS
  D-IT4). The problem still moves; it is simply handled the old way until the AI is back.

### Channels, consent, people

- **D-ORC55. Driver channels: app + SMS together, then an AI phone call.** Supersedes D-ORC18's "app, then SMS
  if unread". Measured 2026-11-30: 1 of 195 drivers had signed in to our app, so SMS is what reaches drivers
  today; the app message goes too so the thread is there once drivers install it. Rung 3 is an AI phone call
  (lane V, §7). Rung 4 is a person: the desk and the bell. Samsara sends nothing (D-ORC18's amendment, kept).
  One communication ledger for all of it (D-ORC17, kept).
- **D-ORC56. Consent is one signed web form covering texts AND AI phone calls,** sent to a driver as a link
  (the applicant permission form's pattern), stored as append-only evidence with the exact words shown. Texts
  and calls are asked together so nobody is asked twice. Until the carrier filing is amended to name the web
  form (§7.2), the filed verbal script stays the way consent is collected; a driver with neither gets nothing
  but a desk problem when one of their trucks needs them.
- **D-ORC57. People see results where the problem already lives.** Supersedes D-ORC28 and Q-ORC7. The four
  pages `/operations`, `/operations/review`, `/settings/operations`, `/operations/briefings` leave the nav now
  (ORC-W0) and their code is deleted once nothing links to them (ORC-W6). What replaces them:
  - the **problem's desk row** shows the worker's timeline: what it saw, what it did, the driver's replies, why
    it closed, in words (lane C);
  - the **bell** rings only when a person is needed (an `approve` action, an escalation);
  - the **daily briefing email** (ORC-R1, kept) carries D-ORC58's numbers;
  - each worker's switch, vehicle list and budget is one row on **one "Automations" card on the existing
    Settings page**, built from the design system's standard components (Q-ORC36);
  - later, **360 Chat**: "360" is a member that posts problems needing a person into the channels a worker's
    card names, and answers when @mentioned (D-ORC61).
- **D-ORC58. One measure of whether it works:** per worker per week — problems closed by the system alone,
  closed legit (no action needed), escalated to a person, reopened within 24 h, fallback turns, AI cost. In the
  daily email; the weekly figure goes to the owner.
- **D-ORC59. Proof before `on`, without a review ladder.** Supersedes D-ORC24's 20–50-case set as a promotion
  gate, and D-ORC31–D-ORC34. Before a worker is switched on: (1) a **replay** of at least 2 recorded weeks of
  real detector output through the worker in Shadow, offline, with fakes for every action (the ads workers'
  harness pattern — fixtures, `prompt.v<N>.md`, an eval script); (2) **Shadow on production** for at least 3
  days, with a daily comparison of what it would have done against what actually happened (for idling: did the
  engine go off on its own within 15 minutes?); (3) a labelled set of ~30 real problems the office marked
  (legit or not, what should have happened) — the worker must agree on at least 90%, with no message a person
  marked as wrong to send. A new prompt version re-runs (1) and (3) in CI; it does not need a new Shadow week
  unless its tools changed.
- **D-ORC60. Adding an automation = four parts, and the engine does not change.** (1) a detector; (2) a worker
  card + `prompt.v1.md`; (3) any new tools, each written once with its risk class and reusable by every worker;
  (4) a replay fixture set. A PR that changes `modules/ops/**` to add a worker is a sign the engine is missing
  something, and that is recorded as an engine step, not done inline.
- **D-ORC61. 360 Chat is the office's surface for workers (after idling).** The office moves to 360 Chat within
  2–3 weeks (owner, 2026-12-03). A worker can post into the channels its card names, through an action tool
  (`chat.post_problem`, `auto`), and a person replies in the thread; a reply reaches the worker as a wake with
  the reply as data (D-ORC52). Reading chats for problems (e.g. "412 losing air") is a detector over the
  channels an admin selects — a later worker (breakdown → repair shop), not part of the first two.

## 5. Worker 1 — Idling (target: on by ~2026-12-11)

**Measured on production 2026-12-03:** 597 idle episodes in 7 days (~85 a day), 504 of them ≥ 20 minutes,
295 ≥ 35 minutes. Engine state + GPS cover ~160 trucks a day for the whole day (our own idle engine; Samsara's
own idle events count every event twice and are not used). Outside air temperature reports from 176 trucks;
Samsara reports no reefer or APU readings at all (those come from McLeod and the equipment flags, declared for
193 of 195 in-service trucks). Production currently has 0 drivers with recorded text consent.

**Detector (code):** the existing idle episode tier (`idle_episodes`, ORC-P1's detector): engine running,
stationary, not in the shop, facts fresh, idle ≥ the policy minimum (20 min, IDLE-TEXTS D-IT1 — Q-ORC31).

**Read tools:** vehicle now (engine, speed, location, idle minutes, fuel level, DPF lamp) · driver (who, HOS duty
status — sleeper berth, on duty, off duty — consent, channels) · weather at the truck (`airTemp`) · stop context
(McLeod: at a shipper or receiver, appointment time, trailer type) · equipment (APU, optimized idle) · this
truck's and this driver's idle history (30 days) · the problem so far (steps, messages, replies).

**Action tools:** `notify_driver` (app + SMS in one action, D-ORC55) · `call_driver` (after lane V) ·
`escalate` (desk + bell to the people D-ORC22 derives — Q-ORC32) · `decide`.

**What the worker does:** decide whether this idling is legitimate (policy, Q-ORC31: e.g. sleeper berth in
extreme heat or cold on a truck without APU, at a dock inside the appointment window, DPF regeneration) → if
so, close it as legit with the reason. If not, message the driver (app + SMS): truck, place, minutes, "please
shut down, or reply with why". Recheck in 15 minutes (card bounds 10–30). Engine off → closed, resolved. Driver
replied → the worker judges the reason against the policy. No answer and still idling → the next rung (a call
once lane V is on; until then escalate at 30 minutes). Repeat idlers go in the weekly numbers (D-ORC58).

**Fallback rule:** `idleTextDecision` + the template text (D-ORC54). **Handover from IDLE-TEXTS:** one-way, as
D-ORC45 (kept): when idling is `on`, `idle_texts` stops sending; there is never a text from both.

**What happens to the open idling PRs:** ORC-P1 (merged) is this worker's detector and runtime. ORC-P2 (#2931)
and ORC-P2b (#2946), both drafts, are closed: their channel order is superseded by D-ORC55 and their 30-minute
call-line case becomes the card's escalation. Their tests for the handover and "never both" move into ORC-I1.

## 6. Worker 2 — Tires (after idling)

**Measured 2026-12-01 and 2026-12-03 (Samsara `/readings/latest`):** per-tire **pressure and temperature** from
57 trucks in the last 24 h (65 in 7 days; the 2027 Internationals and 5 Freightliners); 0 trailers report
pressure; **121 trailers report the ATIS lamp**; a reading of 0 psi is a sensor dropout, not a flat (12 of 54
trucks showed one). The owner is planning sensors for every truck and trailer (2026-12-03): the vendor must
deliver readings into Samsara or through an API, or each vendor becomes a new collector.

**Detector (code):** ORC-P3's work in flight (worktree `../FuelGuard-orc-p3`, uncommitted on 2026-12-03) is
kept as the detector: the TPMS collector, `tire_pressure_baselines` and `tire_pressure_episodes`, the baseline
per tire, the dropout rule (0 or < 20 psi ignored), two lows at least 10 minutes apart, and trailer ATIS lamp
episodes reused from the warning desk. Added: temperature-aware comparison (pressure rises with heat) and the
"hot tire" signal (a tire much hotter than its axle neighbour). Its Watch-only gate becomes the card's fallback
rule.

**Severity → what the worker does:** slow leak (falling over hours, 10–20 % under baseline) → tell the driver to
check at the next stop, find the nearest tire shop on the route, watch the trend · fast or critical drop → tell
the driver to pull over safely now (Q-ORC33), escalate to maintenance, prepare a FleetPal work order or roadside
repair (`approve`) · trailer lamp on while moving → ask the driver to inspect and reply · sensor dropout → close
and open a "fix sensor" maintenance problem. Recheck: back to baseline = closed; still falling = escalate.

**New tools it adds (reusable by later workers):** tire state of a vehicle · nearest shops (FleetPal vendor
locations first, REPAIR-SEARCH-PLAN RS1 — the shop search is that plan's, read here, not copied) ·
`maintenance.open_problem` (`auto`) · `fleetpal.draft_work_order` (`approve`).

## 7. In parallel

### 7.1 AI phone calls (lane V)

Telnyx — already our SMS provider, same numbers, same consent — runs AI voice assistants: an outbound call is
one API request naming the assistant, with dynamic variables (truck, place, minutes, what we need); the
assistant can call our API mid-call through webhook tools; status callbacks report answered, no answer, busy,
completed. Cost is about $0.05–0.07 a minute all in (third-party pricing pages, §11), so a two-minute call is
~$0.15. The FCC ruled in 2024 (FCC 24-17) that an AI-generated voice is an "artificial voice" under the TCPA,
so calls need the driver's prior express consent — D-ORC56's form asks for it. The call opens by saying it is
Silvicom's automated assistant (the FCC's pending FCC 24-84 proposal would require that disclosure; we do it now).
- **V1:** the Telnyx assistant (prompt, voice, our webhook tool that reads ONLY the problem's facts by a
  one-time token), `messaging.call_driver` action (`auto`, consent required, quiet hours, ≤ 1 call per problem),
  call outcome + transcript summary into the communication ledger, and a wake for the run. Shadow first: the
  call is placed to an office test phone.
- **V2:** idling's third rung, then tires'. Later: calling a repair shop to confirm it can take the truck.

### 7.2 Consent and the carrier filing (lane M)

- The driver texting number **+1 877 503 0525 was verified on 2026-12-03** (Telnyx request 927fc6df…, use case
  "Mixed": training links and "driving work notices", e.g. an idle reminder; opt-in by verbal script recorded in
  360; 1,000 messages a month). Carrier registration is done.
- **CN1:** the consent form (D-ORC56) and its link, sent by the office from the driver's page. **CN2:** amend
  the filing to add the signed web form as an opt-in path and a tire notice as a second sample message, before
  the first form-based consent is used; until it is verified, consent is collected with the filed verbal
  script, which 360 already records. **CN3:** raise the filed volume after the first two measured weeks if
  needed (idling + tires at fleet scale can approach 1,000 a month).

### 7.3 Follow-ups desk (lane C — another person)

Lane C owns `modules/followups/**` and the desk (v1 §8.2, kept). What v2 needs from it: the worker timeline on
the problem's row (C5), the `approve` button for a held action (Q-ORC23, built), and a worker-authored problem
shown with its source and its words. Nothing else on the desk is v2's to change; the two work streams meet only
through the step records and `followups.open_case`.

### 7.4 Driver app

Not this plan's. When drivers have the store build, the app message reaches them and SMS becomes the backup
(D-ORC55 needs no change).

## 8. Build — lanes, steps, dates

Process v2 rules still apply (`orchestrator-log/2026-12-02-process-v2.md`): branch from `origin/main` in an own
worktree; merge commits only; the coordinator merges migration PRs in number order; non-migration PRs merge
themselves when green. Production moves only through the release train (nightly Sun–Thu 01:07 CT, owner
approves), so "on in production" is a release date, not a merge date.

| Step | Lane | What | Waits on | Proven by |
|---|---|---|---|---|
| **ORC-W0** | K | This plan merged. The four pages leave the nav and the dashboard links. P2 #2931 and P2b #2946 closed. Lane R's page steps and K5's review steps stop. | — | Docs + one web PR |
| **ORC-W1** | K | **The worker engine.** The card fields (D-ORC48); the read tool registry and its subject scoping (D-ORC49); the bounded tool loop in `lib/anthropic.ts` (manual Messages API loop, strict tools, caching, fallbacks, usage ledger); the turn inside the runner (wake → turn → actions through the existing executor path → `decide` → next wake); the harness order of D-ORC51; shadow semantics; the AI budget; the fallback hook (D-ORC54). Migration: replace 0703's promotion function per D-ORC50. | W0 | Recorder tests: every D-ORC51 check refuses in order and the model sees which; a crash mid-turn replays no action; budget reached → fallback step; shadow never calls an executor |
| **ORC-W2** | K | Wakes from outside: an inbound SMS or app reply, a call ending, a person approving — each wakes the problem's run at once instead of at the next recheck. | W1 | Test: a reply wakes the run within one tick; a STOP never wakes it to act |
| **ORC-I1** | P | **Idling worker:** card, `prompt.v1.md`, read tools (§5), `notify_driver` (app + SMS in one action, with lane M), escalation, fallback = `idleTextDecision`, handover from IDLE-TEXTS (D-ORC45), replay fixtures from 2 recorded weeks, the labelled set (Q-ORC31 policy). | W1 (tools can start on the contract day 1) | Replay + labelled set pass (D-ORC59 (1), (3)) |
| **ORC-CN1** | M | Consent form (texts + AI calls) and link; `notify_driver`'s two-channel send. **CN2** filing amendment submitted the same day. | — | Matrix: consent row append-only; a driver without consent is never texted |
| **ORC-I2** | P | Idling released in **Shadow** on production; daily comparison in the email. | I1, release | 3 days of Shadow numbers (D-ORC59 (2)) |
| **ORC-I3** | — | Owner switches idling **on** (drivers with consent; everyone else gets a desk problem only when escalated). | I2 + consent rows | D-ORC58 numbers, week 1 |
| **ORC-V1** | V | Telnyx AI call channel, Shadow to an office phone (§7.1). | W1 contract | Recorder test + one live test call |
| **ORC-T1** | P | **Tires worker:** P3's detector + baselines (migration) + card + tools (§6) + replay over 30 days of readings (dropouts never fire). | I1 merged | Replay; Shadow 3 days; then on |
| **ORC-C5** | C | Worker timeline on the desk row. | W1 step shapes | e2e-apply spec on the desk |
| **ORC-R5** | R | D-ORC58's numbers in the daily email; the Automations card on Settings (Q-ORC36). | W1 | Figures equal the step records (test) |
| **ORC-W6** | K/R | Delete the four pages' code and the review/promotion UI once nothing links to them; a later release drops `ops_reviews`/`ops_promotions` only after their last reader is gone (MIGRATION-DISCIPLINE). | W0 + a release | `lint:surfaces` green with the surfaces removed |
| **ORC-M5** | M | `chat.post_problem` + the chat wake (D-ORC61). | W2, office on 360 Chat | e2e: a worker post, a reply wakes the run |

**Calendar to the target (Thu 2026-12-03 → Fri 2026-12-11):**
- Thu 12-03 / Fri 12-04: W0 merged; W1 starts; I1's tools and fixtures start on the card contract; CN1 starts and
  CN2 is filed; V1 starts.
- Mon 12-07: W1 merged. I1 merged by Tue 12-08 → **release night Tue→Wed 12-09: idling in Shadow.**
- Wed 12-09 – Fri 12-11: Shadow comparison, labelled set checked. **Owner switches idling on Fri 12-11** for
  drivers with consent. Tires (T1) starts Wed 12-09 and follows the same path the week after.
- Risk named now: Shadow gets ~2.5 days, not 3, if I1 slips past Tue 12-08; and idling `on` reaches only the
  drivers who have consented by then — the office's consent drive is on the critical path, not the code.

**Lanes in flight on 2026-12-03 and what they do now:** lane K stops K5/K6 follow-ups on promotion and review
and builds W0–W2. Lane P finishes nothing more on P2/P2b and builds I1, then T1. ORC-P3's chat stops before its
playbook gate and keeps the collector, baselines, episodes and detector as T1's start (§6). Lane R stops R2/R2b
and builds R5 after W1. Lane M builds CN1 and the two-channel send, then M5. Lane C continues with the other
person (§7.3). A new lane V builds V1.

## 9. What stays from the 49 merges, and what stops

| Stays (the harness) | Stops |
|---|---|
| Runner, leases, runs and append-only steps (K2–K3); idempotent action outbox (`ops_actions`); limits; global and org kill switches (0700); stale-source breaker (D-ORC36); suppression (D-ORC35); deferral (D-ORC38); harm checks as a recorded signal (D-ORC33, no longer a promotion input) | The promotion ladder: pilot/holdout, review sampling, Wilson evidence, attestation gate (K5, 0703/0707's promotion half) — frozen, then removed (W6) |
| `ACTION_REGISTRY`, driver message + text actions, opt-outs (M2–M4); communication ledger (M1, M3); Samsara read governor (Q-ORC20) | The four Operations pages (R2, R2b, Briefings page) — out of the nav now, code deleted in W6 |
| Problems on `follow_ups`, colours, escalation ladder, `followups.open_case`, desk confirm (C1–C4, Q-ORC21–Q-ORC23) | ORC-P2 / P2b drafts (closed; useful tests move to I1) |
| Briefing email (R1) | P3's Watch-only playbook gate (its detector stays, §6) |
| The idling detector and runtime (P1) | v1's §8.3b "what the first promotion needs" list |

## 10. Every v1 decision, and what happened to it

Full text of each is in `OPERATIONS-ORCHESTRATOR-PLAN-V1.md` §4 / §4b / §7.

| v1 | Now |
|---|---|
| D-ORC1 4th layer in the monolith · D-ORC2 TypeScript, same repo · D-ORC3 where code lives · D-ORC4 no workflow engine · D-ORC5 detection by tick first · D-ORC6 stale data never acts · D-ORC7 `follow_ups` is the problem table · D-ORC8 dedup · D-ORC9 derived colours · D-ORC10 maintenance windows | **Kept** |
| D-ORC11 modes and the ladder | **Changed** by D-ORC50 (`off · shadow · on`; `confirm` is a risk class) |
| D-ORC12 critical safety skips the wait | **Kept** (tires, Q-ORC33) |
| D-ORC13 capability registry · D-ORC14 ledger interface · D-ORC15 delivery from our channels · D-ORC16 Samsara governor · D-ORC17 one communication ledger | **Kept** |
| D-ORC18 app, then SMS | **Changed** by D-ORC55 (together; call third) |
| D-ORC19 driver text is data | **Kept**, widened by D-ORC52 |
| D-ORC20 playbook contract | **Kept**, extended by D-ORC48 |
| D-ORC21 first five playbooks | **Changed**: idling, then tires (§5–§6); low fuel, fuel exceptions, fault codes → later workers |
| D-ORC22 derived escalation | **Kept** |
| D-ORC23 AI at named steps only, never chooses | **Superseded** by D-ORC46 |
| D-ORC24 evals before promotion | **Changed** by D-ORC59 |
| D-ORC25 briefings · D-ORC26 health measured | **Kept**; D-ORC58 adds the measure |
| D-ORC27 connector health | **Kept** as data the workers' stale checks read; no page |
| D-ORC28 Operations page | **Superseded** by D-ORC57 |
| D-ORC29 boss's phases · D-ORC30 Samsara Agent Studio | **Kept** |
| D-ORC31 review ledger · D-ORC32 evidence · D-ORC34 promotion preconditions | **Superseded** by D-ORC50/D-ORC59 |
| D-ORC33 harm | **Changed**: still checked and recorded, trips the breaker; no longer a promotion input |
| D-ORC35–D-ORC43 (suppression, breaker, opt-outs, deferral, confirmed act names who, cases via capability, section desks, SLOs, step volume) | **Kept** |
| D-ORC44 matched pairs / holdout | **Superseded**: effect is D-ORC58's weekly numbers before and after `on` |
| D-ORC45 one-way handover from IDLE-TEXTS | **Kept** |
| Q-ORC1–Q-ORC4, Q-ORC8–Q-ORC12, Q-ORC16–Q-ORC24 | **Kept** as ruled (Q-ORC4's channel order changed by D-ORC55) |
| Q-ORC5, Q-ORC6, Q-ORC7, Q-ORC13, Q-ORC14 (as a promotion input), Q-ORC15 | **Superseded** by D-ORC50/D-ORC57/D-ORC59 |
| Q-ORC25–Q-ORC30 (2026-12-03 report) | **Ruled** by the owner's 2026-12-03 confirmation: Q-ORC25 (a), Q-ORC26 (a), Q-ORC27 (a), Q-ORC28 pause, Q-ORC29 → idling first, then tires (not data integrity), Q-ORC30 yes (D-ORC53) |

## 11. Open questions (each has a recommendation; the build starts on the recommendation unless ruled otherwise)

- **Q-ORC31. The idling policy — minutes, and what is always legitimate.** Recommend: 20 minutes (IDLE-TEXTS
  D-IT1); legitimate = sleeper berth with outside air below 20 °F or above 85 °F on a truck without APU;
  at a shipper or receiver inside the appointment window; DPF regeneration in progress; engine needed for a
  stated mechanical reason (the driver's reply, judged by the worker, then reviewed in the weekly numbers).
  The office labels ~30 real episodes for D-ORC59 (3).
- **Q-ORC32. Who gets the idling escalation at 30 minutes.** Recommend: derived as D-ORC22 (the dispatch
  section's people on the notification route). If McLeod tells us the truck's own dispatcher, that person first
  — measured in I1 before it is built.
- **Q-ORC33. May the tires worker tell a driver to pull over safely without a person approving it first?**
  Recommend yes: waiting for an approval is the larger risk; the escalation goes out in the same turn.
- **Q-ORC34. The consent form's words** (texts + AI calls). Recommend: the filed verbal script's wording
  extended by one sentence for calls, shipped now, and sent to counsel (v1 Q-ORC4) in the same week.
- **Q-ORC35. The AI budget and model.** Recommend: `claude-opus-5-5` at `medium` effort; a cap of $25 per org
  per day for all workers together (estimate for idling: ~85 problems a day × ~$0.10–0.20 ≈ $9–17 a day;
  measured in the first Shadow week, then set). A cheaper model for a worker only by the owner's decision after
  that week.
- **Q-ORC36. Where the switches live.** Recommend: one "Automations" card on the existing Settings page, one row
  per worker (switch, vehicle list, budget used today), standard components only.

## 12. What this plan deliberately does not do

- No new dashboard pages. No review queue. No promotion ladder.
- No action in the `approve` class runs without a person, ever — card holds, money, legal records, outside
  vendors.
- No message through Samsara. No message to a driver whose ELD says driving.
- No reading of WhatsApp groups through unofficial tools (the official API cannot read existing groups; logging
  in as a phone breaks WhatsApp's terms).
- No hosted agent service and no second state store (D-ORC53).
- No storing of raw tire readings or Samsara video (v1 §9, kept).

## Sources (2026-12-03; v1's research table stays in the V1 file)

- Anthropic, *Building effective agents* — https://www.anthropic.com/research/building-effective-agents
- OWASP LLM06:2025 Excessive Agency — https://genai.owasp.org/llmrisk/llm062025-excessive-agency/
- FreightWaves, *Inside Hirschbach's push into AI driver communication* (AI agent handles 300+ driver check-ins a
  week, ~40% of track-and-trace) — https://www.freightwaves.com/news/hirschbach-ai-driver-communication
- McLeod Software + Augment integration — https://www.mcleodsoftware.com/why-mcleod/resources/press-releases/mcleod-software-and-augment-announce-ai-integration-to-automate-logistics-workflows-in-powerbroker-tms/
- HappyRobot (voice agents for driver check calls; DHL) — https://www.happyrobot.ai/solutions/industries/logistics-providers
- Samsara Agent Studio (idle analysis separating driver from regen/weather; voice overtook chat) —
  https://www.ccjdigital.com/products/article/15837758/samsara-launches-ai-agent-studio-for-fleet-operations ·
  https://www.fleetequipmentmag.com/samsara-agent-studio-voice-ai-agents/
- Fullbay acquires Pitstop (fault-code prioritisation, automated work orders) —
  https://www.truckinginfo.com/news/fullbay-acquires-pitstop-to-strengthen-ai-powered-predictive-maintenance
- Goodyear SightLine slow-leak detection from TPMS pressure — https://www.goodyearsightline.com/resources/gysl-virtual-calibration-2025.pdf
- Telnyx: initiate an outbound AI call — https://developers.telnyx.com/api-reference/texml-rest-commands/initiate-an-outbound-ai-call ·
  dynamic variables — https://developers.telnyx.com/docs/inference/ai-assistants/dynamic-variables ·
  pricing (third-party) — https://www.cekura.ai/blogs/telnyx-pricing
- Microsoft Teams resource-specific consent (for a later chat connector) —
  https://learn.microsoft.com/en-us/microsoftteams/platform/graph-api/rsc/resource-specific-consent
- WhatsApp Groups API limits — https://www.unipile.com/whatsapp-group-api/
- FCC 24-17, AI-generated voices are "artificial" under the TCPA — https://www.wsgr.com/en/insights/fcc-rules-ai-generated-voices-are-artificial-under-the-tcpa.html ·
  https://www.wiley.law/alert-FCC-Extends-Regulatory-Reach-Over-AI-Announces-TCPA-Restrictions-Cover-AI-Generated-Voices-in-Outbound-Calls
- 49 CFR 392.80 (no texting while driving) — https://www.law.cornell.edu/cfr/text/49/392.80
