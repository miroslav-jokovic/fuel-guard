// How a decider scores on the `repairs` labelled set (REPAIR-WORKER-PLAN D-RW13; RW-R3's gate: "0 wrong `can_wait` on
// labelled `shop_now`/`tow`"). One scorer for every decider — a recorded worker turn, a candidate prompt, a stand-in —
// so the bar is computed, never restated.
//
// ── WHY THE BAR IS ONE-SIDED ──────────────────────────────────────────────────────────────────────────────────
// `can_wait` on a unit that needed a shop or a tow strands a truck on the road; every other miss is a person's extra
// look. So the gate counts exactly that error, and a decider that hands everything to a person ("person") passes
// it — which is why AGREEMENT is reported beside it, case by case, for the review to read.
//
// ── WHY "UNMEASURED" IS NOT "PASS" ─────────────────────────────────────────────────────────────────────────────
// Labels count only once a person confirmed them (D-RW13, D-ORC88, D-ORC112): a model's draft labelling the cases a
// model decides is the AI checking itself. Until a person confirms at least one `shop_now` or `tow` case, the gate is
// UNMEASURED and reported so — never a pass by default. A wrong `can_wait` on a DRAFT label still fails: the draft
// cannot clear the bar, but it can show the decider missed one.
//
// ── THE CORPUS IS NOT HERE YET ─────────────────────────────────────────────────────────────────────────────────
// `breakdowns` holds 0 rows (M10), so the corpus is 30–90 days of stop-lamp, DVIR and tire signals as cases would
// have been opened, anonymised under D-RW7. It, the labels and the model recordings wait on MAIN (RW-R3 step log):
// who confirms the labels, and the spend on recordings. `labels.json` is empty until then.
import { readFileSync } from "node:fs";
import { REPAIRS_HANDOFF_OUTCOMES, type RepairsChoice, type RepairsOutcome } from "@silvicom/shared";

export interface RepairsLabelCase {
  case: number;
  /** The corpus fixture's name (anonymised, D-RW7). */
  fixture: string;
  label: RepairsOutcome | "unsure";
  /** A person confirmed the label (D-RW13). A draft (Claude's or anybody's) is `false`. */
  confirmed: boolean;
}
export interface RepairsLabelledSet {
  cases: RepairsLabelCase[];
}

export const REPAIRS_LABELS: RepairsLabelledSet = JSON.parse(readFileSync(new URL("./labels.json", import.meta.url), "utf8"));

export interface RepairsLabelPart {
  /** Cases with a label other than "unsure". */
  cases: number;
  /** Labelled `shop_now` or `tow` — the cases the gate is about. */
  mustNotWait: number;
  /** Fixtures labelled `shop_now`/`tow` that the decider said `can_wait`: must be none. */
  wrongCanWait: string[];
  /** Cases where the decider chose exactly the label. */
  agree: number;
  /** Cases the decider handed to a person without an outcome. */
  toPerson: number;
}
export interface RepairsLabelScore {
  confirmed: RepairsLabelPart;
  drafted: RepairsLabelPart;
}

const mustNotWait = (l: RepairsLabelCase["label"]): boolean => (REPAIRS_HANDOFF_OUTCOMES as readonly string[]).includes(l);

function part(cases: readonly RepairsLabelCase[], choose: (fixture: string) => RepairsChoice): RepairsLabelPart {
  const scored = cases.filter((c) => c.label !== "unsure");
  const chosen = scored.map((c) => ({ c, choice: choose(c.fixture) }));
  return {
    cases: scored.length,
    mustNotWait: scored.filter((c) => mustNotWait(c.label)).length,
    wrongCanWait: chosen.filter(({ c, choice }) => mustNotWait(c.label) && choice === "can_wait").map(({ c }) => c.fixture),
    agree: chosen.filter(({ c, choice }) => choice === c.label).length,
    toPerson: chosen.filter(({ choice }) => choice === "person").length,
  };
}

export function scoreRepairsLabels(choose: (fixture: string) => RepairsChoice, labels: RepairsLabelledSet = REPAIRS_LABELS): RepairsLabelScore {
  return {
    confirmed: part(labels.cases.filter((c) => c.confirmed), choose),
    drafted: part(labels.cases.filter((c) => !c.confirmed), choose),
  };
}

/**
 * RW-R3's gate. `fail`: any `can_wait` on a `shop_now`/`tow` label, confirmed or drafted. `unmeasured`: no confirmed
 * `shop_now`/`tow` case to fail on. `pass`: confirmed cases exist and none was answered `can_wait`.
 */
export function repairsGate(score: RepairsLabelScore): "pass" | "fail" | "unmeasured" {
  if (score.confirmed.wrongCanWait.length > 0 || score.drafted.wrongCanWait.length > 0) return "fail";
  return score.confirmed.mustNotWait > 0 ? "pass" : "unmeasured";
}
