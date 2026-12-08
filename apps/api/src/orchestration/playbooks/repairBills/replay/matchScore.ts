import type { BillHandOffReason, BillMatch, BillNumberFrom } from "../../../../modules/fleetpal/index.js";

/**
 * Scores the bill matcher (`fleetpal/bills/matchBill.ts`, RW-B2) against what a person did with the same bill in
 * FleetPal (REPAIR-WORKER-PLAN D-RW6). Pure, so the rules of the score are tested and the live run
 * (`matchReplay.ts`) only feeds it.
 *
 *   · A pick is `right`, `wrong`, or `none` (handed off before the rung, or the rung handed off).
 *   · A WRONG WRITE (D-RW6, RW-B2's acceptance: 0) is a wrong unit, store or work order on an attach, or a
 *     duplicate verdict on a bill the person entered as new (the bill would have been dropped). A wrong pick
 *     inside a hand-off is counted apart: nothing is written, but the person is shown it as found.
 *   · The bill's number is scored but is not a pick: the office types the same printed number two ways (RW-B2 log).
 */

export interface BillTruth {
  unitFleetpalId: string | null;
  storeFleetpalId: string | null;
  workOrderFleetpalId: string;
  /** The invoice number the person typed, in the matcher's normal form. */
  billNumber: string | null;
}

export type PickScore = "right" | "wrong" | "none";

export interface MatchScore {
  outcome: BillMatch["outcome"];
  reason: BillHandOffReason | null;
  unit: PickScore;
  store: PickScore;
  workOrder: PickScore;
  billNumber: PickScore;
  numberFrom: BillNumberFrom | null;
  wrongWrite: boolean;
  wrongInHandOff: boolean;
}

const pick = (got: string | undefined, want: string | null): PickScore => (got === undefined ? "none" : got === want ? "right" : "wrong");

export function scoreMatch(m: BillMatch, truth: BillTruth): MatchScore {
  const unit = pick("unitFleetpalId" in m ? m.unitFleetpalId : undefined, truth.unitFleetpalId);
  const store = pick("storeFleetpalId" in m ? m.storeFleetpalId : undefined, truth.storeFleetpalId);
  const workOrder = m.outcome === "attach" ? pick(m.workOrderFleetpalId, truth.workOrderFleetpalId) : "none";
  const billNumber = pick("billNumber" in m ? m.billNumber : undefined, truth.billNumber);
  const wrongWrite = (m.outcome === "attach" && (unit === "wrong" || store === "wrong" || workOrder === "wrong")) || m.outcome === "duplicate";
  return {
    outcome: m.outcome,
    reason: m.outcome === "hand_off" ? m.reason : null,
    unit,
    store,
    workOrder,
    billNumber,
    numberFrom: "numberFrom" in m ? (m.numberFrom ?? null) : null,
    wrongWrite,
    wrongInHandOff: m.outcome === "hand_off" && (unit === "wrong" || store === "wrong"),
  };
}

const tally = <K extends string>(keys: readonly K[]): Record<K, number> => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
const count = (xs: readonly string[]) => Object.fromEntries([...new Set(xs)].sort().map((x) => [x, xs.filter((y) => y === x).length]));

export function summariseMatches(scores: readonly MatchScore[]) {
  const picks = (f: (s: MatchScore) => string) => count(scores.map(f));
  const outcomes = tally(["attach", "duplicate", "hand_off"] as const);
  for (const s of scores) outcomes[s.outcome] += 1;
  return {
    bills: scores.length,
    outcomes,
    handOffReasons: count(scores.flatMap((s) => (s.reason ? [s.reason] : []))),
    unit: picks((s) => s.unit),
    store: picks((s) => s.store),
    workOrder: picks((s) => s.workOrder),
    billNumber: {
      invoice: count(scores.filter((s) => s.numberFrom === "invoice").map((s) => s.billNumber)),
      shop_work_order: count(scores.filter((s) => s.numberFrom === "shop_work_order").map((s) => s.billNumber)),
    },
    wrongWrites: scores.filter((s) => s.wrongWrite).length,
    wrongInHandOff: scores.filter((s) => s.wrongInHandOff).length,
  };
}
