/**
 * LOG-5 `economics` — each load's rate per mile over ALL its miles, set against our own loads of about the
 * same length (DISPATCH-WORKERS-PLAN §5.3, D-DSW69, D-DSW118). Stage 1 only: no fuel, tolls or pay.
 *
 * ── WHY A RATIO TO A LENGTH BAND, NOT THE BARE FIGURE (D-DSW69, M41) ──────────────────────────────
 * Rate per mile is the owner's measure (2026-12-10), with the empty miles to the pickup counted. A bare rate
 * per mile still favours the shortest loads: on 4,301 of our loads the middle figure under 150 miles was 1.4×
 * that of loads over 800 even with the empty miles added (M41). So each load is ordered by how far it stands
 * above or below the middle of OUR OWN loads of the same length band, on the same all-miles basis.
 *
 * ── A THIN BAND BORROWS FROM ITS NEIGHBOUR (D-DSW118) ─────────────────────────────────────────────
 * A band with fewer of our loads than `minLoadsPerBand` is merged with the next longer band, then the next,
 * until it has enough, and the merge is recorded on every load it touches. A list sorted on two measures has no
 * meaning, so the bare figure is used only when our WHOLE basis is too thin, and then for every load in the
 * search (`measure: "bare_rate_per_mile"`). The longest band has no longer neighbour; when it is thin alone it
 * borrows from the next shorter one — the only neighbour it has (D-DSW118 as ruled 2026-12-11).
 *
 * ── THE LURE GUARD (D-DSW69, D-DSW48) ─────────────────────────────────────────────────────────────
 * A rate far above its band is a warning to verify the broker, never a reason to rank the load higher. A ratio
 * above `lureCapRatio` is ordered AT the cap and marked `lure`. How far is "far" is not set (§17, "from the first
 * month of postings in Shadow"), so the caller passes it; null means not set, and then nothing is capped and
 * each load says so (`lure: "cap_not_set"`), so Shadow can count what a cap would have touched.
 *
 * ── WHAT IS NOT DONE HERE ─────────────────────────────────────────────────────────────────────────
 * - A missing rate is never guessed: the load is `no_rate` and goes after the rated ones (`economicsOrder`).
 * - Days of truck time are carried for display and order nothing.
 * - Our own open loads first (D-DSW66) and fit are the order rule's (D-DSW89), not this unit's.
 *
 * Pure (D-DSW16). Figures are plain numbers in the caller's currency; nothing here knows a dollar amount.
 */
import { unitMeta, unknownAnswer, isUnknown, type UnitAnswer } from "../unit.js";

export const ECONOMICS_UNIT = unitMeta("economics", 1);

/**
 * The upper edges of the length bands, in loaded miles: under 150, 150–299, 300–499, 500–799, 800 and more —
 * M41's five, which §17 sets as the start ("DSW-M0 may reset them"). A load of exactly an edge is in the longer band.
 */
export const M41_BAND_EDGES: readonly number[] = [150, 300, 500, 800];

/** One of our own past loads, as RES-12 reads it (D-DSW41: it reads; this computes). */
export interface BasisLoad {
  loadedMiles: number;
  emptyMiles: number;
  rate: number;
}

export interface CandidateLoad {
  loadId: string;
  /** The posted or agreed rate; null when none is posted. Never filled in by a guess. */
  rate: number | null;
  emptyMiles: UnitAnswer<number>;
  loadedMiles: UnitAnswer<number>;
  /** Days of truck time (LOG-17), carried for display only. */
  truckDays: UnitAnswer<number>;
}

export interface EconomicsPolicy {
  bandEdges: readonly number[];
  /** §17 "Loads a rung needs": from M17, confirmed per rung in DSW-M0. */
  minLoadsPerBand: number;
  /** §17 "How far above the band is unusually high": not set until Shadow's first month; null = not set. */
  lureCapRatio: number | null;
}

/**
 * The policy Shadow starts with (MAIN's ruling on RULES Q2, board 2026-12-11):
 * - `minLoadsPerBand` 13: M17 found that below about 13 loads a week most of the week-to-week movement in our rate
 *   per mile is noise (§17 "Loads a rung needs"). DSW-M0 confirms it per rung (RSCH measures it).
 * - `lureCapRatio` null: the cap is set from a measured spread (§17). Outside postings, the only lures, arrive in
 *   Build 3, so nothing is lost by recording `cap_not_set` until then.
 */
export const SHADOW_ECONOMICS_POLICY: EconomicsPolicy = {
  bandEdges: M41_BAND_EDGES,
  minLoadsPerBand: 13,
  lureCapRatio: null,
};

/** A band as compared against: the bands merged into it, and the middle of its loads' rate per mile. */
export interface ComparisonBand {
  /** Indexes into the bands made from `bandEdges` (0 = shortest). One index = no merge. */
  bands: number[];
  fromMiles: number;
  /** Exclusive; null = no upper edge. */
  toMiles: number | null;
  loads: number;
  medianRatePerMile: number;
}

export type LureMark = "none" | "capped" | "cap_not_set";

export interface LoadEconomics {
  loadId: string;
  emptyMiles: number;
  allMiles: number;
  /** null when no rate is posted. */
  ratePerMile: number | null;
  /** The band compared against — null under the bare measure or with no rate. */
  comparedWith: ComparisonBand | null;
  /** rate per mile ÷ the band's middle; null under the bare measure or with no rate. */
  ratioToBand: number | null;
  /** What orders the load: the ratio (capped), or under the bare measure the rate per mile; null with no rate. */
  orderValue: number | null;
  lure: LureMark;
  truckDays: UnitAnswer<number>;
}

export interface Economics {
  /** One measure for the whole search (D-DSW118). */
  measure: "ratio_to_band" | "bare_rate_per_mile";
  /** Why the bare measure was used; null otherwise. */
  bareWhy: string | null;
  /** The comparison band each length band resolved to, shortest first. */
  bands: ComparisonBand[];
  loads: Array<UnitAnswer<LoadEconomics>>;
}

/** The index of the band a length falls in. */
export function bandIndex(loadedMiles: number, edges: readonly number[]): number {
  const i = edges.findIndex((edge) => loadedMiles < edge);
  return i === -1 ? edges.length : i;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

function checkPolicy(p: EconomicsPolicy): void {
  for (let i = 0; i < p.bandEdges.length; i += 1) {
    const e = p.bandEdges[i] as number;
    if (!(e > 0) || (i > 0 && e <= (p.bandEdges[i - 1] as number))) throw new Error("economics(): band edges must be positive and rising");
  }
  if (!Number.isInteger(p.minLoadsPerBand) || p.minLoadsPerBand < 1) throw new Error("economics(): minLoadsPerBand must be a positive integer");
  if (p.lureCapRatio != null && !(p.lureCapRatio > 0)) throw new Error("economics(): lureCapRatio must be positive or null");
}

/** Our own loads' rate per mile on the all-miles basis, by length band. Loads with no miles or no rate are not a basis. */
function basisByBand(basis: readonly BasisLoad[], edges: readonly number[]): number[][] {
  const by: number[][] = Array.from({ length: edges.length + 1 }, () => []);
  for (const b of basis) {
    const miles = b.loadedMiles + b.emptyMiles;
    if (!(b.loadedMiles > 0) || !(miles > 0) || !(b.rate > 0)) continue;
    (by[bandIndex(b.loadedMiles, edges)] as number[]).push(b.rate / miles);
  }
  return by;
}

/**
 * D-DSW118: each band, merged with the next longer ones until it holds `min` loads; the longest bands, when the
 * run to the end is still thin, with the next shorter. Null when the whole basis is thin.
 */
function comparisonBands(by: number[][], edges: readonly number[], min: number): ComparisonBand[] | null {
  if (by.reduce((n, b) => n + b.length, 0) < min) return null;
  const span = (lo: number, hi: number): ComparisonBand => {
    const values = by.slice(lo, hi + 1).flat();
    return {
      bands: Array.from({ length: hi - lo + 1 }, (_, k) => lo + k),
      fromMiles: lo === 0 ? 0 : (edges[lo - 1] as number),
      toMiles: hi >= edges.length ? null : (edges[hi] as number),
      loads: values.length,
      medianRatePerMile: median(values),
    };
  };
  const last = by.length - 1;
  return by.map((_, i) => {
    let hi = i;
    while (hi < last && by.slice(i, hi + 1).flat().length < min) hi += 1;
    let lo = i;
    while (lo > 0 && by.slice(lo, hi + 1).flat().length < min) lo -= 1;
    return span(lo, hi);
  });
}

/** LOG-5. Pure; the same input gives the same answer. */
export function economics(input: { candidates: readonly CandidateLoad[]; basis: readonly BasisLoad[]; policy: EconomicsPolicy }): Economics {
  const { policy } = input;
  checkPolicy(policy);
  const bands = comparisonBands(basisByBand(input.basis, policy.bandEdges), policy.bandEdges, policy.minLoadsPerBand);
  const bareWhy = bands ? null : `our own basis holds fewer than ${policy.minLoadsPerBand} loads with miles and a rate in all bands together`;

  const loads = input.candidates.map((c): UnitAnswer<LoadEconomics> => {
    if (isUnknown(c.loadedMiles)) return unknownAnswer(`load ${c.loadId}: loaded miles unknown (${c.loadedMiles.unknownWhy})`);
    if (isUnknown(c.emptyMiles)) return unknownAnswer(`load ${c.loadId}: empty miles unknown (${c.emptyMiles.unknownWhy})`);
    const allMiles = c.loadedMiles + c.emptyMiles;
    if (!(c.loadedMiles > 0) || c.emptyMiles < 0) return unknownAnswer(`load ${c.loadId}: its miles are not a trip (${c.loadedMiles} loaded, ${c.emptyMiles} empty)`);
    const base = { loadId: c.loadId, emptyMiles: c.emptyMiles, allMiles, truckDays: c.truckDays };
    if (c.rate == null) return { ...base, ratePerMile: null, comparedWith: null, ratioToBand: null, orderValue: null, lure: "none" };
    const ratePerMile = c.rate / allMiles;
    if (!bands) return { ...base, ratePerMile, comparedWith: null, ratioToBand: null, orderValue: ratePerMile, lure: "none" };
    const comparedWith = bands[bandIndex(c.loadedMiles, policy.bandEdges)] as ComparisonBand;
    const ratioToBand = ratePerMile / comparedWith.medianRatePerMile;
    const cap = policy.lureCapRatio;
    const lure: LureMark = cap == null ? "cap_not_set" : ratioToBand > cap ? "capped" : "none";
    return { ...base, ratePerMile, comparedWith, ratioToBand, orderValue: lure === "capped" ? (cap as number) : ratioToBand, lure };
  });

  return { measure: bands ? "ratio_to_band" : "bare_rate_per_mile", bareWhy, bands: bands ?? [], loads };
}

/**
 * The economics part of the order (D-DSW69): rated loads by `orderValue`, highest first; then the loads with no
 * rate posted, by fewest empty miles. Ties keep the input order. A load whose miles are unknown is not in the
 * order: it carries its reason in `loads`, and the flow hands it on as D-DSW18 says. Returns load ids.
 */
export function economicsOrder(result: Economics): string[] {
  const known = result.loads.filter((l): l is LoadEconomics => !isUnknown(l));
  const rated = known.filter((l) => l.orderValue != null).sort((a, b) => (b.orderValue as number) - (a.orderValue as number));
  const unrated = known.filter((l) => l.orderValue == null).sort((a, b) => a.emptyMiles - b.emptyMiles);
  return [...rated, ...unrated].map((l) => l.loadId);
}
