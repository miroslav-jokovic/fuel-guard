/**
 * The pilot and its matched holdout (OPERATIONS-ORCHESTRATOR-PLAN D-ORC11, Q-ORC5 ruled "20 pilot + 20 matched
 * holdout, matched by model year and lane, including MY2027 trucks"; step ORC-P2).
 *
 * This PROPOSES a list from data; it decides nothing. The owner confirms it (Q-ORC5), and only the owner writes
 * pilot and holdout, through the settings route (ORC-K4). The input is one row per active truck, produced by
 * the read-only query in orchestrator-log/2026-12-03-ORC-P2.md; no list is ever typed by hand.
 *
 * ── HOW A PAIR IS MADE ────────────────────────────────────────────────────────────────────────────
 * The target metric is idle hours per truck per day (D-ORC26: "holdout vs pilot difference in the target
 * metric"). Two trucks of the same model year and the same lane are a pair when they sit next to each other in
 * idle hours, so each pilot truck has a twin that idles about as much and runs the same roads in the same kind
 * of truck — the difference the week measures is then the playbook's, not the fleet mix's.
 *   1. Within each (model year, lane), sorted by idle hours, neighbours pair: 1–2, 3–4, …
 *   2. A truck left alone in its lane pairs with its model year's other leftovers the same way, marked
 *      `year_only` — still a model-year match, honestly labelled as not a lane match.
 *   3. Which of the two is the pilot is a coin per pair, from `seed` (a fixed hash, so the same seed and the
 *      same input give the same list, and nobody picks which truck gets the treatment).
 *
 * ── WHICH PAIRS ───────────────────────────────────────────────────────────────────────────────────
 * Pairs are allotted to model years in proportion to the model year's share of the pairable trucks (largest
 * remainder), so the pilot looks like the fleet. MY2027 gets at least one pair when it has one (Q-ORC5: "mixed
 * MY2027 so tires can join"). Inside a model year, lane matches before year-only ones, then the pairs that idle
 * most — that is where the effect can be seen within weeks.
 *
 * ── THE MINIMUM DETECTABLE EFFECT (D-ORC44, ORC-P2b) ──────────────────────────────────────────────
 * Before the pilot starts, the selection says how small an effect it could see. The design is matched pairs, so
 * the effect is read from each pair's difference (pilot − holdout), and its noise is the spread of those
 * differences at BASELINE: two trucks paired on their 28-day idle hours still differ by this much without any
 * treatment. The unit of analysis is the truck, not the truck-day — each truck's 28 days are collapsed into its
 * mean, which is how errors clustered by truck are honoured (a truck's days are serially correlated, so counting
 * them as independent would claim a precision the data does not have). Then, for a two-sided 5% test at 80% power:
 *
 *     MDE = (z₀.₉₇₅ + z₀.₈₀) · sd(pair differences) / √pairs
 *
 * stated in idle hours per truck per day and as a share of the pilot's baseline mean. `detects20pct` answers the
 * plan's question directly: can 4 weeks of this pilot see a 20% reduction? If not, the pilot runs longer — never
 * wider before the effect is measured (D-ORC44). Labelled limits: the normal quantiles understate a 20-pair
 * t-test's by about 5% (t₁₉ gives 2.09 + 0.86 = 2.95 against 2.80), and a longer pilot narrows only the within-
 * truck noise this baseline-mean figure already averages over, so "runs longer" is the owner's call on the
 * same figure, not a second computation.
 *
 * ── WHO IS IN IT ──────────────────────────────────────────────────────────────────────────────────
 * An empty selection is an empty pilot, and an empty pilot is NOBODY (D-ORC34): no pair, no pilot truck. Every
 * truck is in at most one pair, so pilot ∩ holdout = ∅ by construction (pilotSelection.test.ts).
 *
 * Pure: no clock, no randomness beyond the seed.
 */

export const PILOT_PAIRS = 20;
/** Q-ORC5: the newest trucks, so the tires playbook (ORC-P3) can join the same pilot. */
export const PILOT_REQUIRED_MODEL_YEAR = 2027;

export interface PilotCandidate {
  vehicleId: string;
  unit: string;
  /** `vehicles.year`. */
  modelYear: number | null;
  /** The truck's most frequent lane over the query's window, e.g. `IL>TX`; null with no loads. */
  lane: string | null;
  /** Idle hours per day over the query's window; null when the truck reported no stops at all. */
  idleHoursPerDay: number | null;
}

export type PilotMatch = "year_and_lane" | "year_only";
export interface PilotPair {
  pilot: PilotCandidate;
  holdout: PilotCandidate;
  matchedOn: PilotMatch;
}
export type PilotExclusion = "no_model_year" | "no_lane" | "no_idle_data";

export interface PilotSelection {
  pairs: PilotPair[];
  pilot: PilotCandidate[];
  holdout: PilotCandidate[];
  /** Fewer pairs could be made than asked for. */
  short: boolean;
  excluded: { vehicleId: string; unit: string; reason: PilotExclusion }[];
  /** How alike the two groups are on the target metric: means, and the standardised mean difference. */
  balance: { pilotMeanIdleHours: number; holdoutMeanIdleHours: number; standardizedDifference: number };
  modelYearPairs: Record<string, number>;
  /** D-ORC44: the smallest effect this pilot could detect, from the pairs' baseline differences (header). */
  minimumDetectableEffect: PilotMde;
}

/** Two-sided α = 0.05 and power 0.80, as normal quantiles (header: the labelled small-sample limit). */
export const PILOT_MDE_Z = 1.959964 + 0.841621;
/** The plan's yardstick (D-ORC44): a pilot that cannot see a 20% reduction runs longer. */
export const PILOT_MDE_TARGET_REDUCTION = 0.2;

export interface PilotMde {
  pairs: number;
  /** Standard deviation of (pilot − holdout) idle hours per day across the pairs, at baseline. Null below 2 pairs. */
  pairDifferenceSd: number | null;
  /** Idle hours per truck per day. Null when it cannot be computed (fewer than 2 pairs). */
  hoursPerDay: number | null;
  /** `hoursPerDay` over the pilot's baseline mean. Null when either is unknown or the mean is 0. */
  shareOfPilotMean: number | null;
  /** Whether a 20% reduction is at least the MDE. False when it cannot be computed: unknown is not "yes". */
  detects20pct: boolean;
}

/** FNV-1a, 32-bit: a fixed, portable hash, so the coin is the same on every machine. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

type Usable = PilotCandidate & { modelYear: number; idleHoursPerDay: number };
type Pair = { a: Usable; b: Usable; matchedOn: PilotMatch };

const byIdle = (x: Usable, y: Usable) => y.idleHoursPerDay - x.idleHoursPerDay || x.unit.localeCompare(y.unit) || x.vehicleId.localeCompare(y.vehicleId);

/** Neighbours by idle hours pair; an odd one out is returned. */
function pairUp(trucks: Usable[], matchedOn: PilotMatch): { pairs: Pair[]; left: Usable[] } {
  const sorted = [...trucks].sort(byIdle);
  const pairs: Pair[] = [];
  for (let i = 0; i + 1 < sorted.length; i += 2) pairs.push({ a: sorted[i]!, b: sorted[i + 1]!, matchedOn });
  return { pairs, left: sorted.length % 2 ? [sorted[sorted.length - 1]!] : [] };
}

function groupBy<T>(xs: readonly T[], key: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of xs) out.set(key(x), [...(out.get(key(x)) ?? []), x]);
  return out;
}

/** Largest-remainder shares of `total` pairs over each year's available pairs, with the required year's floor. */
function allot(available: Map<number, number>, total: number, requiredYear: number): Map<number, number> {
  const sum = [...available.values()].reduce((a, b) => a + b, 0);
  const want = Math.min(total, sum);
  const out = new Map<number, number>();
  if (want === 0) return out;
  const years = [...available.keys()].sort((a, b) => a - b);
  const exact = years.map((y) => ({ y, q: (available.get(y)! / sum) * want }));
  for (const { y, q } of exact) out.set(y, Math.min(available.get(y)!, Math.floor(q)));
  if ((available.get(requiredYear) ?? 0) > 0 && (out.get(requiredYear) ?? 0) === 0) out.set(requiredYear, 1);
  const given = () => [...out.values()].reduce((a, b) => a + b, 0);
  // Over by the floor: take back from the largest share that can spare one (never the required year's floor).
  while (given() > want) {
    const y = years.filter((x) => (out.get(x) ?? 0) > (x === requiredYear ? 1 : 0)).sort((a, b) => out.get(b)! - out.get(a)! || b - a)[0]!;
    out.set(y, out.get(y)! - 1);
  }
  // Under: the largest remainders first, among years with pairs left.
  const order = [...exact].sort((a, b) => b.q - Math.floor(b.q) - (a.q - Math.floor(a.q)) || a.y - b.y);
  while (given() < want) {
    const next = order.find(({ y }) => (out.get(y) ?? 0) < available.get(y)!) ?? null;
    if (!next) break;
    out.set(next.y, (out.get(next.y) ?? 0) + 1);
    order.push(order.splice(order.indexOf(next), 1)[0]!);
  }
  return out;
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const variance = (xs: readonly number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
};

export function selectPilot(
  candidates: readonly PilotCandidate[],
  opts: { seed: string; pairs?: number; requiredModelYear?: number },
): PilotSelection {
  const want = opts.pairs ?? PILOT_PAIRS;
  const requiredYear = opts.requiredModelYear ?? PILOT_REQUIRED_MODEL_YEAR;
  const excluded: PilotSelection["excluded"] = [];
  const usable: Usable[] = [];
  for (const c of candidates) {
    const reason: PilotExclusion | null =
      c.modelYear === null ? "no_model_year" : c.lane === null ? "no_lane" : c.idleHoursPerDay === null || !Number.isFinite(c.idleHoursPerDay) ? "no_idle_data" : null;
    if (reason) excluded.push({ vehicleId: c.vehicleId, unit: c.unit, reason });
    else usable.push(c as Usable);
  }

  const byYear = new Map<number, Pair[]>();
  for (const [, trucks] of groupBy(usable, (t) => String(t.modelYear))) {
    const year = trucks[0]!.modelYear;
    const laneMatched: Pair[] = [];
    const leftovers: Usable[] = [];
    for (const [, lane] of groupBy(trucks, (t) => t.lane!)) {
      const r = pairUp(lane, "year_and_lane");
      laneMatched.push(...r.pairs);
      leftovers.push(...r.left);
    }
    const yearOnly = pairUp(leftovers, "year_only").pairs;
    const strength = (p: Pair) => p.a.idleHoursPerDay + p.b.idleHoursPerDay;
    byYear.set(year, [...laneMatched.sort((p, q) => strength(q) - strength(p)), ...yearOnly.sort((p, q) => strength(q) - strength(p))]);
  }

  const shares = allot(new Map([...byYear].map(([y, ps]) => [y, ps.length])), want, requiredYear);
  const chosen: Pair[] = [...shares].sort(([a], [b]) => a - b).flatMap(([y, n]) => byYear.get(y)!.slice(0, n));
  const pairs: PilotPair[] = chosen.map((p) => {
    const [first, second] = [p.a, p.b].sort((x, y) => x.vehicleId.localeCompare(y.vehicleId));
    // The TOP bit: FNV-1a's lowest bit is only the parity of the input's characters, a coin a seed barely moves.
    const heads = fnv1a(`${opts.seed}:${first!.vehicleId}:${second!.vehicleId}`) >>> 31 === 0;
    return { pilot: heads ? first! : second!, holdout: heads ? second! : first!, matchedOn: p.matchedOn };
  });

  const pilot = pairs.map((p) => p.pilot);
  const holdout = pairs.map((p) => p.holdout);
  const pi = pilot.map((t) => t.idleHoursPerDay!);
  const ho = holdout.map((t) => t.idleHoursPerDay!);
  const pooled = Math.sqrt((variance(pi) + variance(ho)) / 2);
  const diffs = pairs.map((p) => p.pilot.idleHoursPerDay! - p.holdout.idleHoursPerDay!);
  const pairDifferenceSd = diffs.length >= 2 ? Math.sqrt(variance(diffs)) : null;
  const hoursPerDay = pairDifferenceSd === null ? null : (PILOT_MDE_Z * pairDifferenceSd) / Math.sqrt(diffs.length);
  const shareOfPilotMean = hoursPerDay === null || mean(pi) === 0 ? null : hoursPerDay / mean(pi);
  const minimumDetectableEffect: PilotMde = {
    pairs: diffs.length,
    pairDifferenceSd,
    hoursPerDay,
    shareOfPilotMean,
    detects20pct: shareOfPilotMean !== null && shareOfPilotMean <= PILOT_MDE_TARGET_REDUCTION,
  };
  const modelYearPairs: Record<string, number> = {};
  for (const p of pairs) modelYearPairs[String(p.pilot.modelYear)] = (modelYearPairs[String(p.pilot.modelYear)] ?? 0) + 1;
  return {
    pairs,
    pilot,
    holdout,
    short: pairs.length < want,
    excluded,
    balance: {
      pilotMeanIdleHours: mean(pi),
      holdoutMeanIdleHours: mean(ho),
      standardizedDifference: pooled === 0 ? 0 : (mean(pi) - mean(ho)) / pooled,
    },
    modelYearPairs,
    minimumDetectableEffect,
  };
}
