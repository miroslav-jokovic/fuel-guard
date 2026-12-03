import { readersAgree, type FieldEvidence } from "./fieldEvidenceContract.js";
import type { TieOut } from "./stopReadVerdict.js";

/**
 * The McLeod tie-out (LOAD-WIZARD-PLAN D-LW2.4, D-LW3.5): a stop BOL's read against the order it belongs to — the
 * BOL number, the shipper, the pieces and the weight. Its answer is `stopReadVerdict`'s `tieOut` input.
 *
 * Only a value BOTH readers read the same is compared (`readersAgree === true`), so a misread can never make the
 * paper "agree" with the order by luck. The order side is what the McLeod mirror already holds on `loads`:
 * `bol_number` (0659, orders.blnum), `pieces` and `weight_lbs` (0366), and the pickup stop's `location_name`.
 *
 *   agrees     the BOL number AND the weight agree, and nothing compared disagrees;
 *   disagrees  any field both sides carry differs — the plan's "did you miss a page?" (D-LW3.5);
 *   unknown    otherwise: the BOL number or the weight could not be compared on one side.
 *
 * Why the BOL number and the weight are required and the pieces and shipper are not: the number says it is this
 * order's paper and the weight says it is all of it, while McLeod often carries no piece count (0366's `pieces` is
 * null on most orders) and the shipper's name is typed by a person in each system. A piece count or shipper that
 * IS present on both sides and differs still stops the paper. This is a recommendation recorded in the W6b progress
 * note (open question Q-LW5 in the plan); the owner may make pieces or shipper required.
 *
 * Weight: McLeod's `orders.weight` is whichever figure the customer gave, gross or net, so it agrees with either
 * the paper's total (`freight.weight`) or its net (`freight.netWeight`), within WEIGHT_TOLERANCE, after kg → lb.
 */
export const WEIGHT_TOLERANCE = 0.01;
const KG_TO_LB = 2.20462;

export interface TieOutOrder {
  bolNumber: string | null;
  pieces: number | null;
  weightLb: number | null;
  shipperName: string | null;
}

export type TieOutField = "bolNumber" | "weight" | "pieces" | "shipper";
export type TieOutOutcome = "agrees" | "disagrees" | "unknown";

export interface BolTieOut {
  tieOut: TieOut;
  checks: Record<TieOutField, TieOutOutcome>;
}

export function bolTieOut(evidence: readonly FieldEvidence[], order: TieOutOrder): BolTieOut {
  const agreed = (path: string): unknown => {
    const e = evidence.find((x) => x.path === path);
    return e && readersAgree(e) === true ? e.value : null;
  };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : null);

  const checks: Record<TieOutField, TieOutOutcome> = {
    bolNumber: compare(text(agreed("identity.bolNumber")), text(order.bolNumber), (a, b) => normalId(a) === normalId(b)),
    weight: weightCheck(agreed, order.weightLb),
    pieces: compare(num(agreed("freight.pieces")), order.pieces, (a, b) => a === b),
    shipper: compare(text(agreed("parties.shipper.name")), text(order.shipperName), sameName),
  };
  const outcomes = Object.values(checks);
  const tieOut: TieOut = outcomes.includes("disagrees") ? "disagrees"
    : checks.bolNumber === "agrees" && checks.weight === "agrees" ? "agrees"
    : "unknown";
  return { tieOut, checks };
}

function compare<T>(read: T | null, order: T | null, same: (a: T, b: T) => boolean): TieOutOutcome {
  if (read === null || order === null) return "unknown";
  return same(read, order) ? "agrees" : "disagrees";
}

function weightCheck(agreed: (path: string) => unknown, orderLb: number | null): TieOutOutcome {
  if (orderLb === null || !(orderLb > 0)) return "unknown";
  const unit = agreed("freight.weightUnit");
  const toLb = (v: unknown) =>
    typeof v === "number" && v > 0 ? (unit === "kg" ? v * KG_TO_LB : unit === "lb" || unit === null ? v : null) : null;
  const printed = [toLb(agreed("freight.weight")), toLb(agreed("freight.netWeight"))].filter((v): v is number => v !== null);
  if (printed.length === 0) return "unknown";
  return printed.some((lb) => Math.abs(lb - orderLb) <= orderLb * WEIGHT_TOLERANCE) ? "agrees" : "disagrees";
}

/** A BOL number as both systems mean it: letters and digits only, upper case, leading zeros dropped. */
function normalId(v: string): string {
  return v.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^0+(?=.)/, "");
}

const NAME_NOISE = /\b(INC|LLC|LTD|CO|CORP|CORPORATION|COMPANY|THE)\b/g;
/** One shipper name contains the other, once case, punctuation and company suffixes are set aside. */
function sameName(a: string, b: string): boolean {
  const n = (s: string) => s.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(NAME_NOISE, " ").replace(/\s+/g, " ").trim();
  const x = n(a);
  const y = n(b);
  return x !== "" && y !== "" && (x.includes(y) || y.includes(x));
}
