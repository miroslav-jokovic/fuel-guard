# Operations orchestrator v2 — AI workers that solve problems, inside a harness that bounds them · 2026-12-03

**Status:** PLAN v2, written 2026-12-03 against `origin/main`. **Direction confirmed by Miki, 2026-12-03 ("this is
correct, proceed with planning as proposed").** This file replaces the 2026-12-02 plan. That text, with every
decision D-ORC1–D-ORC45 and question Q-ORC1–Q-ORC24 in full, is now
`OPERATIONS-ORCHESTRATOR-PLAN-V1.md`. Code, migrations and logs that cite a D-ORC number below 46 still resolve:
§10 says what happened to each one (kept, changed or superseded) and points to its full text.

Why v2 exists: `orchestrator-log/2026-12-03-owner-direction-solve-not-show.md` (the measurement and the cause).

**Audited 2026-12-03 evening** against `origin/main` `4d11f6099`, the code and production (read-only):
`orchestrator-log/2026-12-03-v2-audit.md`. The audit corrected D-ORC49, D-ORC50, D-ORC52 and D-ORC59 in place. It
added D-ORC62–D-ORC79 (§4b), steps W1a, CN0 and I0, and the lane table (§8.2), and it revised Q-ORC31, Q-ORC32,
Q-ORC34 and Q-ORC35 and added Q-ORC37–Q-ORC44. **Five blockers are named in §8.3.** Each correction below carries
"(audit)".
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
| **Risk class** | Per action tool: `auto` (the harness lets it run) or `approve` (one person clicks first) | The action's existing `approval` field: `auto` = `none`; `approve` = `user_confirm` or `second_approver` (D-ORC65, audit) |
| **Switch** | Per worker per org: `off · shadow · on`, and which trucks | `ops_playbook_settings` (modes `off · watch · act`; trucks = `pilotAll` or the pilot list, D-ORC64) |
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
  capabilities (D-ORC13, kept), whose `approval` field is the risk class (audit: the field's values are `none ·
  user_confirm · second_approver`, `action.ts:96-105`, so `auto` = `none` and `approve` = the other two; D-ORC65):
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
  an action's risk class. Which trucks: the existing `pilotAll` switch (every truck) or the pilot list, exactly
  as `effectiveMode` already reads them (D-ORC64, audit: "an empty list means all" was struck, because in the code an
  empty list means nobody, `modes.ts:36-40`). Turning a worker on is the admin's, with a fresh sign-in, audited
  (the existing `/api/ops` settings route). No evidence threshold is computed; the evidence is D-ORC59's replay
  and Shadow report. ⚠ (audit) The function that refuses `act` without pilot/holdout lists and attestation is
  **0707's `ops_save_settings`** (`0707:285-309`), not 0703's; the fresh sign-in is checked in the route
  (`routes.ts:303`), not in SQL. W1a replaces the function per D-ORC63.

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
  did not read from a tool. Figures are enforced by slots, not by matching numbers (D-ORC70, audit: matching fails
  on rounding and units). This keeps every text within the carrier filing's described use (§7.2). One exception
  to "data, never instructions": an opt-out in any words is honoured (D-ORC73).
- **D-ORC53. Model, cost and why not a hosted agent.** Workers call `claude-opus-5-5` through `lib/anthropic.ts`
  (audit: through a new bounded loop there, D-ORC66; today's lib makes one forced-tool call) with adaptive thinking, the card's `effort` (start `medium`, measured), strict tool schemas, prompt caching on
  the stable part (card prompt + tool list), and server-side `fallbacks: "default"` for refusals. Every call
  writes its cost onto its step (D-ORC67, audit: there is no general AI ledger). A per-org daily AI budget is a harness check; reaching it sends new turns to the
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
  gate, and D-ORC31–D-ORC34. Before a worker is switched on: (1) a **replay** of every recorded run since its detector
  went live (audit: "2 weeks" does not exist for idling, because runs began 2026-12-03 and HOS keeps no history;
  D-ORC76) through the worker in Shadow, offline, with fakes for every action (the ads workers'
  harness pattern — fixtures, `prompt.v<N>.md`, an eval script); (2) **Shadow on production** for at least 3
  days, with a daily comparison of what it would have done against what actually happened (for idling: did the
  engine go off on its own within 15 minutes?); (3) a labelled set of ~30 real problems the office marked
  (legit or not, what should have happened; labeller and sheet per D-ORC76 and Q-ORC37) — the worker must agree on at least 90%, with no message a person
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

## 4b. Decisions from the 2026-12-03 audit (D-ORC62–D-ORC79)

Evidence for each: `orchestrator-log/2026-12-03-v2-audit.md` (section in brackets).

### Engine

- **D-ORC62. The turn is its own module, and the model's actions use the runner's existing action path.**
  `runner.ts` is 473 of 500 lines, so the turn goes in `modules/ops/turn/**`. `PlaybookRuntime` gains an optional
  `turn` hook. When a card has a prompt, the hook replaces `gate` + `plan` (`runner.ts:181-196`). Every action the
  model asks for goes through `actOne` (outbox, limits, replay, watch = `would_act`), never through a second
  executor path.
  - Idempotency key = run + cycle + tool key (+ channel). A second call of the same action tool in one cycle is
    refused with "already done this cycle".
  - The suppression checks move from "once over the plan" (`runner.ts:197`) into the per-call order of D-ORC51.
  - [§2.1, §2.6, §2.7]
- **D-ORC63. W1's schema change is a migration-only step, W1a, released before any code writes it.**
  - It extends `ops_playbook_steps.kind` with `turn · tool · decide · fallback`, and `outcome` where needed.
  - It replaces **0707's** `ops_save_settings`: the pilot/holdout/attestation refusals are dropped; the allowed keys
    and the stale-`from` guard (OP002) are kept. The fresh sign-in stays in the route, where it already is.
  - `confirm` stays in the mode CHECK, unused. Dropping it is a later release, after its last reader is gone.
  - The ordering gate does not flag a changed CHECK, so this is held by discipline: W1a goes out in the Sun 12-06→07
    release, and code that writes the new kinds goes out after it. [B4, §2.2]
- **D-ORC64. Which trucks a worker covers uses the code's existing words:** `pilotAll = true` means every truck. A
  non-empty pilot list means those trucks. An empty list with `pilotAll` false means none. This replaces D-ORC50's
  "empty = all". [§2.3]
- **D-ORC65. Risk class = the `approval` field, unchanged.**
  - `auto` = `none`. `approve` = `user_confirm` or `second_approver`.
  - The worker gets a new action, **`messaging.notify_driver`** (`none`). It takes one `messageId` and sends app +
    SMS, with an outcome **per channel** (`sent · held(reason) · refused(reason)`). The problem counts as reached
    if either channel sent.
  - The two existing actions stay `user_confirm`, for people.
  - V1 amends `driverMessagingContract.ts:17` ("never automated") for `messaging.call_driver`, citing this
    decision. [§2.4, §6.1]
- **D-ORC66. One bounded tool loop in lib: `runToolTurn`, built on Ask 360's loop (`askData.ts:278-352`), not on
  `callForcedTool`.** Its settings:
  - history in, `tool_choice: auto`, because Opus 5.5 answers forced choice with a 400; the system prompt names
    `decide` as the last call
  - `strict: true` on worker tools. Their schemas are written within strict's limits: no
    `minLength`/`maximum`; Zod validates after; ≤ 24 optional parameters (`STRUCTURED_OUTPUT_LIMITS`)
  - one `cache_control` breakpoint after tools + system
  - `fallbacks: "default"` with beta `server-side-fallback-2026-07-01`. If SDK `0.107.0` does not type it, the SDK
    upgrade is a W1 step
  - non-streaming, `max_tokens` 16000, an explicit timeout of 60 s, `maxRetries` 2
  - it records `response.model`, because a fallback may answer
  - `stop_reason` `refusal`, `max_tokens`, or no `decide` → failed turn → fallback rule (D-ORC54)
  - [§3]
- **D-ORC67. AI cost lives on the step.** Each turn's step writes `ops_playbook_steps.ai`, a column that exists
  (`0691:133`) and is unused: model, prompt version, input/cache-read/cache-write/output tokens, `cost_micro_usd`,
  latency, stop reason.
  - The daily budget is the sum over today's turn steps for the org: derived, no new ledger.
  - `org_usage_month` is bumped too, so the org's monthly total stays in one place.
  - `ANTHROPIC_API_KEY` must exist on the host that runs the schedulers. W1 proves it there. [§3.4, §3.6]
- **D-ORC68. The model is woken only when a person could act.** The deterministic rails run first, and a run
  they hold never wakes the model: stale data, no driver, suppression, kill switch, budget, inside a ruled excuse
  window. Measured: 613 episodes in 7 days, of which the gate said `would_text` for 133, about 19 a day. So turns
  are ~19 × 3 a day, not 85 × 3. [§4, §10]

### Safety

- **D-ORC69. Closing needs evidence; the policy is read, not restated.**
  - `decide: resolved` needs a fact newer than the last action showing the condition gone (engine off or moved,
    from the vehicle tool).
  - `decide: legit` needs a reason from the card's fixed list plus the ids of the facts behind it. For idling that
    list is derived from the ruled IDLE-TEXTS constants and hold labels (`idleTexts.ts` 20/60 min, 20–85 °F,
    sleeper < 35 °F without APU, stop 60 / yard 30 / break 35 min), plus "stated mechanical reason".
  - "DPF regeneration" is **not** on the list until a DPF read exists: no collector reads it today.
  - A driver's words close nothing; they wake the worker.
  - [§4, §7.2]
- **D-ORC70. Figures come from slots.** A worker's message text uses the card's slots (`{truck}`, `{minutes}`,
  `{place}`, `{shop}` …). The harness fills them from the facts the turn read. Any digit in the model's own words
  fails the frame check, and the model is told so. [§7.1]
- **D-ORC71. "Driving" requires fresh HOS.** A duty status older than `HOS_FRESH_MS` (10 min, the idle gate's own
  bound) is unknown, and unknown holds. This fixes `opsRails.ts:52`, which does not check the age. [§2.8]

### Channels and consent

- **D-ORC72. Consent: recorded verbal first, web form after the filing amendment, calls named separately.**
  - (a) **CN0**: "Record verbal consent" on the driver's page. The office reads the filed script (or the amended
    one, Q-ORC34) and clicks, recording who, when, the exact words and which channels.
  - (b) Evidence goes in a **new append-only table** (one row per grant and per revocation: channel `texts ·
    calls`, words + version, method `verbal · web_form`, recorded by, IP/UA for web).
  - (c) `driver_text_numbers` stays the line's send state until its reader moves to the new table, in two steps.
  - (d) CN1's signed web form is used only once CN2's filing amendment is verified.
  - (e) A call goes only to a driver whose consent version names calls. Consent recorded under the current
    texts-only script never covers calls. [B1, B3, §6.2] **→ For company drivers, D-ORC121: the owner's
    attestation names calls; their number given for work is consent to work calls (FCC 24-17 asks prior express
    consent, not a separate kind).**
- **D-ORC73. Opting out works on every channel and is honoured at once.** FCC 26-67 has been in force since
  2026-11-25: any reasonable means, honoured within ≤ 10 business days, category-specific revocation allowed.
  - SMS STOP, a "stop" in the app, "stop calling" on a call (the voice assistant's `record_opt_out` webhook tool),
    and opt-out intent in any reply the worker reads all write `driver_message_optouts`.
  - Its `channel` CHECK gains `calls`.
  - All of these are honoured on the next action, not within 10 days.
  - When it is unclear whether a reply opts out, it is treated as an opt-out. [§6.4]
- **D-ORC74. One quiet-hours rule for SMS and calls: 9:00–20:00 at the truck's location** (`smsZonesFor`, already
  used by idle texts). That is stricter than the TCPA's 8:00–21:00. The driver line's org-time-zone rule
  (`driverLine.ts:129`) moves to it. App messages are not bounded. [§6.5]
- **D-ORC75. The call channel is built from zero; the measured Telnyx state is the starting point.** Today there
  are 0 assistants, 0 TeXML apps, no voice connection on either number, and a $19.69 prepaid balance. V1:
  - a voice connection + TeXML app on +1 877 503 0525
  - the assistant, with its first sentence "an automated assistant calling for Silvicom" (FCC 24-84 is a
    proposal, not yet in force; Texas already requires disclosure within 30 s)
  - outbound calls by `POST /v2/texml/ai_calls/{app}`
  - Ed25519 checked on every assistant webhook, reusing `telnyxSignature.ts`
  - the dynamic-variables webhook returns only that problem's facts, through a one-time token
  - `call.conversation.ended` / `conversation_insights.generated` become `communication_events`, with the kind
    CHECK gaining `answered · no_answer · busy · voicemail · completed`
  - a summary and the outcome are stored, never audio (recording off)
  - answering-machine detection: a voicemail asks for a call back and says nothing else
  - 1 call per problem, inside D-ORC74's hours [B2, §6]

### Proof, operations, schedule

- **D-ORC76. The replay and labelled set use what was recorded.**
  - The corpus is every idling run since P1 (2026-12-03): its recorded `act`/`verify` facts plus `idle_episodes`
    outcomes. That is ≥ 5 days by 12-08, and it grows.
  - A script exports ~40 recent `would_text` problems with their facts to a sheet, and the labeller (Q-ORC37)
    marks legit / message / what should have happened.
  - The Shadow comparison measures the outcome, not the words: did the engine go off within 15 min? The baseline
    without messages: 30% of ≥ 20-min idles end within 35 min on their own. [B5, §10]
- **D-ORC77. Operations before `on`.**
  - (a) One metric line per turn (tokens, cost, latency, stop reason, fallback, tool errors), beside K6b's tick
    line.
  - (b) Alarms on a fallback rate > 20 % in an hour, the budget at 80 %, and p95 turn time > 60 s.
  - (c) A runbook, `docs/runbooks/ops-workers.md`: what a problem's timeline means, what to do when the budget or
    fallback alarm fires, and the **kill-switch drill** (flip the org switch, prove zero sends within one tick,
    flip back), which is done once before each worker goes `on`.
  - (d) Retention: steps are append-only, kept as evidence. The full prompt is not stored; prompt version + tool
    inputs/outputs + facts hash reproduce it. Call audio is never stored (D-ORC75).
- **D-ORC78. Release order:**
  - W1a (migration) in Sun 12-06→07
  - W1 + I1 code in Tue 12-08→09 (Shadow from then)
  - `on` is a settings change, not a release. D-ORC59's ≥ 3 days of Shadow, counted from Wed 12-09 ~02:00 CT,
    end Sat 12-12. So **Fri 12-11 is possible only if the owner accepts ~2.5 days** (Q-ORC41); otherwise
    `on` is Sat 12-12 or Mon 12-14.
  - Missing the Tue train moves everything one release night later. The date moves; the Shadow floor is cut only
    by the owner's ruling.
- **D-ORC79. Tire sensors are bought only if their data reaches us through Samsara or a documented API**
  (preferred: Samsara, so the existing TPMS collector reads it). P3's migration renumbers past main's `0711`, and its
  edits to `idling/runtime.ts` and `samsaraGovernor.ts` are rebased onto I1 and lane M. [§9]

## 5. Worker 1 — Idling (target: on by ~2026-12-11)

**Measured on production 2026-12-03:** 597 idle episodes in 7 days (~85 a day), 504 of them ≥ 20 minutes,
295 ≥ 35 minutes. Engine state + GPS cover ~160 trucks a day for the whole day (our own idle engine; Samsara's
own idle events count every event twice and are not used). Outside air temperature reports from 176 trucks;
Samsara reports no reefer or APU readings at all (those come from McLeod and the equipment flags, declared for
193 of 195 in-service trucks). Production currently has 0 drivers with recorded text consent.

**(audit) What the gate already decides, 7 days to 2026-12-03:**
- 613 episodes: `held` 362, `watching` 118, `would_text` 133 (≈ 19 a day). Only the `would_text` ones wake the
  model (D-ORC68).
- `stale_position` held 229 episodes (37%), so a third of the episodes cannot be acted on (Q-ORC43).
- Of the ≥ 20-min episodes that ended, 30% ended within 35 min with no message; the median was 61 min. That is
  the baseline D-ORC58 compares against.

**Detector (code):** the existing idle episode tier (`idle_episodes`, ORC-P1's detector): engine running,
stationary, not in the shop, facts fresh, idle ≥ the policy minimum (20 min, IDLE-TEXTS D-IT1 — Q-ORC31).

**Read tools:** vehicle now (engine, speed, location, idle minutes, fuel level) · driver (who, HOS duty
status — sleeper berth, on duty, off duty — with its age, consent per channel, channels) · weather at the truck
(`airTemp`, read live) · stop context (McLeod: at a shipper or receiver, appointment window, trailer type) ·
equipment (APU, optimized idle) · this truck's and this driver's idle history (30 days) · the problem so far
(steps, messages, replies).
(audit) Most of these are already gathered by `gatherIdleFacts` (`orchestration/idleTextsFacts.ts`), and the tools
wrap that, not a copy. Wiring is new for: `trailer_type` (in `mcleod_dispatch_movements`, not in the facts),
`has_optimized_idle` (on `vehicles`, not read), and consent per channel (D-ORC72). The **DPF lamp is not collected
anywhere**, so there is no DPF tool until a read exists (Samsara reports `dpfLampStatus` for ~50 trucks).

**Action tools:** `messaging.notify_driver` (app + SMS in one action, D-ORC55, D-ORC65) · `messaging.call_driver`
(after lane V) · `escalate` (desk + bell to the truck's own dispatcher when linked, else the people D-ORC22
derives — Q-ORC32) · `record_opt_out` (D-ORC73) · `decide`.

**What the worker does:** decide whether this idling is legitimate (policy, Q-ORC31 as revised: the ruled
IDLE-TEXTS policy, read from its constants, with D-ORC69's fixed reason list) → if so, close it as legit with
the reason and the facts behind it. If not, message the driver (app + SMS): truck, place, minutes, "please
shut down, or reply with why". Recheck in 15 minutes (card bounds 10–30). Engine off → closed, resolved. Driver
replied → the worker judges the reason against the policy. No answer and still idling → the next rung (a call
once lane V is on; until then escalate at 30 minutes). Repeat idlers go in the weekly numbers (D-ORC58).

**Fallback rule:** `idleTextDecision` + the template text (D-ORC54). **Handover from IDLE-TEXTS:** one-way, as
D-ORC45 (kept): when idling is `on`, `idle_texts` stops sending; there is never a text from both. (audit: not
built yet, because P1 runs beside idle texts and nothing stops them, `idleTexts.ts:212-221`. It is an I1
deliverable.)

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

## 6b. Worker 3 — Repairs (planned 2026-12-06, built off)

Its own plan: `REPAIR-WORKER-PLAN.md` (D-RW1–D-RW20, Q-RW1–Q-RW10, steps RW-*). Two playbooks on this harness:
`repair_bills` (a shop's emailed bill → FleetPal work order, PO, invoice, attachment, completion — measured as work
a person types by hand ~140 times a month, after the fact) first, then `repairs` (a reported or detected truck
problem → the unit's breakdown case → research → can wait / shop now / tow). Nothing in §4–§6 changes; an engine gap
it finds is a lane K step (D-ORC60).

## 6c. Worker 4 — Broker mail (planned 2026-12-09)

`dispatch-loads/BROKER-MAIL-WORKER-PLAN.md`. It reads the broker mail the gateway stores:
- code sorts each message and matches its load by the broker's own number (McLeod `blnum`);
- the AI reads the text for the ask and the urgency;
- code gathers the load's facts, and the AI drafts the reply.

**Rebuilt 2026-12-10 as nine small workers joined by records (that plan's §11), the first chain of §13.**

It files a revised RC on an open lumper case by itself. The dispatcher sees one row per waiting load on
the Dispatch board, the load page and the rebuilt Broker mail page. It is built on this harness, from
shadow to on, with no new page (D-ORC57). Owner rulings R1–R4 and Q-BMW1–5 are in that plan.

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
  call is placed to an office test phone. (audit) The Telnyx side starts from zero, and the build list is
  D-ORC75. Calls need consent that names calls (D-ORC72e), and opt-out on a call is D-ORC73.
- **V2:** idling's third rung, then tires'. Later: calling a repair shop to confirm it can take the truck.

### 7.2 Consent and the carrier filing (lane M)

- The driver texting number **+1 877 503 0525 was verified on 2026-12-03** (Telnyx request 927fc6df…, use case
  "Mixed": training links and "driving work notices", e.g. an idle reminder; opt-in by verbal script recorded in
  360; 1,000 messages a month). Carrier registration is done.
- **CN0 (audit, critical path for idling `on`):** "Record verbal consent" on the driver's page, with the filed
  method, append-only evidence (D-ORC72a–b). Without it, no driver can be texted: production has 0 consent rows
  and the only path that records one is the training send.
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
| **ORC-W0** | K | This plan merged. The four pages leave the nav and the dashboard links. P2 #2931 and P2b #2946 closed. Lane R's page steps and K5's review steps stop. (audit) "Leave the nav" means each top surface gets a `parent`/`reachedFrom` and loses its `navIcons.ts` entry in the same PR (`check-surfaces.mjs:261-262`). The routes stay, so no waiver is needed. | — | Docs + one web PR; `lint:surfaces` green |
| **ORC-W1a** | K | (audit) **Migration only:** step `kind` gains `turn · tool · decide · fallback`; 0707's `ops_save_settings` replaced (D-ORC63). The coordinator merges it. | W0 | Matrix: the new kinds insert, the old ones still do; `act` saves without pilot/holdout/attestation; stale `from` still refused. **In the Sun 12-06→07 release** |
| **ORC-W1** | K | **The worker engine.** (audit: in `modules/ops/turn/**` + `lib` `runToolTurn`, D-ORC62/66/67/68/71) The card fields (D-ORC48); the read tool registry and its subject scoping (D-ORC49); the bounded tool loop in `lib/anthropic.ts` (manual Messages API loop, strict tools, caching, fallbacks, usage ledger); the turn inside the runner (wake → turn → actions through the existing executor path → `decide` → next wake); the harness order of D-ORC51; shadow semantics; the AI budget; the fallback hook (D-ORC54). No migration (W1a has it). | W1a on staging | Recorder tests: every D-ORC51 check refuses in order and the model sees which; a crash mid-turn replays no action; budget reached → fallback step; shadow never calls an executor; a held run never calls the model (D-ORC68); a `decide: resolved` without a newer fact is refused (D-ORC69); a digit outside a slot fails the frame (D-ORC70); a 10-min-old "on duty" holds (D-ORC71); the per-turn metric line is written (D-ORC77a) |
| **ORC-W2** | K | Wakes from outside: an inbound SMS or app reply, a call ending, a person approving — each wakes the problem's run at once instead of at the next recheck. | W1 | Test: a reply wakes the run within one tick; a STOP never wakes it to act |
| **ORC-I0** | P | (audit) The replay corpus exporter and the labelling sheet (D-ORC76): every recorded idling run since P1 → fixtures; ~40 `would_text` problems → a sheet for Q-ORC37's labeller. Needs no engine. | — (starts day 1) | Fixtures load in `lint:agent-fixtures`; sheet sent to the labeller by Mon 12-07 |
| **ORC-I1** | P | **Idling worker:** card, `prompt.v1.md`, read tools (§5), `notify_driver` (app + SMS in one action, with lane M), escalation, fallback = `idleTextDecision`, handover from IDLE-TEXTS (D-ORC45), replay fixtures from 2 recorded weeks, the labelled set (Q-ORC31 policy). | W1 (tools can start on the contract day 1) | Replay + labelled set pass (D-ORC59 (1), (3)); (audit) the D-ORC45 handover is built and tested: idling `on` → `idle_texts` sends nothing |
| **ORC-CN0** | M | (audit) **"Record verbal consent" on the driver's page** + the new append-only consent table (D-ORC72a–b, new table: exempt from ordering) + `messaging.notify_driver` (D-ORC65). Critical path. | — | Matrix: consent rows append-only, a revocation is a new row; a driver without a texts grant is never texted, one without a calls grant never called |
| **ORC-CN1** | M | Consent form (texts + AI calls) and link (the applicant signing pattern: token link → public route → append-only evidence; own tables). **CN2** filing amendment submitted the same day; the form is live only once CN2 is verified. | CN0 | Matrix as CN0; e2e-apply spec of the form |
| **ORC-I2** | P | Idling released in **Shadow** on production; daily comparison in the email. | I1, release | 3 days of Shadow numbers (D-ORC59 (2)) |
| **ORC-I3** | — | Owner switches idling **on** (drivers with consent; everyone else gets a desk problem only when escalated). | I2 + consent rows | D-ORC58 numbers, week 1 |
| **ORC-V1** | V | Telnyx AI call channel, Shadow to an office phone (§7.1, D-ORC75). Owner first: auto-recharge (Q-ORC39). | W1 contract; CN0's table for the calls grant | Recorder test (unsigned webhook 401; token reads only its problem; "stop calling" writes the opt-out) + one live test call |
| **ORC-T1** | P | **Tires worker:** P3's detector + baselines (migration, renumbered past `0711`, D-ORC79) + card + tools (§6) + replay over the readings recorded since its collector starts (raw readings are not stored, v1 §9) (dropouts never fire). | I1 merged | Replay; Shadow 3 days; then on |
| **ORC-C5** | C | Worker timeline on the desk row. | W1 step shapes | e2e-apply spec on the desk |
| **ORC-R5** | R | D-ORC58's numbers in the daily email; the Automations card on Settings (Q-ORC36). | W1 | Figures equal the step records (test) |
| **ORC-O1** | K | (audit) D-ORC77: alarms, the runbook, the kill-switch drill done once on production and logged. | W1 | Drill log entry before I3 |
| **ORC-W6** | K/R | Delete the four pages' code and the review/promotion UI once nothing links to them; a later release drops only `ops_reviews`' writer functions once W6 is released — both tables stay (D-ORC113). | W0 + a release | `lint:surfaces` green with the surfaces removed |
| **ORC-M5** | M | `chat.post_problem` + the chat wake (D-ORC61). | W2, office on 360 Chat | e2e: a worker post, a reply wakes the run |

**Calendar to the target (Thu 2026-12-03 → Fri 2026-12-11), (audit) corrected to the release train:**
- Fri 12-04: W0 merged. W1a opened and merged. I0, CN0 and V1 start. The owner rules on Q-ORC37–Q-ORC41.
- **Sun 12-06→07 release: W1a (migration) on production**, if the owner approves the release PR.
- Mon 12-07: W1 merged; CN0 merged; I0's sheet goes to the labeller. The office starts recording verbal consent
  as soon as CN0 is on production (Mon 12-07→08 release).
- Tue 12-08: I1 merged → **Tue 12-08→09 release: idling in Shadow.**
- Wed 12-09 – Fri 12-11: Shadow comparison, labels checked, kill-switch drill (O1). **`on` on Fri 12-11 only if
  the owner accepts ~2.5 days of Shadow (Q-ORC41); otherwise Sat 12-12 / Mon 12-14**, for drivers with a recorded
  consent only. T1 starts Wed 12-09 and follows the same path the week after.
- Risks named: a slip of any train moves the date by a release night. Idling `on` reaches only consented
  drivers, so CN0 plus the consent drive (Q-ORC38) is the critical path, not the engine.

**Lanes in flight on 2026-12-03 and what they do now:** lane K stops K5/K6 follow-ups on promotion and review
and builds W0–W2. Lane P finishes nothing more on P2/P2b and builds I1, then T1. ORC-P3's chat stops before its
playbook gate and keeps the collector, baselines, episodes and detector as T1's start (§6). Lane R stops R2/R2b
and builds R5 after W1. Lane M builds CN1 and the two-channel send, then M5. Lane C continues with the other
person (§7.3). A new lane V builds V1.

### 8.2 Lanes and the files they own (audit: v2 pointed at v1 §8.2; this table replaces that pointer)

| Lane | Owns (writes) | Reads, never edits |
|---|---|---|
| K engine | `apps/api/src/modules/ops/**` (incl. `turn/**`), `apps/api/src/lib/anthropic.ts`, `packages/shared/src/ops/*.ts` except `playbooks/**`, ops migrations | everything else |
| P workers | `apps/api/src/orchestration/playbooks/**`, `packages/shared/src/ops/playbooks/**`, `prompt.v<N>.md`, fixtures | `modules/ops/**` (an engine gap is a K step, D-ORC60) |
| M messaging + consent | `apps/api/src/modules/messaging/**`, `lib/sms.ts`, `routes/webhooks.ts` SMS path, `modules/samsara/lib/samsaraGovernor.ts`, consent tables and form | — |
| V calls | `apps/api/src/modules/messaging/voice/**`, the Telnyx voice webhook route, `messaging.call_driver` | M's consent/opt-out readers |
| C desk (another person) | `apps/api/src/modules/followups/**`, the desk UI | step records |
| R email + settings card | `apps/api/src/modules/insights/briefings/**`, the Automations card | step records |

Two lanes never edit one file in the same day; when they must, the later one rebases (P3's edits to
`idling/runtime.ts` and `samsaraGovernor.ts` are the known case, D-ORC79).

### 8.3 Blockers (named, not routed around; evidence in the audit log §1)

| # | Blocker | Removed by | Owner action? |
|---|---|---|---|
| B1 | No driver can be texted: 0 consent rows; no way to record verbal consent; the ledger has never carried a message | CN0 + consent drive | Yes, Q-ORC38 |
| B2 | Calls: no voice connection, assistant or TeXML app; $19.69 prepaid | V1 + auto-recharge | Yes, Q-ORC39 |
| B3 | Existing consent does not cover calls | Amended script (Q-ORC34) + per-channel grants (D-ORC72) | Yes, Q-ORC34 |
| B4 | Step kinds must exist on production before W1's code | W1a in the Sun 12-06→07 release | Release approval |
| B5 | No labeller, no 2-week corpus | I0 + Q-ORC37 | Yes, Q-ORC37 |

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
  **(audit) Revised recommendation: the ruled IDLE-TEXTS policy, unchanged, read from its constants.** The figures
  above would have overruled Q-IT8 without anyone noticing. The code says 20–85 °F for everyone, the sleeper
  < 35 °F (not 20 °F) without APU, at the driver's own stop 60 min, yard 30 min, break 35 min, first text at
  20 min. "DPF regeneration" is dropped until a DPF read exists (D-ORC69). Candidates: (a) the ruled policy,
  unchanged (recommended: one policy for the fallback rule and the worker); (b) the figures above, which needs
  the owner to re-rule Q-IT8; (c) let the worker judge freely, which is refused because nothing could check it.
- **Q-ORC32. Who gets the idling escalation at 30 minutes.** **→ Ruled D-ORC117 (2026-12-05): the truck's own dispatcher first, the role after the rung's minutes or at once.** Recommend: derived as D-ORC22 (the dispatch
  section's people on the notification route). If McLeod tells us the truck's own dispatcher, that person first
  — measured in I1 before it is built.
  **(audit) Measured, and the recommendation stands with its source named:** reuse `placardApproverFor`
  (`loads/placardApprover.ts:15-40`: truck → open load → McLeod dispatcher → `tms_dispatchers.user_id`). All 132
  open loads name a dispatcher; 67 (51%) resolve to a 360 user (9 of 20 dispatchers linked). When none is linked,
  the role route applies. `notification_routes` has 0 rows, so the role route is the role defaults until the
  office sets routes. The gap closes by Q-ORC42, not by a guess.
- **Q-ORC33. May the tires worker tell a driver to pull over safely without a person approving it first?**
  Recommend yes: waiting for an approval is the larger risk; the escalation goes out in the same turn.
- **Q-ORC34. The consent form's words** (texts + AI calls). Recommend: the filed verbal script's wording
  extended by one sentence for calls, shipped now, and sent to counsel (v1 Q-ORC4) in the same week.
  **(audit) Now also the VERBAL script's words, because it is the only consent we can collect before 12-11.**
  The sentence to add: *"…and may we also call you at this number with an automated assistant about the same
  notices?"* A yes is recorded as a separate calls grant (D-ORC72e). Candidates: (a) add the sentence now
  (recommended; voice calls are not in the carrier's text filing, so it is a consent wording change, not a filing
  change); (b) texts only until counsel, so calls start later; (c) ask calls in a second conversation, which asks
  drivers twice.
- **Q-ORC35. The AI budget and model.** Recommend: `claude-opus-5-5` at `medium` effort; a cap of $25 per org
  per day for all workers together (estimate for idling: ~85 problems a day × ~$0.10–0.20 ≈ $9–17 a day;
  measured in the first Shadow week, then set).
  **(audit) Re-estimated at the real price** ($4/$20 per MTok, cache reads $0.20): ≈ $0.13 a turn. Without
  D-ORC68, 85 × 3 turns ≈ $33 a day, above the cap on day 1; with it, ≈ 19 × 3 ≈ **$7–8 a day**. The $25 cap
  stands, and leaves room for tires. A cheaper model for a worker only by the owner's decision after
  that week.
- **Q-ORC36. Where the switches live.** Recommend: one "Automations" card on the existing Settings page, one row
  per worker (switch, vehicle list, budget used today), standard components only.

### Added by the 2026-12-03 audit

- **Q-ORC37. Who labels the ~40 idling problems, and by when?** Candidates: (a) the safety/dispatch lead the owner
  names, by Wed 12-09 (recommended: they know which idling is legitimate); (b) the owner; (c) no labels, so
  D-ORC59 (3) is dropped and `on` rests on the replay and Shadow alone. I0 sends the sheet on Mon 12-07.
- **Q-ORC38. The consent drive: who reads the script, to whom, by when?** Candidates: (a) dispatchers on their
  normal calls, starting with the 30 drivers with the most idle hours in the last 30 days (recommended:
  everything sent reaches only consented drivers, and these drivers cause most of the cost); (b) the safety lead
  calls everyone; (c) wait for CN1's web form, which waits on CN2's re-verification and moves `on` past mid-December.
- **Q-ORC39. Telnyx funding.** The account is prepaid at $19.69 with no credit. Candidates: (a) auto-recharge,
  e.g. top up $100 when below $25 (recommended: sends must never fail on balance); (b) a manual top-up per month;
  (c) a credit line from Telnyx.
- **Q-ORC40. Is production's `TELNYX_API_KEY` valid?** The one in `apps/api/.env` returns 401; the CLI's works.
  Nothing automated has ever sent, so production may hold the stale one. Recommend: the M lane checks it on the
  production host with a read-only Telnyx GET before CN0 is used, and rotates it in the host's secrets if it
  fails. This is not a code change.
- **Q-ORC41. May idling go `on` after ~2.5 days of Shadow (Fri 12-11), or wait for the 3 days D-ORC59 asks
  (Sat 12-12 / Mon 12-14)?** Candidates: (a) wait, `on` Mon 12-14 with the office present (recommended: the first
  `on` day should be a weekday with people at the desk, and 3 days include a weekend night); (b) Fri 12-11 at
  2.5 days; (c) Sat 12-12.
- **Q-ORC42. Link the 11 McLeod dispatchers with no 360 user.** Recommend yes, by the office in Settings, before
  idling `on`, so escalation reaches the truck's own dispatcher for 100% of open loads, not 51%.
- **Q-ORC43. 37% of idle episodes are held for a stale position (`POSITION_FRESH_MS` 2 min).** Candidates:
  (a) measure in the Shadow week whether it is our poll or Samsara's gateway, then decide (recommended); (b)
  loosen the bound to 5 min now, which weakens "stale data never acts" (D-ORC6) without a measurement.
- **Q-ORC44. Tire sensor purchase.** Recommend: the vendor must deliver readings into Samsara (as the 2027
  Internationals' TPMS does) or through a documented API with per-tire pressure + temperature + timestamp; a
  vendor that offers only its own app is refused, because every such vendor becomes a new collector (D-ORC79).

### Owner rulings, 2026-12-03 evening (D-ORC80–D-ORC86, Q-ORC45–Q-ORC46)

Miki answered the audit's list in one message. Each answer is recorded as a decision; where an answer moves a
date or a step, the decision says how. Log: `orchestrator-log/2026-12-03-owner-rulings-evening.md`.

- **D-ORC80. Consent comes by a signed web portal sent to every driver (Q-ORC38 → its candidate (c), chosen).**
  **→ Narrowed by D-ORC121 (2026-12-07): company drivers' existing consent is recorded by the owner; the form is for
  owner-operators' drivers.**
  Every driver gets a link and signs, built on the applicant signing pattern (token link → public route →
  append-only evidence). So **CN1 is now the critical path**, and CN0 shrinks to its evidence table (D-ORC72b),
  `notify_driver` (D-ORC65), the `calls` opt-out channel (D-ORC73) and the quiet-hours rule (D-ORC74).
  - The +1 877 503 0525 filing names a verbal opt-in. A consent the filing does not describe is not one the
    carrier accepts, so the form is used for texts only once **CN2's amendment is verified** (D-ORC72d stands).
  - CN2 is submitted the day CN1's form can be screenshotted (the filing asks for opt-in screenshots). Both
    earlier verifications took about five days (833: submitted 09-25, verified 09-30), so a CN2 sent Fri 12-04
    lands around Wed 12-09 — inside D-ORC83's date, with two working days to spare, not more.
  - Whether the "Record verbal consent" button is still built as a bridge is Q-ORC45.
- **D-ORC81. The calls sentence is added (Q-ORC34 → (a)).** The form's words, and the verbal script if Q-ORC45
  keeps it, ask texts and calls as two separate grants (D-ORC72e unchanged).
- **D-ORC82. Telnyx is proven able before billing is settled (Q-ORC39 → deferred behind a new step V0).** Lane V
  first answers, from Telnyx's documentation and read-only API calls only: an outbound AI call with per-call
  facts (dynamic variables), answering-machine detection, signed webhooks, a tool the assistant calls for
  "stop calling", call outcome events, no audio stored, per-minute price. No purchase, no connection, no
  assistant created in V0. V1 starts only on V0's yes; funding (auto-recharge or not) is ruled then.
- **D-ORC83. Idling goes `on` Mon 2026-12-14 (Q-ORC41 → (a)),** on the owner's condition that every step before
  it is finished: W1, I1, the Shadow days, O1's kill-switch drill, and consent rows that exist. If one is missing
  on 12-14 the date moves; the condition is not waived.
- **D-ORC84. Dispatchers create their own 360 logins within days (Q-ORC42 → yes, by the office).** A new login
  does not by itself fill `tms_dispatchers.user_id`, which is what `placardApproverFor` reads — lane P checks
  whether anything links them and, if nothing does, that link is a named gap before `on`, not a hand-made list.
  The 51% share is measured again before I3.
- **D-ORC85. Tires start with trailers, on the Samsara ATIS cables (Q-ORC44).** The 121 trailers' ATIS lamps
  already reach us through Samsara, so T1 reads them with no new vendor. The trucks half is Q-ORC46.
- **D-ORC86. Releases do not wait for the night train.** Each orchestrator step is released the day it merges,
  through the off-train path (refresh the candidate, owner approves and dispatches). D-ORC78's ORDER is kept —
  W1a released before any code that writes its kinds — only the wait is gone. Effect, measured honestly: W1a
  can reach production Fri 12-04 instead of Sun 12-06, which removes B4 two days early; Shadow still starts when
  I1 merges and is released (target Tue 12-08), so D-ORC83's date does not move earlier unless I1 does.

Still open after the rulings:

- **Q-ORC37 (re-asked in plain words). Who reads ~40 past idling cases and marks each one?** For each case the
  sheet shows the truck, where, how long, the temperature and what the system wanted to do; the reader marks
  "fine, leave it" or "should have been texted", and what should have happened. ~1 hour, by Wed 12-09. It is the
  only check that the AI's judgement matches the office's before it texts anyone (D-ORC59 (3)). Candidates: (a) a
  dispatcher or the safety lead who knows the drivers (recommended); (b) Miki; (c) skip it, so `on` rests on the
  replay alone — refused, nothing would check the judgement.
- **Q-ORC45. Is "Record verbal consent" still built as a bridge?** Candidates: (a) yes — a small button on the
  driver's page that matches today's filing, so a slow CN2 does not leave 12-14 with zero consented drivers
  (recommended; ~half a day, same evidence table); (b) no — portal only; if CN2 is not verified by ~12-11, `on`
  reaches nobody and D-ORC83's date moves.
- **Q-ORC46. Trucks' tires — the owner's answer was cut off ("trucks we will monitor we…").** Candidates: (a) the
  57 trucks with TPMS through Samsara now, the rest when sensors are bought under D-ORC79 (recommended); (b)
  trucks wait for the sensor purchase; (c) something else the owner meant.

### Owner rulings, 2026-12-04 (D-ORC87–D-ORC90, Q-ORC47)

Log: `orchestrator-log/2026-12-04-owner-rulings.md`.

- **D-ORC87. The verbal-consent button is built (Q-ORC45 → (a)).** CN0 adds "Record verbal consent" on the driver's
  existing page, writing the same append-only table with method `verbal`, texts and calls as separate grants
  (D-ORC72, D-ORC81). It covers the CN2 review window, so 12-14 does not depend on the carrier's speed.
- **D-ORC88. The coordinator drafts the labels; a person confirms (Q-ORC37).** The owner asked Claude to label.
  A model labelling the cases a model will later decide is a check of the AI against itself, which D-ORC59 (3)
  exists to avoid. So the labels are a draft (`idling-label-sheet-2026-12-04-claude-draft.xlsx`, outside the repo
  — it holds real names): 28 "should have been texted", 3 "fine to leave it", 5 "not sure". A dispatcher or the
  safety lead confirms or overrides them — the 8 that are not "texted" first, ~10 minutes — before I1's labelled-set
  test counts. Two findings for I1: short on-duty stops (cases 3, 23) and a CAT scale (28) are texts the ruled
  policy sends that the draft judges noise; and three trucks with an APU idled 2–5 h.
- **D-ORC89. Trucks are monitored with what they have (Q-ORC46 → (a), corrected).** The owner's 12-03 sentence was
  complete ("trucks we will monitor with what we have"); the audit's "cut off" was a misreading. Measured
  2026-12-04 (Samsara `/readings/latest`, read-only): 70 assets ever sent per-tire pressure, 57 in the last 24 h,
  65 in 7 days, all 2027 Internationals (63) and Freightliners (5) + 2 unnamed, of ~254 Samsara vehicles; 10 show
  a 0-psi position (dropout, never a flat). T1 covers those trucks' pressure + the ~121 trailers' ATIS lamp, buys
  nothing, and adds trucks as factory-TPMS units join the fleet.
- **D-ORC90. Telnyx billing waits for a working call (Q-ORC39).** V0 (PR #2986) answered yes on all seven points.
  The owner rules funding only once an AI call is shown to work — so the next step is Q-ORC47.
- **Q-ORC47. May lane V create the Telnyx voice app, attach +1 877 503 0525 and create the assistant (recording
  off), and place ONE test call to an office phone?** Cost: creation is free; the call is cents from the $19.68
  balance. It proves V0's two unconfirmed points (signed tool webhooks; a summary with retention off).
  Candidates: (a) yes, each Telnyx write confirmed with the owner as it happens (recommended); (b) wait for W1 and
  CN0, so the test call is the first Shadow call (later by ~3 days).
- **D-ORC91. The Telnyx test call goes ahead (Q-ORC47 → (a), owner 2026-12-04).** Lane V creates the voice app,
  attaches +1 877 503 0525, creates the assistant with recording off, and places one call to an office phone. Each
  Telnyx write is shown to the owner before it is made. Funding is ruled after the call (D-ORC90).

### Coordinator rulings on the owner's delegation, 2026-12-04 (D-ORC92–D-ORC95)

On 2026-12-04 the owner delegated the open choices ("decide based on best practices and analysis"). Each one
follows the recommendation that was already on the table, and each names what would reverse it.
Log: `orchestrator-log/2026-12-04-coordinator-rulings.md`.

- **D-ORC92. Idling cases go on the dispatch desk (Q-ORC48 → (a)).** Raised by lane P in I1: Q-ORC32 escalates
  to the truck's own dispatcher, but D-ORC41 put idling cases on the maintenance desk, which dispatchers cannot
  open, and the escalation-reachability gate refused it. A case belongs with the people who can act on it, and
  for a driver still idling 30 minutes after the message that action is a phone call, which is dispatch's job.
  (b) would widen a permission so that one escalation can reach someone (least privilege runs the other way),
  and (c) reverses Q-ORC32 for no gain. The Idling tab's stop list stays where it is. The desk routing is in lane C's
  file (`modules/followups/**`), so lane C makes that one-line change or agrees to it; P wires the escalation
  rung on top. This replaces D-ORC41 for idling only.
- **D-ORC93. CN2 is filed for a third toll-free number; +1 877 503 0525 is not amended (option (b) of the CN2
  draft).** Amending a verified toll-free filing puts the number back under review, and it sends nothing for
  about five days (Telnyx's guide). That would switch off the only driver line in the week idling goes on. A
  new number filed for the signed form plus the spoken script costs ~$1 + $1/month and keeps 877 sending
  throughout. One owner act: buy the number (Claude does not spend money). The line learns which number a
  consent came through (lane M, small). Two numbers per driver for a while is the accepted cost.
- **D-ORC94. Staging gets no Telnyx key.** A staging key would let staging text real phones from production's
  numbers. Texting and calls are tested on production against the owner's own phone, as the V test calls were,
  and never from staging. `OUTBOUND_ALLOWLIST` is a second guard, not a reason to add the key.
- **D-ORC95. V1 proceeds, and Telnyx is funded by auto-recharge (Q-ORC39 → (a)).** The test calls on 2026-12-04
  (PR #3003, 9 calls) proved both of V0's open points: the "stop calling" tool's requests are signed and verify
  with `telnyxSignature.ts`, and the summary arrives with retention off. Each call cost 6–13 ¢. D-ORC90's condition
  is met. A prepaid balance that runs dry fails texts and calls silently, which is the failure D-ORC73's opt-outs
  and quiet hours least tolerate. Recommended setting: top up $100 when the balance falls below $25. That is an
  owner act in the Telnyx portal (billing). V1 still waits on W1's turn step and CN0's calls grant on main.

### Coordinator rulings from the 2026-12-04 quality audit (D-ORC110–D-ORC112)

Evidence: `orchestrator-log/2026-12-04-quality-audit.md`.

- **D-ORC110. Shadow runs the whole check order and stops only at the executor.** D-ORC51 listed the switch third,
  which in Shadow would skip stale data, driving, consent, quiet hours, limits and the frame check, so Shadow would
  measure a different policy from `on`. Every check runs in Shadow, and the would-be action is recorded with the
  check that would have stopped it. This amends D-ORC51's order for Shadow only.
- **D-ORC111. Shadow days count only from the release that carries W1 with its §8 recorder tests and the audit's
  A1/A2.** `on` (D-ORC83, Mon 12-14) additionally needs B1–B9 of the audit closed. If any is open on 12-14, the date
  moves (D-ORC83's condition), it is not waived.
- **D-ORC112. Labels count only when a person confirmed them.** Claude's draft (D-ORC88) is stored unconfirmed, all
  36; the labelled-set test scores the fixed rule and the worker and gates on the contested and held cases, so a
  worker that always messages cannot pass.
- **Q-ORC52. Do `ops_reviews` and `ops_promotions` get dropped at all?** (numbered Q-ORC49 when raised; lane V already
  held Q-ORC49–51, `orchestrator-log/2026-12-04-ORC-V1-*.md`, so it was renumbered; raised by RED in ORC-W6, 2026-12-05;
  `orchestrator-log/2026-12-05-orc-w6-delete-pages.md`). ORC-W6 assumed the DROP is cleanup once the review UI is gone.
  It is not, on two counts. (1) `ops_promotions` is written by the running engine: the harm breaker records each trip
  there (0703 `ops_trip_breaker`, read back by the tick to open its case) and the settings writer records each mode
  change (0714). (2) Both tables are pinned in `RETENTION_FORBIDDEN` as evidence, and a DROP deletes real production
  rows. Candidates: (a) keep both: `ops_reviews` frozen (no writer, its functions dropped), `ops_promotions` kept as
  the breaker's and the switch's ledger; (b) move the breaker and the switch history to `ops_action_events` and the
  audit log, then drop both after an export the owner keeps; (c) drop `ops_reviews` only, after an export. **Recommend
  (a):** neither table costs anything at its size, the breaker's record has a working home, and a DROP of evidence is
  the audited, explicit act the repo's rules reserve for the owner. Under (a) ORC-W6's later DROP step becomes
  "drop `ops_record_review` and the sample function".
- **D-ORC113. Both tables stay; no DROP TABLE (Q-ORC52 → (a), coordinator 2026-12-05 under the owner's best-practice
  delegation).** `ops_reviews` is frozen: nothing writes it after ORC-W6, and a later release drops only its writer
  functions, `ops_record_review` and `ops_record_review_sample` — never the table, which keeps its rows as evidence in
  `RETENTION_FORBIDDEN`. `ops_promotions` stays as the harm breaker's (0703 `ops_trip_breaker`) and the switch's
  (0714 `ops_save_settings`) ledger. ORC-W6's "drop `ops_reviews`/`ops_promotions` a release later" is replaced by
  that function drop.
- **D-ORC118. Three full Shadow days, and none of them may show a wrong fact (coordinator 2026-12-05, on the owner's
  delegation: "make sure we are working really precise ... we don't want to call or text drivers with wrong and
  incorrect data").** The owner asked whether Shadow could be shortened to one day or skipped; the coordinator chose
  to keep D-ORC111's three days (`OPS_SHADOW_DAYS_NEEDED = 3`, unchanged), first eligible `on` Tue 12-08, and adds a
  precision bar the count alone does not give:
  1. Each Shadow day's comparison (ORC-I2, lanes P + R) is read by the coordinator, and **every** stop where the
     worker and the old rule disagree is explained in that day's log entry.
  2. A **wrong-fact case** is any would-be text or call whose driver, truck, place, idle minutes or duty status does
     not match the records at that moment (wrong pairing, stale reading, another driver's truck). The bar is **zero**.
     One wrong-fact case stops the count; the cause is fixed and released, and the three days start again from that
     release.
  3. Calls stay on the office phone (`VOICE_SHADOW_TO`) until idling texts have run `on` for three days with zero
     wrong-fact cases; then the owner is asked about calls separately.
  4. `on` still needs D-ORC112's person-confirmed labels and the consent rows (D-ORC83). The owner moved both to
     after the build (2026-12-05), so the switch date follows them; it is not waived.
  - *Applied 2026-12-06:* the first production run of the check (#3084, `orchestrator-log/2026-12-05-ORC-I2-wrong-fact-check.md`)
    found 4 wrong-fact cases on 12-05 — 3 duty statuses where Samsara's live HOS clock said on duty while the ELD
    log said off duty, and 1 position about 2 minutes old by the time the turn acted. 12-05 is not a Shadow day.
    The count restarts from the release carrying lane K's two rail fixes (duty: the two sources must agree, else
    hold; position age re-measured at action time, not at gather).
- **D-ORC119. "One call per problem" is keyed on the run, not on a desk case (coordinator 2026-12-06, on the owner's
  delegation).** PURPLE found (`orchestrator-log/2026-12-05-ORC-I-calls-rung-blocker.md`) that V1's dialer keys
  "already called" and "rung 3: messaged with no reply since" on `caseId`, while an idling problem has no case until it
  escalates, and its messages carry `case_id = null`. Candidates: (a) open a desk case for every idling run at its
  first message; (b) key both dialer checks on the run (`communications.run_id`, 0719), the problem's own id; (c) pass
  the run id in the case-id field. (c) is a workaround and is refused. (a) puts every messaged truck (~19 a day) on the
  dispatch desk before a person is needed, which is the noise D-ORC92 and D-ORC117 exist to avoid. **(b) is chosen**:
  the run IS the problem, both checks read the ledger's own `run_id`, the desk still sees a case only on escalation,
  and a call made inside a case (later workers) keeps `caseId` as an optional second key. Lane V changes the dialer
  and contract (code only, no migration); lane P then wires the rung with `runId` required and `caseId` optional.

- **D-ORC119. An applicant's own email counts as typed in 360 (Q-ORC53 → (a), 2026-12-06).** Applicant rows carry
  `email_source = 'manual'` (0726 backfills the 5 made before 0724; 0594's office correction stamps it), so
  McLeod's hire keeps the whole address rather than its 28-character copy. Detail and measurements:
  `orchestrator-log/2026-12-05-ORC-EM-driver-email.md`.

### Driver email the consent form can trust (lane ORANGE, D-ORC114–D-ORC116, Q-ORC53)

Evidence and steps: `orchestrator-log/2026-12-05-ORC-EM-driver-email.md`.

- **D-ORC114.** An office email correction claims the email field only (`drivers.email_source`, 0724); the sweep
  never overwrites it and fills it when 360 has none. SEND-PAPERS-PLAN Q-PS1 → (a).
- **D-ORC115.** One "looks cut off" rule in `@silvicom/shared` (`driverEmail.ts`): a cut well-known domain from any
  source, or a McLeod value at its 28-character limit. Page, list, PATCH and consent send all call it.
- **D-ORC116.** "Email to fix" is a Drivers list filter, not a page.
- **Q-ORC53.** Does an applicant's own email count as typed in 360? Recommend yes (the log has the candidates).

### Who an idling escalation reaches first (lane C, D-ORC117)

Evidence and steps: `orchestrator-log/2026-12-05-ORC-C5c.md`, `orchestrator-log/2026-12-05-ORC-C6.md`.

- **D-ORC117. The truck's own dispatcher first, then the role (Q-ORC32 "that person first", coordinator ruling
  2026-12-05).** An idling escalation goes first to the truck's own dispatcher ONLY (`idlingEscalationTarget`:
  truck → load → McLeod dispatcher → `tms_dispatchers.user_id`). If nobody has acted on the case (a
  `follow_up_actions` row with a person, 0695's own test) within the ladder's first-rung minutes after that
  dispatcher was told, the ladder widens to the whole dispatch role. It goes to the role AT ONCE when there is no
  own dispatcher, that dispatcher has no linked 360 login, or that login has not signed in for 14 days. The sign-in
  is read from Supabase's own record (`last_sign_in_at`): no new list. Built as `ownerFirst` (followUpEscalation.ts
  rule 5c): the first rung becomes an `owner` rung and a `widen` rung, each written and said in the case's history.
- **Blocker (owner: staging data, not lane C).** Staging has no McLeod dispatchers, fleets or loads (measured
  2026-12-05: 0 `tms_dispatchers`, 0 `tms_fleets`, 0 `loads`, 0 trucks with a McLeod fleet code). So every staging
  truck resolves to "no load", and only the role path can run there. D-ORC117's own-dispatcher path cannot be proven
  on staging until staging carries McLeod data, through the collector or an anonymised seed, whichever the staging
  data owner chooses. It is NOT seeded around: the proof is the unit tests on production-shaped rows and a read-only
  production check after the release. Production, the same day: 7 of 8 dispatcher-role logins and 9 of 18 active
  McLeod dispatchers are linked; 80 of 159 open loads (50%) resolve to a person; 4 of the 9 linked logins signed in
  within 14 days.

### Idling labels from the record (D-ORC120, Q-ORC54)

Evidence: `orchestrator-log/2026-12-06-ORC-I-outcome-labels.md` (built in #3104), ruling in
`orchestrator-log/2026-12-06-owner-ruling-q-orc54.md`.

- **D-ORC120. The labelled set is read from what each truck did (Q-ORC54 → (a), owner 2026-12-06).** Supersedes
  D-ORC112's "labels count only when a person confirmed them" and closes Q-ORC37. A would-text stop that stopped on
  its own (engine off or moved) within `STOPPED_ON_ITS_OWN_MIN` (15, D-ORC76's Shadow measure) is "fine to leave
  it"; one still idling `IDLE_CALL_AFTER_TEXT_MIN` (30, D-IT12) after the would-text "should have been texted";
  between is not scored; a stop IDLE-TEXTS really texted gets no label. The bar (`clearsBar`): no held stop
  messaged, **no stop that kept idling past 30 min left alone**, and agreement on the outcome labels at least the
  fixed rule's. D-ORC59 (3)'s 90% is reported, not gated: an outcome "leave" says a text was unnecessary, not wrong
  to send, and the costly error — missing a truck that idles another half hour — has a bar of zero. Claude's draft
  (`labels.json`, D-ORC88) stays as history and as the CONTESTED report; a person reading it is welcome, not a gate.
  Measured on the 36-stop corpus: 26 message / 7 leave / 3 unsure; the rule and idling@4 both 26 of 33, none
  missed, so both clear the bar. D-ORC118 §4's label condition is met; `on` still needs three clean Shadow days
  (D-ORC118) and the consent rows (D-ORC83). Open for the worker, not a gate: it texts the 7 trucks that stopped on
  their own; sparing them without missing one is how a later prompt beats the rule.

### Company drivers' consent is already given; the owner records it (D-ORC121, Q-ORC55)

Evidence and the research: `orchestrator-log/2026-12-07-orc-cn-employment-attestation.md`.

- **D-ORC121. A company driver's consent is the one they already gave; the owner records it, and the signed form is
  for owner-operators' drivers (owner 2026-12-07).** The owner: "we are not sending them promotional and advertising
  messages … they are all company employees … this is part of internal communication"; "we have oral consent from all
  drivers already … all load information they are already receiving in SMS"; "only drivers that are driving for owner
  operators are 1099, so we can send the consent forms to them". Narrows D-ORC56/D-ORC80 (the form goes to every
  driver) and D-ORC72e/D-ORC81 (calls need their own yes) for company drivers only; both stand for everyone else.
  - **Why it is consent.** For texts and calls about the driver's work, never marketing, the TCPA asks for prior
    express consent, which may be oral; a number given to the employer for the work is that consent for calls closely
    related to it (FCC 1992 order; the 2015 order's "closely related"). Written consent is the telemarketing rule
    (47 CFR §64.1200(a)(2)). An AI voice is an "artificial voice" (FCC 24-17), so it needs prior express consent, the
    same kind, not a separate one. A plain text from a stored list is likely not an autodialer call at all after
    *Facebook v. Duguid* (2021). Opting out still works on every channel (D-ORC73).
  - **What is built.** "Record existing consent" on the Drivers list, the admin's alone (`drivers.consent-attestation`).
    It names every active driver: company drivers to record; owner-operators' drivers (`drivers.driver_type`, else
    the carrier's default) apart, for the form; no number; said no. The owner confirms one statement
    (`DRIVER_EMPLOYMENT_ATTESTATION`), and each company driver gets an `attested` grant per channel (0730) with the
    owner as `recorded_by`, then the line's agreement with the same words. It never overrides a STOP or a revoked
    channel. The bulk form send now skips anyone already agreed, so after the attestation it reaches the 1099 drivers.
  - **Why `attested` and not `verbal`.** A `verbal` row says the office read the filed script to the driver. Nobody
    did, so writing one would be false evidence in an evidence table.
  - **The carrier filing (the one constraint the law does not set).** +1 877 503 0525's filing names a spoken opt-in
    recorded in 360. An attested grant is oral consent recorded in 360, but not the script read. Attested company
    drivers are texted from the 877 now, by the owner's direction; the remaining risk is a carrier reviewer reading
    "script" narrowly, which is small for employees already texting with dispatch. CN2 (D-ORC93's third number) adds
    the employment path to its opt-in field: "(3) Company drivers (W-2 employees) give their mobile number to
    Silvicom for their work and agree orally, at hire, to work texts and calls at it; the owner's record of that
    consent is kept in our software, per driver, with the exact words and date." The signed form stays the opt-in
    for owner-operators' drivers.
  - **New hires.** Until the hiring paperwork carries a texts-and-calls sentence (Q-ORC55), a new company driver is
    covered by pressing "Record existing consent" again (it records only drivers not yet recorded, and names them), or
    by the verbal button.
- **Q-ORC55. Counsel's confirmation and the hiring-paperwork sentence.** (1) Counsel (memo Q12) confirms that a W-2
  driver's number given for work is prior express consent for automated work texts and AI calls, and that the
  owner's attestation is adequate documentation. (2) The hiring packet gains: "Silvicom will text and call you,
  including automated calls, about your work at the mobile number you give us. Reply STOP or tell the office to
  stop." Recommend (a): ship D-ORC121 now and ask both in parallel. Neither is a gate the law sets; both make the
  record stronger. (b) wait for counsel before any attested text: refused, because it rests the whole fleet on a
  review with no date for a question the law answers plainly.

## 12. What this plan deliberately does not do

- No new dashboard pages. No review queue. No promotion ladder.
- No action in the `approve` class runs without a person, ever — card holds, money, legal records, outside
  vendors.
- No message through Samsara. No message to a driver whose ELD says driving.
- No reading of WhatsApp groups through unofficial tools (the official API cannot read existing groups; logging
  in as a phone breaks WhatsApp's terms).
- No hosted agent service and no second state store (D-ORC53).
- No storing of raw tire readings or Samsara video (v1 §9, kept). No storing of call audio (D-ORC75).
- No call to a driver whose consent does not name calls (D-ORC72e), and no AI turn on a run the rails already
  hold (D-ORC68).

## 13. Growing to hundreds of workers (2026-12-10)

**Owner, 2026-12-10:** the final goal is hundreds of workers, an orchestrator for each department, as much automated as
possible, and a local AI server as the main brain, with self-improvement on it. Target: fully automated agents and
orchestration under our own control system in 5–6 months (by about June 2027), section by section. It is direction
for what is built now, not an order to build it all.

So this section changes little today. It says which choices must be made now because they are expensive to change
later (D-GROW1–D-GROW6), and which wait for a measured trigger (§13.3). Decisions `D-GROW*`, questions `Q-GROW*`.

### 13.1 The shape

```
CONTROL (360, AWS)       switches · permissions · limits · budget · records · kill switch
   │
DEPARTMENTS (code)       dispatch · maintenance · safety · hiring · fuel and accounting
   │                     each: its chain of workers, its lane, its budget, the person who answers for it
WORKERS (one job each)   code  ·  AI reader  ·  AI judge  ·  executor
   │
MODEL DOOR               one function that every AI call goes through
   ├── cloud model (today)
   └── local AI server (later)
```

### 13.2 Decisions

- **D-GROW1. A department orchestrator is code.** It holds the order of a chain, its schedule, its budget and its
  hand-off to a person. It is not an AI directing other AIs: ten AI steps that are each right 95 % of the time are all
  right about 60 % of the time, and nobody can say which one was wrong. AI sits at the steps that need reading, writing
  or judging, and code checks each answer before the next step sees it.
- **D-GROW2. A worker is one job.** One input record, one output record, one score, one department, one switch
  (off, Shadow, on), one spending limit. A worker that needs two scores is two workers. The kinds are
  DISPATCH-WORKERS-PLAN §5's. Most of "hundreds" will be code, which is cheaper, faster and exact.
- **D-GROW3. Workers are joined by records, never by calling each other.** That is what makes one replaceable,
  re-runnable and reusable by another department. Broker mail's `mail_offers` read by dispatch (D-BMW23) is the first.
- **D-GROW4. One model door.** Today each module builds the cloud client itself (`anthropicClient(env)`, about 15 call
  sites) and names its model. From the next AI worker on, a worker names its **task** (`broker_mail.read`), and one
  table says which model serves that task, with what limit, and what happens when it is down. The door also keeps the
  one ledger of every AI call, which does not exist (D-ORC67) and which the daily budget misses (DISPATCH-WORKERS
  E13). Moving a task to the local server is then one row. This replaces "one provider deliberately"
  (AI-NATIVE-PLATFORM-PLAN §tools, the AI SDK row).
- **D-GROW5. The local server runs models; it does not run the company.** Switches, records, permissions and limits
  stay in 360. The server calls out to 360 for work and is never reachable from the internet. If it is off, the task
  goes to the cloud model or the code rule (D-ORC54), and no chain stops. A task moves to it only after it scores as
  well as the cloud model on that task's own corpus.
- **D-GROW6. Self-improvement proposes; a person approves.** The loop: keep what each worker said and what a person
  corrected (D-BMW25) → replay it at night → try a better prompt, rule or model → if it scores higher, propose it →
  a person approves → Shadow → on. It may never change its own limits, tools, switches or score. What must exist now
  is the record of corrections; the rest can come with the server.
- **D-GROW7. "Automated to the maximum" is reached per action.** An action that cannot be undone (money, an order in
  McLeod, anything sent outside) starts with a person's approval (D-ORC49). The owner may lift it for one action, on
  that action's own record: how often the person changed what the worker prepared.

### 13.3 What the engine must learn, and when

From DISPATCH-WORKERS-PLAN §2.4 (E1–E24), read from code 2026-12-09. Each is an engine step, built when its trigger is
reached, not before.

| Step | Limit today | Change | Trigger |
|---|---|---|---|
| GROW-1 | About 15 call sites name the cloud model; no ledger of all calls (E13) | The model door (D-GROW4) | **Now**: before the next AI worker ships |
| GROW-2 | No common place for corrections | One corrections table (D-BMW25) used by every worker | **Now**: with BMW-22 |
| GROW-3 | No list of workers: switches exist per playbook only (E7) | A worker registry: job, department, kind, score, switch, limit | the 10th worker on |
| GROW-4 | Runs are walked one after another, 20 a tick, by one process (E14) | A lane per department, several runs at once | a due run waits over 60 s at the 95th percentile (`dueLagSec`) for a day |
| GROW-5 | A run is about one truck; pilot lists hold vehicles only (E12) | Any subject: a load, an e-mail, a bill | the first chain that needs the runner and has no truck |
| GROW-6 | One cloud provider | The local server behind the door, in Shadow on one reading task | the server is in place, and GROW-1 has a month of calls |
| GROW-7 | — | The nightly improvement loop (D-GROW6) | 200 corrections on one worker |

### 13.4 Section by section

A target, not a promise: each section starts when the one before it is on, and outside parties set some dates.

| When | Section | State on 2026-12-10 |
|---|---|---|
| Dec – Jan | Dispatch: broker mail, then offers and rate confirmations | broker mail live, workers off; dispatch Build 1 in progress |
| Dec – Jan | Safety: idling, tires | built, in or near Shadow |
| Jan – Feb | Maintenance: bills, work orders, breakdowns | in progress, switched off |
| Feb – Mar | Dispatch: truck planning, orders in McLeod | planned; waits for McLeod's API kit |
| Mar – Apr | Fuel and accounting | pages exist, no workers |
| Apr – May | Hiring; the local server takes proven tasks | ads workers exist |
| May – Jun | Lifting approvals, action by action (D-GROW7) | — |

### 13.5 Open questions

| # | Question | Recommendation |
|---|---|---|
| Q-GROW1 | What local AI server, and when is it bought? | **After a month of GROW-1's ledger**, which will say how many calls, how large and how fast. Buying first is guessing |
| Q-GROW2 | Where does it stand, and who keeps it running? | Decide with Q-GROW1. It needs power and network backup, but nothing stops if it fails (D-GROW5) |
| Q-GROW3 | Is §13.4 the right order? | **Yes**: it follows what is already being built |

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
- (audit) Anthropic, *Demystifying evals for AI agents* (2026-01-09) — https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- (audit) Anthropic, *Writing effective tools for agents* (2025-09-11) — https://www.anthropic.com/engineering/writing-tools-for-agents
- (audit) OWASP Top 10 for Agentic Applications 2026 (ASI01 goal hijack, ASI02 tool misuse, ASI03 privilege abuse) —
  https://genai.owasp.org/ · https://goteleport.com/blog/owasp-top-10-agentic-applications/
- (audit) FCC 26-67 consent revocation, in force 2026-11-25 — https://docs.fcc.gov/public/attachments/DOC-424844A1.pdf ·
  https://commlawgroup.com/2026/fccs-new-tcpa-consent-revocation-rules-on-category-specific-opt-outs/
- (audit) FCC 24-84 still a proposal; Texas 30-second disclosure — https://www.topcalls.ai/blog/fcc-ai-call-disclosure-rule-status ·
  https://econsent.org/posts/ai-voice-agents-tcpa-rules-october-2026/
- (audit) Telnyx AI assistant webhooks (Ed25519-signed), `ai_assistant_start`, conversation events —
  https://developers.telnyx.com/docs/voice/programmable-voice/ai-assistant-start
