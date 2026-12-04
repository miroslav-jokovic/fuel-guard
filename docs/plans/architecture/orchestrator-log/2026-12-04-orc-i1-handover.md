# 2026-12-04 — ORC-I1 (part 1): the D-ORC45 handover — idling on → IDLE-TEXTS sends nothing (lane P)

The first I1 piece that needs no engine (coordinator, PR #2992). §5 lists it as an I1 deliverable ("not built yet …
`idleTexts.ts:212-221`"). W1's turn/tool contract is not on main yet, so the read tools and `prompt.v1.md` follow
on their own branch.

## What it does

- **The rule (shared, `idleTextsHandedOver`).** IDLE-TEXTS is handed over for an org when the org's **own** idling
  setting is above `watch`, or the playbook has **ever** written an `acted`/`awaiting_confirm` act step there.
  - The global switch and the org cap are not read. They are kill switches, and D-ORC45 says flipping one must not
    wake the other sender.
  - The step history makes the rule one-way: a demotion back to `watch`, or the breaker, never hands sending back.
  - Not derived from `ops_promotions`: it records every mode change, but it is removed with the promotion ladder
    (W6), and reading it would need a new reader in lane K's files.
- **The minute tick (`orchestration/idleTexts.ts` + `idleTextsHandover.ts`).** Handed over, a stop is still judged
  and shown, but a "send" becomes the hold **`handed_to_playbook`** ("Handled by the idling worker" on the Idling
  tab). Nothing is sent, and nothing is recorded in `idle_texts`, in On or in Watch.
  - A switch it cannot read fails closed: it sends nothing.
  - The step count runs once per process per org, then at most hourly while the answer is no. Once yes, it is
    sticky in memory. The only index is `(org_id, created_at)`, so a per-minute count would scan a growing table.
- **The signal (D-ORC45 "the playbook stops depending on IDLE-TEXTS' switch", audit A2).** The episodes now stop
  only when **both** IDLE-TEXTS and the idling worker are off. IDLE-TEXTS switched off under a working worker keeps
  stepping the stops, so the worker's runs still start, and judges and texts nothing. Before, an office person
  retiring IDLE-TEXTS would have blinded the worker.
- **The worker's facts (`playbooks/idling/world.ts`).** Handed over, consent is judged as it is. Before, IDLE-TEXTS'
  Watch switch made the world judge every driver as agreed (`watchFacts`): right for a shadow, wrong for a worker
  that may act. D-ORC72's per-channel consent (CN0's table) replaces this read in I1 with lane M.

## Proof

`idleTexts.test.ts` (8 new tests), `world.test.ts` (new), `ops/playbooks/idling.test.ts` (the rule):
- idling on: IDLE-TEXTS in On sends nothing and records no text; the stop reads `handed_to_playbook`
- idling on: IDLE-TEXTS in Watch records no would-text either
- one-way: an acted step + a demotion + the kill switch still send nothing
- the handover is remembered across minutes
- before any handover, IDLE-TEXTS sends as before
- a switch it cannot read sends nothing
- IDLE-TEXTS off under a working worker keeps the stops stepping; both off does nothing
- handed over, the world judges consent as it is

Mutations, each caught and then restored:
- removing the hold line: 5 failures
- reverting the "both off" signal rule: 1 failure
- reverting the world's mode: 1 failure

## Files outside lane P's §8.2 list, and why

`orchestration/idleTexts.ts` and the `IDLE_TEXT_HOLDS` label in `packages/shared/src/idleTexts.ts`. Both belong to
IDLE-TEXTS, which this lane is retiring, and the plan names the handover an I1 deliverable. The engine
(`modules/ops/**`) is read through its exported store only and not edited.

## Left open (named, not routed around)

- **The IDLE-TEXTS switch route still accepts `on` after a handover.** It is harmless, because the send path is
  frozen, but it reads wrong on the Idling tab. Removing the switch belongs to IDLE-TEXTS' retirement (D-ORC45
  "Retirement": a month of the worker acting fleet-wide), not to this step.
- **The coordinator's label findings go to the I1 log with the worker, not here:**
  - short on-duty stops that drive on within 5 min (cases 3, 23)
  - a CAT scale (case 28)
  - 3 trucks with an APU idling 2–5 h (cases 6, 8, 33)
  - repeat addresses for trucks 706, 781 and 699
