import {
  OPS_PROMOTION_RULES,
  formatDisplayDateTime,
  type OpsHarmKind,
  type OpsMode,
  type OpsReviewItem,
  type OpsReviewVerdict,
  type PromotionRefusal,
} from "@silvicom/shared";

/**
 * The office's words for the orchestrator's settings and review screens (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2b;
 * D-ORC31–D-ORC34). Presentation only: every fact these describe — the modes, the refusals, the harm kinds,
 * the thresholds — is lane K's, read from `@silvicom/shared`, and each map is typed against its source so a
 * new mode, refusal or kind is a compile error here, not a raw key on screen.
 */

export const OPS_MODE_WORDS: Record<OpsMode, { label: string; means: string }> = {
  off: { label: "Off", means: "Does nothing at all." },
  watch: { label: "Watch", means: "Records what it would do. Nothing is sent and no case is opened." },
  confirm: { label: "Confirm", means: "Prepares each action for a person to confirm before anything is sent." },
  act: { label: "Act", means: "Acts on its own, within its limits." },
};

/** The list preconditions the settings view adds to the evidence refusals (ORC-K5 `buildView`, D-ORC34). */
type ListRefusal = "pilot_empty" | "holdout_empty";

const W = OPS_PROMOTION_RULES.watchToConfirm;
const A = OPS_PROMOTION_RULES.confirmToAct;
const pct = (rate: number) => `${Math.round(rate * 100)}%`;

/**
 * Why a promotion is refused, in plain words (D-ORC34: the screen says why before the owner asks). The
 * thresholds are read from `OPS_PROMOTION_RULES`, never restated, so the sentence moves when the rule does.
 */
export const OPS_REFUSAL_WORDS: Record<PromotionRefusal | ListRefusal, string> = {
  same_mode: "It is already in this mode.",
  skips_a_rung: "A check moves up one step at a time.",
  above_risk_ceiling: "Its actions are not allowed to run this far on their own.",
  too_few_reviewed: `Fewer than ${W.minReviewed} of its decisions have been reviewed.`,
  real_rate_below_threshold: `Fewer than ${pct(W.minRealRate)} of the reviewed decisions were judged a real problem.`,
  too_few_confirmed: `Fewer than ${A.minConfirmed} of its prepared actions have been confirmed or rejected.`,
  unchanged_rate_below_threshold: `Fewer than ${pct(A.minUnchangedRate)} of the prepared actions were approved as prepared.`,
  span_too_short: `The decisions do not yet span ${W.minSpanDays} calendar days, so one unusual day could carry the promotion.`,
  harmful_sends: "A send was found harmful. Fix the cause, then gather fresh evidence.",
  harm_unchecked: "Some sends could not be checked for harm, so \"no harmful sends\" has not been measured.",
  evidence_inconsistent: "The evidence does not add up. Tell support before promoting.",
  evidence_not_recorded: "No reviews are recorded yet.",
  pilot_empty: "The pilot list is empty. Choose the trucks it may act on first.",
  holdout_empty: "The holdout list is empty. Choose the trucks it compares against.",
};

/** A refusal the map does not know is shown as its key: it still refuses, and the screen says so. */
export const refusalWords = (code: string): string => (OPS_REFUSAL_WORDS as Record<string, string>)[code] ?? code;

export const OPS_VERDICT_WORDS: Record<OpsReviewVerdict, string> = {
  real: "Real",
  not_real: "Not real",
  cannot_tell: "Can't tell",
};

export const OPS_HARM_WORDS: Record<OpsHarmKind, string> = {
  after_opt_out: "Sent after the driver opted out",
  quiet_hours: "Sent outside allowed hours",
  driving: "Sent while the driver was driving",
  wrong_driver: "Sent to the wrong driver",
  in_shop: "Sent while the truck was in the shop",
  duplicate: "Sent twice",
  limit_exceeded: "Sent past a daily limit",
  wrong_content: "The message said the wrong thing",
  dispute_upheld: "The driver disputed it and was right",
};

export const OPS_WHY_WORDS: Record<OpsReviewItem["why"], { label: string; tone: "neutral" | "danger" | "caution" }> = {
  sampled: { label: "Sampled", tone: "neutral" },
  harm_flagged: { label: "Flagged as harmful", tone: "danger" },
  disputed: { label: "Driver disputed", tone: "caution" },
};

/** "stale_position" → "Stale position"; "idleMinutes" → "Idle minutes". A key's own words, never invented. */
export function keyWords(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}

/** A playbook's name on screen. The contract declares no label (finding for lane K), so it is its key's words. */
export const playbookName = (key: string): string => keyWords(key);

/** What the decision was: what the check did, or would have done, or why it held. */
export function decisionWords(item: Pick<OpsReviewItem, "decision" | "outcome" | "holdReason">): string {
  if (item.decision === "hold") return item.holdReason ? `Held: ${keyWords(item.holdReason)}` : "Held";
  if (item.outcome === "acted") return "Acted: the action was sent";
  if (item.outcome === "awaiting_confirm") return "Prepared the action for a person to confirm";
  if (item.outcome === "would_act") return "Would have acted (in Watch nothing is sent)";
  return keyWords(item.outcome);
}

/** Only a send can be harmful (0703 `ops_record_review` refuses a harm on a decision that sent nothing). */
export const decisionSent = (item: Pick<OpsReviewItem, "outcome">): boolean => item.outcome === "acted";

export interface FactLine {
  label: string;
  value: string;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const MAX_DEPTH = 3;
const MAX_LINES = 60;

function scalarWords(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") return ISO_INSTANT.test(v) ? formatDisplayDateTime(v) : v === "" ? "—" : v;
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
  return String(v);
}

/**
 * What the playbook saw (`detail.facts`, D-ORC31), as label/value lines: each key in its own words, nested
 * objects as "Parent · child", a list of plain values joined and a list of records counted, times in the
 * product's one date format.
 *
 * GENERIC, and deliberately so. The facts are each playbook's own shape, and no playbook declares how its facts
 * read (lane K/P finding, ORC-R2b log). Writing idling's words here would put one playbook's knowledge in the
 * page, a second home for its facts; this reads every playbook the same way and invents nothing. It is replaced
 * by the playbook's own summary once the contract carries one.
 */
export function factLines(facts: unknown): FactLine[] {
  const out: FactLine[] = [];
  const walk = (v: unknown, path: string[], depth: number) => {
    if (out.length >= MAX_LINES) return;
    const label = path.map(keyWords).join(" · ") || "Facts";
    if (Array.isArray(v)) {
      const plain = v.every((x) => x === null || typeof x !== "object");
      out.push({ label, value: v.length === 0 ? "None" : plain ? v.map(scalarWords).join(", ") : `${v.length} ${v.length === 1 ? "record" : "records"}` });
      return;
    }
    if (v !== null && typeof v === "object") {
      if (depth >= MAX_DEPTH) {
        out.push({ label, value: `${Object.keys(v).length} more facts` });
        return;
      }
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, [...path, k], depth + 1);
      return;
    }
    out.push({ label, value: scalarWords(v) });
  };
  walk(facts, [], 0);
  return out;
}

/**
 * A rate and its Wilson lower bound (D-ORC32): "95% (95 of 100), at least 88%"; a dash with nothing counted.
 * The bound is rounded DOWN, so "at least" stays true: 95 of 100 bounds at 0.888, which is not "at least 89%".
 */
export function rateWords(part: number, whole: number, lowerBound: number | null): string {
  if (whole === 0) return "—";
  const rate = `${pct(part / whole)} (${part} of ${whole})`;
  return lowerBound === null ? rate : `${rate}, at least ${Math.floor(lowerBound * 100)}%`;
}
