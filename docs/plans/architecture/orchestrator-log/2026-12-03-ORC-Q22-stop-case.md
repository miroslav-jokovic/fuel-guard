# 2026-12-03 — Q-ORC22: a driver's STOP opens one follow-up case

Built the owner's ruling (orchestrator-log `2026-12-03-rulings-q16-q23.md`): every STOP on the driver line opens
ONE case for the people who manage the driver, through `followups.open_case` (D-ORC40). STOP behaviour itself is
unchanged (texts end; the app is silenced only for the stopped category, D-ORC37).

## What was built

- **Capability, second input shape.** `openCaseInputSchema` is now a union: the playbook/engine case as before, or
  `{ driverStop: { stoppedCategory }, subjectKey, subjectName, at }`. The executor derives the rest
  (`followUpStopCase.ts`): rule key `stop:<category>` / `stop:uncategorised`, category = the stopped message's own
  (so its desk follows `FOLLOW_UP_CATEGORY_SECTION`), severity `normal`, subject = the driver (Samsara id). A
  principal asking for a STOP case is refused — no playbook owns one.
- **Dedup (D-ORC8).** Same door, `openOrAttachCase`; 0653's unique index gives one open case per
  (org, driver, stopped category). A second STOP attaches. `PlaybookSignal.policy` is now nullable: a STOP case
  is never re-opened by a policy, so a person's close stands.
- **Who and what.** `driverLineStops` (messaging) reports, per carrier holding the number, the driver and the
  category the STOP answered — read by the same selection the opt-out uses (`lineTexts` / `answeredText`).
- **Wiring.** `orchestration/driverStopCases.ts` (cross-module chain) is called by the Telnyx webhook after the
  STOP stands; failures are logged, never thrown, so Telnyx never re-delivers a STOP that already stands.
- **Desk label.** `driverStopCaseLabel` — "Replied STOP to idling texts" / "Replied STOP to our texts".

## Decisions taken in the build

- **Uncategorised STOP → `compliance`** (safety desk): withdrawn consent is a compliance fact. Recorded in the plan
  beside Q-ORC24 for the owner to overrule.
- **Driver with no Samsara id → no case, logged.** The desk cannot key it; raised as **Q-ORC24** (recommend a
  `roster:<id>` driver key) instead of routing around it.

## Tests

`orchestration/driverStopCases.test.ts` (opens one case; a second STOP attaches; org-scoped; uncategorised opens a
compliance case; no Samsara id opens nothing), `followups/actions/openCase.test.ts` (STOP shape, principal
refused), `shared/followUpStopCase.test.ts`.
