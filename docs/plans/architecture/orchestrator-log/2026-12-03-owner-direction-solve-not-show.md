# 2026-12-03 — Owner's correction: the orchestrator must SOLVE, not show

**Status:** RULED 2026-12-03. The owner confirmed the direction ("this is correct, proceed with planning as
proposed") after two refinements in the same conversation: the first workers are **idling, then tires** (not
data integrity), and drivers are reached by **app + SMS together, with an AI phone call as the next rung**.
Q-ORC25 (a) · Q-ORC26 (a) · Q-ORC27 (a) · Q-ORC28 pause · Q-ORC29 → idling first · Q-ORC30 yes. The plan that
carries it is `OPERATIONS-ORCHESTRATOR-PLAN.md` v2 (D-ORC46–D-ORC61); v1 is `OPERATIONS-ORCHESTRATOR-PLAN-V1.md`.
§5 below (a data-integrity worker first) is superseded by that ruling and kept as the record of the proposal.

## 1. What the owner said (2026-12-03, Miki)

- The orchestrator is the 4th layer on top of collectors → core store → harness.
- It combines AI with our own code to **automate the app**: check every process, calculation and
  warning, and **solve what the system can solve**, then notify drivers or users about the rest.
- The pages built (Automation overview, Review, Settings › Automatic checks, Briefings) are off the
  design standard, show data other pages already show, and have no use.
- The goal is not to inform about more things. It is to solve issues.
- Build **AI-powered workers** that, together with our harness and collectors, solve issues by
  themselves.

## 2. What was built, measured on `origin/main` (2026-12-02 → 2026-12-03)

| | |
|---|---|
| Orchestrator merges | **49** in two days |
| Lines added | **~18,700** in ops/orchestration/followups/messaging actions/briefings/operations pages/plan |
| Playbooks | **1** (`idling`), in **Watch**: it records what it *would* send and sends nothing |
| Actions it may take | 3 kinds in `ACTION_REGISTRY`: EFS card actions (pre-existing), message/text driver, open a case |
| Problems resolved by the system | **0** |
| Earliest first real action (plan §8.3b) | after a production parity week, K5+K6+C4+M4+P2b+R2b released, ≥100 human reviews over ≥7 days at ≥95% real, pilot + holdout lists confirmed, SMS registration — then **confirm** mode only, on pilot trucks only. `act` needs another ≥100 confirmed actions + counsel. Realistically weeks for ONE kind of problem |
| Pages | 4 new: `/operations` (overview), `/operations/review`, `/settings/operations`, `/operations/briefings` |

The pages are meta-UI: they manage the automation (modes, pilot, holdout, review sampling, promotion
evidence, feed freshness) rather than show anything the automation did, because it has done nothing.
Two of them (Review, Settings) cannot even list the checks; they show a "BLOCKED" notice unless opened
with `?playbook=` in the URL. The overview's "open cases by colour" is the Follow-ups desk again, and
"data feeds" is the feed-health signal that already exists.

## 3. Why the build drifted — the root cause is in the plan, not the lanes

The lanes built what the plan said. Three plan decisions produced the result the owner rejects:

1. **D-ORC2 / §9: "Code decides. AI drafts, classifies, summarises, explains, never chooses the
   action. No autonomous LLM agents."** This makes every kind of problem need a hand-written
   TypeScript playbook (detect → verify → act → recheck). One playbook took a lane a full day and is
   still in Watch. There are dozens of problem kinds in the app; at that rate the system is a
   catalogue of observers for months. The owner wants the opposite: an AI worker that reads the
   facts, works out what is wrong and does the fix.
2. **The autonomy ladder (D-ORC11, D-ORC31–34) was made the product.** Watch → confirm → act with
   review samples, Wilson bounds, holdouts and promotion evidence is a sound idea for sending texts
   to drivers. Applied to EVERY action, including harmless internal fixes, it means nothing acts, and
   it needed four pages to administer. Most of the effort went into governing actions that do not
   yet exist.
3. **Lane R ("Reporting + pages") was scheduled in parallel from day one** (§8.4: "R1 now"). A lane
   whose job is pages produces pages, whether or not there is anything worth showing.

My first-pass analysis on 2026-12-02 recommended "deterministic gates decide / LLM only explains".
That was the wrong trade for this goal: it optimised for never doing a wrong thing, and the cost is
never doing anything. I own that.

## 4. What I recommend instead — "resolver workers"

**One sentence:** an AI worker per domain receives a problem, investigates it with read tools over
our collectors, fixes it with action tools from our capability registry, rechecks, and closes or
hands over — while the **harness, not the AI, decides what each worker is allowed to do**.

### 4.1 The split that keeps it safe without the ladder

| Who | Decides |
|---|---|
| **AI worker** (Claude, tool-use loop) | What is wrong, which fix, in what order, what to tell whom, when to recheck |
| **Harness (code)** | Which tools a worker has, each tool's risk class, limits per day/truck/driver, idempotency, kill switch, stale-data hold, full audit of every step |

This is the industry rule we cited in the plan (OWASP LLM06: "authorisation enforced downstream, not
by the LLM") — it does NOT require code to choose the action, only to bound it.

Risk classes, decided per capability, not per playbook:

- **Fix freely** — internal and reversible: re-pull a stale feed, re-run a failed sync or document
  read, link/unlink records the collectors disagree on, merge duplicate warnings, close a warning the
  facts prove false (with the evidence attached), recompute a figure, draft a FleetPal work order.
  The worker acts immediately; it is audited and can be undone.
- **Fix, then tell** — touches a person: message a driver through our app (then SMS), within daily
  limits and quiet hours already built (M2–M4). Acts immediately on the allowed set.
- **Ask one human, one click** — money, legal, irreversible: card hold/unlock, anything in DQ files,
  anything paid. The worker prepares the whole fix; a manager approves it **where they already
  work** (the Follow-ups desk row / the bell), never on a new page.

### 4.2 What stays from the 49 merges (the harness — it is good work)

Runner + `ops_playbook_runs/steps` (becomes the worker's step log), `ops_actions` idempotent ledger,
`ACTION_REGISTRY` capabilities, communications ledger, driver message/text actions with opt-out and
quiet hours, `followups.open_case`, kill switch, per-source stale-data breaker, case colour on the
Follow-ups desk. Ask 360's `query_data` datasets become the workers' read tools — that registry is
already org-scoped and tested. The ads module already runs AI workers (strategist, analyst,
researcher, checker) under an orchestrator with a spend guard (`modules/ads/orchestrator/`,
`modules/ads/workers/`): the same pattern, already in production.

### 4.3 What stops

- No new pages. `/operations`, `/operations/review`, `/settings/operations`, `/operations/briefings`
  are removed from the nav (Q-ORC27). What the workers did shows where the problem already lives: a
  "Solved by 360" line in the Follow-ups desk row and on the truck/driver it concerns; what needs a
  person is one row in the existing bell.
- Review sampling, Wilson bounds, holdouts and pilot lists as gates on every action. Replaced by the
  risk classes above + a weekly sample of worker decisions in the briefing email.
- One-playbook-per-problem in hand-written TypeScript as the default. Code-only checks stay where
  they already exist (idle-text gate, hazmat rules); they become tools the worker calls.

### 4.4 The one number that says it works

**Problems the system closed by itself per week, and how many of those reopened.** Not cases shown,
not checks configured. The briefing email reports it; nothing else needs a page.

## 5. First workers — chosen for "solvable by the system", measured before building

Each candidate below is a known, recurring problem in our own notes. Before a worker is built, its
problem is counted on production (how many per week, how many a person fixed by hand, how).

| Worker | Problems it would close by itself | Evidence it is real |
|---|---|---|
| **Data integrity** | Stale/failed feeds re-pulled; failed syncs and document reads retried; collector disagreements (new hire's truck shows unassigned, sold truck still "running") reconciled from the source of truth | memories `new-hire-truck-shows-unassigned`, `sold-trucks-are-tractor-status-i`, `fuel-rollup-dead-since-0913` (a rollup dead for weeks nobody saw) |
| **Warnings** | Duplicate warnings merged (HOS 5× duplicate), sensor dropouts closed as false with evidence, real ones routed with the fix prepared | `warning-desk-v2-position`, `follow-ups-desk-never-worked` (0 actions ever taken on the desk) |
| **Driver follow-through** | Idling, low fuel, tire: message the driver in our app, recheck, close or escalate | idling P2 is already built (#2931); this worker replaces the ladder in front of it |
| **Maintenance** | Fault code → FleetPal work order drafted with the history attached; in-shop units silence their warnings | `fleetpal-integration-position`, D-ORC10 |

## 6. Questions for the owner

- **Q-ORC25 — AI chooses the action within code-enforced bounds?** (a) yes, as §4.1 — *recommended*;
  (b) keep D-ORC2 (code chooses, AI explains).
- **Q-ORC26 — Replace the per-playbook autonomy ladder with per-capability risk classes?**
  (a) yes, fix-freely / fix-then-tell / one-click approval — *recommended*; (b) keep the ladder for
  driver messages only, risk classes for everything else; (c) keep as is.
- **Q-ORC27 — The four Operations pages.** (a) remove from nav now, delete their code once the
  workers' results show on the desk — *recommended*; (b) delete now; (c) keep.
- **Q-ORC28 — Lanes in flight.** Pause lane R (pages), ORC-P3 tires and P4 low fuel *in Watch form*
  (they are more observers), and K5/R2b review machinery. Keep K/M/C harness work that §4.2 keeps.
  *Recommended: pause now, today.*
- **Q-ORC29 — First worker.** (a) Data integrity — *recommended*: it touches no driver and no money,
  so it can act from day one and prove the pattern; (b) Warnings; (c) Driver follow-through.
- **Q-ORC30 — Model and cost bound.** Workers run on the current Claude models through
  `lib/anthropic.ts`, with a per-org daily token budget enforced by the harness (the ads spend guard
  pattern). *Recommended: yes; budget set after the first worker's measured week.*

## 7. If ruled as recommended — next steps

1. Pause lanes per Q-ORC28; hide the four pages.
2. Measure the Data-integrity problem list on production (one query per row of §5) — a day.
3. Amend the plan (D-ORC2, D-ORC11, D-ORC28, §9) and write the worker contract: tools, risk class,
   limits, step log, recheck, hand-over.
4. Build the Data-integrity worker on the existing runner; it acts from its first day on the
   fix-freely class; the briefing reports solved/reopened.
