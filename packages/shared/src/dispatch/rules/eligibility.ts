/**
 * LOG-3 `eligibility` — for one truck and one load, each rule of §5.3's table: pass, fail or unknown, with the fact
 * it used or lacked (DISPATCH-WORKERS-PLAN §5.3, D-DSW14, D-DSW71, D-DSW88, D-DSW98). Flow A gives it one truck and
 * many loads; flow C one load and every free truck. Hard rules remove a pair; nothing here ranks.
 *
 * ── TWO FIGURES, SIDE BY SIDE (D-DSW98) ───────────────────────────────────────────────────────────
 * `eligible` is the rule as it will run when something is shown: every hard rule passed (an unknown is a no,
 * D-DSW14) and no general rule failed. `passesWhereKnown` is Shadow's second figure: no rule that had its fact
 * failed. It is a measurement and is never shown to a dispatcher; the distance between the two is the list of facts
 * to fill (D-DSW92), which `missingFacts` names rule by rule.
 *
 * The rules live in `eligibilityRules.ts`, one function per row; CHK-4 runs the same list again on facts read at
 * check time (D-DSW22). Pure (D-DSW16): LOG-3 always answers — an unknown fact is a verdict, not an unknown unit.
 */
import { unitMeta } from "../unit.js";
import { ELIGIBILITY_RULES, type EligibilityInput, type EligibilityRuleAnswer, type EligibilityRuleKind } from "./eligibilityRules.js";

export const ELIGIBILITY_UNIT = unitMeta("eligibility", 1);

export interface EligibilityRuleResult {
  rule: string;
  kind: EligibilityRuleKind;
  answer: EligibilityRuleAnswer;
  fact: string;
}

export interface Eligibility {
  truckUnitNumber: string;
  loadId: string;
  /** Every rule, in the table's order. */
  rules: EligibilityRuleResult[];
  /** The pair may be shown: every hard rule passed and no general rule failed. */
  eligible: boolean;
  /** Shadow's second figure (D-DSW98): no rule that had its fact failed. Never shown. */
  passesWhereKnown: boolean;
  /** Hard rules that lacked their fact — the pair is counted under each (D-DSW92). */
  missingFacts: string[];
  /** General rules with no data and no company rule: the proposal says they were not checked (D-DSW71). */
  notChecked: string[];
}

/** LOG-3. Pure; the same input gives the same answer. */
export function eligibility(input: EligibilityInput): Eligibility {
  const rules: EligibilityRuleResult[] = ELIGIBILITY_RULES.map((r) => ({ rule: r.id, kind: r.kind, ...r.check(input) }));
  const unknownOf = (kind: EligibilityRuleKind) => rules.filter((r) => r.kind === kind && r.answer === "unknown").map((r) => r.rule);
  const missingFacts = unknownOf("hard");
  const anyFail = rules.some((r) => r.answer === "fail");
  return {
    truckUnitNumber: input.truckUnitNumber,
    loadId: input.loadId,
    rules,
    eligible: !anyFail && missingFacts.length === 0,
    passesWhereKnown: !anyFail,
    missingFacts,
    notChecked: unknownOf("general"),
  };
}
