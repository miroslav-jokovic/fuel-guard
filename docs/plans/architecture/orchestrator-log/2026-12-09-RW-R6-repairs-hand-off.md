# RW-R6 — a repairs case a person must decide reaches the maintenance desk (audit R#2, first half) · 2026-12-09

Lane R (Chat 5, BLUE). MAIN's audit rulings (2026-12-09-MAIN-audit-rulings.md, lane R): "R#2 yes to both: `repairs`
declares `followups.open_case` (hand-off for shop_now/tow/exhausted) — first". **No migration. Ships switched off:**
`repairs` is still not in `opsPlaybooks` (MAIN wires it after R#2/R#3), and with no settings row it is Shadow.

## Why (the audit's finding)

A held run reaches nobody on its own. The escalation ladder climbs `follow_ups` cases only (`play:<key>`,
`escalationScheduler.ts`), and `repairs` declared only `messaging.notify_driver`. So:
- `shop_now`, `tow`, an escalate with no key, and `attempts_exhausted` all ended the run held;
- the declared rung `{60, fleet_manager}` never climbed, and nobody was told.

## What changed

- **Shared `repairs.ts`:**
  - `actions` gains `followups.open_case` (`REPAIRS_HAND_OFF_ACTION`).
  - `RepairsRunFacts` gains `desk`: the unit as the desk names it, `{ kind, samsaraId, name }`.
  - A new hold, `unit_not_on_desk`: an open case whose unit has no Samsara id is held before anything is decided,
    because a decision that could not reach a person is not taken. `follow_ups.subject_samsara_id` is not null (0653).
- **The worker card** gains the hand-off as an action tool, and `maxToolCalls` goes up by one.
- **Prompt v1:** the worker calls `followups.open_case` before `decide: escalate`. The fixtures gate passes; there are
  no recordings yet.
- **API `runtime.ts`:**
  - The code rule (`plan`) is now `[repairsHandOff]`, which is what runs without a worker or when a turn fails.
    The next cycle is `attempts_exhausted` on a case already on the desk, and followUpEscalation rule 5 pulls the
    first rung forward.
  - `repairsHandOffTool` takes nothing from the model; the subject is the run's own.
  - `gather` reads the desk subject through roster's new `readUnitSamsaraId`, for an OPEN case only.
- **Roster:** `readUnitSamsaraId(admin, orgId, { kind, id })` is the one read from a roster id to the desk's key. It
  is org-scoped and throws when the read fails.

## Proven by

- `runtime.test.ts`:
  - "⚠ on, the hand-off opens the desk case on the unit's Samsara id ONCE, then the run is attempts_exhausted on it
    (audit R#2)";
  - "in Shadow, … recorded, nothing opened";
  - "⚠ a unit with no Samsara id is held unit_not_on_desk …";
  - "reads the desk subject only for an OPEN case, a trailer by its own Samsara asset id".
- `unitSamsaraId.test.ts`: org-scoped; a failed read throws.
- Shared `repairs.test.ts`: the actions, the card, and the gate's new hold.
- Mutations, each red then restored:
  - the plan back to `[]` → 3 tests fail;
  - the reader's `org_id` filter removed → `expectOrgScoped` fails.

## Not in this PR (next, in MAIN's order)

- `not_a_repair` closes the case through a policy door: migration 0757.
- `repairs_cases`, a separate key for the detectors (R#3).
- One trailer→truck rule (R#4).
- R#7: the detectors' freshness skip and failure count.
- R#9 comments and the R#11 recorder test.
- RW-R3b.
