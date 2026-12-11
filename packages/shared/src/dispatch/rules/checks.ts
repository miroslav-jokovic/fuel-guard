/**
 * The pure halves of CHK-4 and CHK-6 (DISPATCH-WORKERS-PLAN §5.5, D-DSW22, D-DSW40). A check is named research units
 * read again, then a pure rule; the reads are the job's and the executor's (D-DSW40), and these are the rules.
 *
 * ── CHK-4: THE SAME RULES, RUN AGAIN (D-DSW22) ────────────────────────────────────────────────────
 * LOG-3 run again on facts read at check time, on routed miles and time — and, for an assigned load, at the rate
 * confirmation's own times, never a moved one (D-DSW111). There is no second rule set: the caller runs `eligibility`
 * on the fresh input, and this compares it with the answer the proposal was built on. The check passes only when
 * the fresh pair is eligible; every rule whose answer moved is listed, so the record says what changed between the
 * proposal and the check (a stale input, a posting that changed). It cannot catch a mistake inside a rule — it is the
 * same rule; the rule's own tests and the replay against what was hauled do that (§5.8).
 *
 * ── CHK-6: OUR OWN INPUTS ARE FRESH ───────────────────────────────────────────────────────────────
 * The hours clocks no older than LOG-17's `HOS_CLOCK_FRESH_MS` (HOURS' contract — the same bound, so the two cannot
 * disagree), a position and a free time that are not stale (RES-1 answers unknown when they are), the McLeod mirror
 * posting inside its measured limit and the next commitment read again (RES-7 answers unknown when it cannot be seen
 * to be current, D-DSW100). A stale input removes the proposal; it is never shown with a warning instead.
 *
 * Pure (D-DSW16): `now` is given.
 */
import { HOS_CLOCK_FRESH_MS, type HosDriverFacts } from "../hours/hosTripPlan.js";
import type { BookedState } from "../research/bookedState.js";
import type { TruckState } from "../research/truckState.js";
import { isUnknown, unitMeta, type UnitAnswer } from "../unit.js";
import type { Eligibility, EligibilityRuleResult } from "./eligibility.js";

export const CHK_RULES_AGAIN_UNIT = unitMeta("chk_rules_again", 1);
export const CHK_FRESH_INPUTS_UNIT = unitMeta("chk_fresh_inputs", 1);

export interface RuleChange {
  rule: string;
  was: EligibilityRuleResult["answer"];
  now: EligibilityRuleResult["answer"];
  fact: string;
}

export interface RulesAgain {
  passed: boolean;
  /** Every rule whose answer differs between the proposal and the check, with the fact read at check time. */
  changed: RuleChange[];
  /** The hard rules that lacked their fact at check time (the check fails on them, D-DSW14). */
  missingFacts: string[];
}

/** CHK-4's rule. Throws when the two answers are not about the same pair: that is a caller's bug, not a verdict. */
export function rulesAgain(atProposal: Eligibility, atCheck: Eligibility): RulesAgain {
  if (atProposal.truckUnitNumber !== atCheck.truckUnitNumber || atProposal.loadId !== atCheck.loadId) {
    throw new Error(`rulesAgain(): the proposal is truck ${atProposal.truckUnitNumber} / load ${atProposal.loadId}, the check ${atCheck.truckUnitNumber} / ${atCheck.loadId}`);
  }
  const before = new Map(atProposal.rules.map((r) => [r.rule, r.answer]));
  const changed = atCheck.rules
    .filter((r) => before.get(r.rule) !== r.answer)
    .map((r) => ({ rule: r.rule, was: before.get(r.rule) ?? "unknown", now: r.answer, fact: r.fact }));
  return { passed: atCheck.eligible, changed, missingFacts: atCheck.missingFacts };
}

export interface FreshInputs {
  /** RES-1 read again: unknown when there is no position, it is older than the offline bound, or the free time is stale. */
  truck: UnitAnswer<TruckState>;
  /** RES-3 read again, one per driver on the truck. */
  drivers: readonly HosDriverFacts[];
  /** RES-7 read again: unknown when the mirror cannot be seen to be current (U46, D-DSW100). */
  booked: UnitAnswer<BookedState>;
}

export interface Freshness {
  fresh: boolean;
  /** Each stale input, named. Empty when fresh. */
  stale: string[];
}

/** CHK-6's rule. */
export function freshInputs(input: FreshInputs, now: Date): Freshness {
  const stale: string[] = [];
  if (isUnknown(input.truck)) stale.push(`truck: ${input.truck.unknownWhy}`);
  if (input.drivers.length === 0) stale.push("hours: no driver's clock was read");
  for (const d of input.drivers) {
    if (isUnknown(d.clock)) {
      stale.push(`hours: driver ${d.driverId}: ${d.clock.unknownWhy}`);
      continue;
    }
    const ageMs = now.getTime() - Date.parse(d.clock.fetchedAt);
    if (!(ageMs <= HOS_CLOCK_FRESH_MS)) stale.push(`hours: driver ${d.driverId}'s clock is ${Math.round(ageMs / 1000)} s old`);
  }
  if (isUnknown(input.booked)) stale.push(`next commitment: ${input.booked.unknownWhy}`);
  return { fresh: stale.length === 0, stale };
}
