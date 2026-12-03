# 2026-12-02 — W6a: one reading of a BOL read, moved to shared

W6 (D-LW7: read passes → the engine proposes → approval → the driver's placards → four-side photo) is built in slices.
This is the first: the part of the office calculator's prefill that READS a finished BOL read now lives in
`packages/shared/src/bolReadLines.ts` (`readBolLines`, `judgeReadField`, `tableVerdictOf`, `hmtRefsOfEvidence`), and
`apps/web/.../bolPrefill.ts` is an adapter over it. Moved, never copied (owner rule for W6), so the server-side placard
proposal and the calculator cannot disagree about which table row a line is, whether its Limited Quantity notation
counts (both readers), or which lines are pre-printed and not aboard.

- What stayed in the web: the calculator form (`CalcLineForm`, `emptyLine`), the screen's sentences (`TABLE_REASONS`,
  the product, package and LQ reasons, `fieldNote`, `bolLineView`).
- `declaresLimitedQuantity` is passed in (`ReadBolLinesDeps`): shared does not depend on `@hazmat/engine`, and adding
  that dependency would put the engine in the driver bundle. The API and the web both pass the engine's own function.
- Proof the behaviour did not move: the calculator's 169 hazmat tests (including `bolPrefill.test.ts` and the form's
  BOL sequence tests) pass unchanged. New `bolReadLines.test.ts` (7) pins the rules the proposal will rely on directly:
  table row, pass-B-only row, LQ needs both readers, pre-printed lines left out, split count disputed, no hazmat.

## Next slices

- **W6b** (API): for a stop BOL whose `stopReadVerdict` is `accepted`, map `readBolLines` → engine lines through the
  products table, run the placard engine, store the proposal (a new table, migration), push the approvers.
- **W6c**: approve / correct in 360 with the page images beside it; the 10-minute escalation (D-LW8) waits on
  **Q-LW1** (who approves nights and weekends).
- **W6d** (driver): the placard screen on the load, then the four-side photo (172.504).

## W6a-2 (same day): the calculator's form model, moved too

The proposal must also build its engine request the way the calculator does — equipment → vehicle kind, the §171.8
bulk/non-bulk derivation from the package type, kg → lb, a tank taking no package count. That is
`apps/web/.../calcModel.ts` (`emptyLine`, `buildEngineLine(s)`, `buildCalcRequest`, `EQUIPMENT_OPTIONS`,
`equipmentFromTrailerType`, …). It now lives in `packages/shared/src/hazmatCalcForm.ts`; the web file re-exports it by
name and keeps only `CalcResult` (it names the engine's `Verdict`, and shared does not depend on the engine). Moved, not
copied. The 169 calculator tests pass unchanged; web, shared and driver typecheck.
