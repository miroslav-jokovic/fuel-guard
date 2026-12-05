/**
 * followups — the warning desk (docs/plans/maintenance/WARNING-DESK-PLAN.md, D-WD6). A harness module:
 * owns `follow_up_rules`, `follow_ups` and `follow_up_actions` (0653), and turns the Samsara collector's
 * warnings into one follow-up per repeating problem that a person in Maintenance works.
 *
 * It reads warnings only through `modules/samsara`'s exported reads — handed in by
 * `orchestration/warningDesk.ts` for the tick, imported from samsara's index by its routes — and the
 * roster only through `readSamsaraSubjects`; never another module's table (docs/ARCHITECTURE.md D-ARC3).
 */
export { evaluateFollowUps, type EvaluateResult, type EvaluatedWarning, type WarningReaders } from "./evaluate.js";
export { readRuleOverrides, saveRuleOverride, clearRuleOverride } from "./rules.js";
export { followUpsRouter } from "./routes/index.js";
// The urgent bell names the follow-ups it rings for (WD6, orchestration/warningDeskBell.ts).
export { readFollowUpsByIds, type FollowUpRow } from "./lines.js";
// The desk's tab badges — open follow-ups per category: the operations briefing's follow-up figure is this
// one function, so the email and the desk cannot disagree (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1, D-AIN4).
export { countOpenByCategory } from "./lines.js";
// A playbook opens, attaches to, or re-opens its case through the D-ORC8 rule (OPERATIONS-ORCHESTRATOR-PLAN).
export { openOrAttachCase, type PlaybookSignal, type CaseOutcome } from "./cases.js";
// The escalation ladder's clock (OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, ORC-C3): schedulers.ts, lane `general`.
export { startFollowUpLadderScheduler, type LadderOwners } from "./escalationScheduler.js";
// ORC-C4 (D-ORC40): `followups.open_case`'s effect — what the runner registers for the capability in ACTION_REGISTRY.
export { openCaseExecutor, type OpenCaseExecutor } from "./actions/openCase.js";
// ORC-C4 (D-ORC35, D-ORC10): the engine's `in_shop` suppression asks this before every driver-facing action.
export { vehicleInShop, type InShop } from "./inShop.js";
// ORC-R2 (lane R asked, D-ORC28): open cases per category and colour for the Operations page — the desk's own rows and rule.
export { countOpenByColour, type OpenCaseColours } from "./colourCounts.js";
