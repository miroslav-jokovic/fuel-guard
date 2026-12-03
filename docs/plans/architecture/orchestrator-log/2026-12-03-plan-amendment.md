# 2026-12-03 — Plan audit and the enterprise-grade amendment (§4b, D-ORC31–D-ORC45)

- **Step:** coordinator. This is a plan amendment, not a build step.
  - Plan changes:
    - §4b is new;
    - §3 has research rows dated 2026-12-03;
    - D-ORC11 and D-ORC28 are amended inline;
    - §6 is re-estimated;
    - §7 has Q-ORC13–Q-ORC19;
    - §8.1 has the merge rule;
    - §8.2 has the added ownership;
    - §8.3b is new;
    - §8.4 has the rails-round kick-offs;
    - §9.
  - No code and no migration.
- **State audited:** `origin/main` `7607c850f`.
  - Merged: K0–K4b, M1–M3, C1–C3, P1, R1.
  - Production runs `c9eeaf3fc`, with migrations through 0695. It has the engine's tables, but not the runner and
    not P1.
  - ORC-P2 (#2931) is green and held as a draft (owner, 2026-12-03: "Hold P2", so P1's parity week measures P1
    alone).
- **Owner's words, 2026-12-03:** "Ok analyze, research and then update plan with best possible solution and
  decision, goal is to have enterprise grade orchestrator and app". The decisions are taken under that delegation.
  The owner keeps these acts: pilot list, releases, promotions, counsel, carrier registration, rung minutes.

## What the audit found, and which decision answers it

| # | Finding | Answered by |
|---|---|---|
| B1 | P1 is not in production, so the parity week has not started. Release #2898's candidate (`bb71db9`) predates P1. | Owner act: approve the release at the current main. §8.3b gate 1. |
| B2 | Promotion evidence ("≥ 100 reviewed at ≥ 95% real", "zero harmful") had no record. K4b refuses with `evidence_not_recorded`. | D-ORC31 (review ledger), D-ORC32 (version-scoped evidence), D-ORC33 (harm), ORC-K5 |
| B3 | The engine could not open a case. That blocked D-ORC11's limit-breach case, D-ORC6's stale-feed case and P2's call line. | D-ORC40 (`followups.open_case` capability), ORC-C4 + ORC-K6 |
| B4 | `idling` category: C1 handed it to "the idle-texts work", which is no lane. It clashed with the Idling tab. | D-ORC41 (one tab, lane C), ORC-C4 |
| B5 | The pilot list needs production data. | Unchanged: owner adds the read key; P2's query plus `selectPilot`, with the minimum detectable effect (D-ORC44) |
| G1 | D-ORC10 (truck in shop) was in no step. | D-ORC35, ORC-K6 + C4 |
| G2 | D-ORC6's "stale feed pauses every playbook, one case" had no owner. | D-ORC36, ORC-K6 |
| G3 | D-ORC16 Samsara governor was unbuilt and unowned. | ORC-M4 |
| G4 | Escalation reached nobody useful: safety managers cannot view maintenance. | D-ORC41 (per-section desks plus a reachability test in CI) |
| G5 | D-ORC19/23/24 (reply labels, AI drafts, evals) are in no step. | Left for the first playbook that uses AI. Idling uses none. Recorded, not scheduled. |
| G6 | The unread → SMS fallback had no read-state reader. | ORC-M4 `messageReadState`, ORC-P2b |
| E1 | A confirmed action wrote no `acted` step, so caps and spacing were blind in confirm mode. | D-ORC39, ORC-K6 |
| E2 | A quiet-hours hold spent an attempt and was recorded as failed. | D-ORC38, ORC-K6 |
| E3 | The author was "policy", with no playbook name. | D-ORC39, ORC-K6 |
| A1 | An empty pilot list meant the whole fleet (`effectiveMode`). | D-ORC34: an empty list is nobody, and fleet-wide is an explicit act |
| A2 | The idling playbook rode on IDLE-TEXTS' tick and switch. | D-ORC45: an episode tier of its own, lane P, ORC-P2b |
| A3 | IT6's "carrier approval" status was unknown. | Owner act (§7): confirm the SMS carrier registration |
| A4 | Counsel's review had no owner and no date. | Owner act (§7). D-ORC34 makes it a recorded attestation the promotion function requires |
| A5 | Volume: plan §6 said 300–600 rows a day; K3b's arithmetic gives 6,000–18,000. | D-ORC43: change-only verify steps, ≤ 3,000 a day estimated; retention ruled |
| D1 | D-ORC28 said `manage("settings")`, which admits fleet managers. | D-ORC28 amended: K4b's named admin-only grant |
| D2 | §6's schedule and §8.4's lane M kick-off still waited on the withdrawn Samsara scope; the kick-offs said "merge when green". | §6 re-estimated, §8.1 and §8.4 amended |

## P2's questions, ruled

| Question | Ruling |
|---|---|
| Q1: does STOP silence the app? | Yes, for that category only (Q-ORC16, D-ORC37) |
| Q2: app messages outside 9–8? | Not for idling (Q-ORC17) |
| Q3: does the kill switch hand back to IDLE-TEXTS? | No, the handover is one-way (Q-ORC18, D-ORC45) |

## Research (2026-12-03)

The rows are in plan §3, dated 2026-12-03. Three of them change behaviour:

- **The FCC order in force since 2026-11-25** allows opt-outs from informational messages to be limited to one
  category, and allows an exclusive revocation method. It is the basis of D-ORC37 and is now in counsel's scope.
- **49 CFR 392.80's definition of driving** includes the engine running while stopped in traffic. That is why
  D-ORC35 holds on the ELD's `driving` status and not on speed alone.
- **Guarded rollouts and kill switches.** A breach rolls back automatically (D-ORC33). A partial kill switch is
  worse than none (D-ORC36, D-ORC45).

## Next

The coordinator starts the rails round per §8.3b once the owner says go: K5, C4 and M4 in parallel (three chats),
then K6, R2b and P2b.
