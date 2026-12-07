/**
 * The truck-level half of the tire data contract (ORC-T1 v2, T1-4; `tireSignal.ts` is one position). Pure. Four
 * things only a whole truck — or the whole fleet — can tell about one tire:
 *
 * 1. **The slope prior** a new sensor uses until its own is learned: the median of the same truck's learned slopes,
 *    else the fleet's. Derived from the data every poll; no constant to keep in step with the fleet (plan §1 rule 4).
 * 2. **Position swaps** (F7: 43 in 30 days on 7 of 67 trucks, always left-outer↔right-inner or left-inner↔right-outer
 *    on one axle): two positions trade pressure AND temperature at the same instant. While a truck has swapped in
 *    the last TIRE_SWAP_HOLD_MS, its swapped pair is judged as a pair (plan §1 rule 5) — a flat is still a flat,
 *    the words just cannot name one tire.
 * 3. **A hot wheel** (F6, 826 at 111–113 °C, +67 °C over its axle with flat pressure): heat from outside the tire.
 *    A SHADOW fact only — 603 such episodes in 30 days against three brake jobs is not yet a signal anyone acts on.
 * 4. **The encoding** (`absolute | gauge | unknown`) from evidence, with its source (plan §1 rule 3) — never from a
 *    hand-kept make list, so a retrofit brand nobody has proven stays `unknown` and is judged in percent only.
 */
import { KPA_PER_PSI } from "./tirePressure.js";
import { TIRE_FLAT_CONFIRM_COUNT, TIRE_FLAT_MAX_KPA, type TireEncoding } from "./tireSignal.js";

const psi = (p: number) => p * KPA_PER_PSI;
const median = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

// ─── 1. Slope prior ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Before any tire in the fleet has learned a slope (the first days of the collector), this is the prior: the
 * measured median of 2,108 clean tire-days' per-tire fits was ~3 kPa/°C (2026-12-06). It is used only until one
 * learned slope exists anywhere in the fleet.
 */
export const TIRE_BOOTSTRAP_SLOPE = 3;

export function slopePrior(truckSlopes: readonly (number | null)[], fleetSlopes: readonly (number | null)[]): number {
  const own = truckSlopes.filter((a): a is number => a !== null);
  const fleet = fleetSlopes.filter((a): a is number => a !== null);
  return median(own) ?? median(fleet) ?? TIRE_BOOTSTRAP_SLOPE;
}

// ─── 2. Position swaps ───────────────────────────────────────────────────────────────────────────────────────────

/** A jump at least this large (corrected) is a candidate side of a swap (5 psi — seven sensor steps, F5). */
export const TIRE_SWAP_JUMP_KPA = psi(5);
/** Each side must land within this of the other's previous corrected pressure… */
export const TIRE_SWAP_MATCH_KPA = psi(2);
/** …and of its previous temperature. */
export const TIRE_SWAP_MATCH_C = 3;
/** The two frames compared are at most this far apart (three readings at the 5-minute cadence). */
export const TIRE_SWAP_GAP_MS = 15 * 60_000;
/** A swapped pair is judged as a pair until this long after its last swap. ESTIMATE (800 swapped 24 times a month). */
export const TIRE_SWAP_HOLD_MS = 24 * 3_600_000;

export interface TireFramePoint {
  correctedKpa: number;
  tempC: number;
  at: string;
}

/** Pairs of positions that traded pressure and temperature between the previous frame and this one. */
export function findSwaps(prev: ReadonlyMap<string, TireFramePoint>, now: ReadonlyMap<string, TireFramePoint>): Array<[string, string]> {
  const jumped = [...now.keys()].filter((p) => {
    const a = prev.get(p);
    const b = now.get(p)!;
    return a && Date.parse(b.at) - Date.parse(a.at) <= TIRE_SWAP_GAP_MS && Math.abs(b.correctedKpa - a.correctedKpa) >= TIRE_SWAP_JUMP_KPA;
  });
  const out: Array<[string, string]> = [];
  for (let i = 0; i < jumped.length; i++) {
    for (let j = i + 1; j < jumped.length; j++) {
      const [A, B] = [jumped[i]!, jumped[j]!].sort() as [string, string];
      const an = now.get(A)!;
      const bn = now.get(B)!;
      const ap = prev.get(A)!;
      const bp = prev.get(B)!;
      const traded =
        Math.abs(an.correctedKpa - bp.correctedKpa) <= TIRE_SWAP_MATCH_KPA &&
        Math.abs(bn.correctedKpa - ap.correctedKpa) <= TIRE_SWAP_MATCH_KPA &&
        Math.abs(an.tempC - bp.tempC) <= TIRE_SWAP_MATCH_C &&
        Math.abs(bn.tempC - ap.tempC) <= TIRE_SWAP_MATCH_C;
      if (traded) out.push([A, B]);
    }
  }
  return out;
}

/** The truck's swapped pairs still inside TIRE_SWAP_HOLD_MS, keyed `A|B` → last swap time. */
export function activeSwaps(swaps: Readonly<Record<string, string>>, nowIso: string): Array<[string, string]> {
  const now = Date.parse(nowIso);
  return Object.entries(swaps)
    .filter(([, at]) => now - Date.parse(at) < TIRE_SWAP_HOLD_MS)
    .map(([k]) => k.split("|") as [string, string]);
}

// ─── 3. Hot wheel (Shadow fact) ──────────────────────────────────────────────────────────────────────────────────

/** A tire this much hotter than its usual excess over the truck's other tires is a hot wheel. ESTIMATE (F6). */
export const TIRE_HOT_EXCESS_C = 20;
/** The usual excess learns with this weight per reading (EWMA). */
export const TIRE_EXCESS_ALPHA = 0.01;

/** The tire's temperature over the median of the truck's OTHER tires in the same frame (°C), null alone. */
export function excessOverTruck(position: string, frame: ReadonlyMap<string, TireFramePoint>): number | null {
  const me = frame.get(position);
  const others = [...frame].filter(([p]) => p !== position).map(([, v]) => v.tempC);
  const m = median(others);
  return me && m !== null ? me.tempC - m : null;
}

export const nextUsualExcess = (usual: number | null, excess: number): number =>
  usual === null ? excess : usual + TIRE_EXCESS_ALPHA * (excess - usual);

export const isHotWheel = (excess: number | null, usual: number | null): boolean =>
  excess !== null && usual !== null && excess - usual >= TIRE_HOT_EXCESS_C;

// ─── 4. Encoding from evidence ───────────────────────────────────────────────────────────────────────────────────

export type TireEncodingSource = "tire_check" | "observed_flat" | "same_model" | "none";
/** Strongest first: a person's gauge beats a flat seen in the data beats inheritance from the same model. */
export const TIRE_ENCODING_SOURCES: readonly TireEncodingSource[] = ["tire_check", "observed_flat", "same_model", "none"];

/** A flat reading this close to zero (with a live temperature) proves a gauge sensor (F2: Freightliner flats read 4). */
export const TIRE_GAUGE_FLAT_MAX_KPA = 30;
/** A flat parked within this of the truck's barometer proves an absolute sensor (F2: International flats park at ~104). */
export const TIRE_ABSOLUTE_FLAT_BAND_KPA = 12;
/** …for at least this many readings (6 h at the 5-minute cadence; a gauge tire passing ~100 on its way down does not park). */
export const TIRE_ABSOLUTE_FLAT_READINGS = 72;

export interface TireFlatRun {
  /** Flat readings (≤ TIRE_FLAT_MAX_KPA, live temperature) in one unbroken run, oldest first. */
  kpa: readonly number[];
  /** The truck's barometer over the run (kPa). */
  baroKpa: number | null;
}

/** What one flat run proves about the sensor's encoding, or null if nothing. */
export function encodingFromFlat(run: TireFlatRun): Exclude<TireEncoding, "unknown"> | null {
  if (run.kpa.some((k) => k <= TIRE_GAUGE_FLAT_MAX_KPA)) return "gauge";
  if (run.baroKpa === null || run.kpa.length < TIRE_ABSOLUTE_FLAT_READINGS) return null;
  const parked = run.kpa.every((k) => k <= TIRE_FLAT_MAX_KPA && Math.abs(k - run.baroKpa!) <= TIRE_ABSOLUTE_FLAT_BAND_KPA);
  return parked ? "absolute" : null;
}

/**
 * The same proof read from a position's fold state (what the collector keeps between polls: the run's length and
 * its newest reading, not every reading). Only while the NEWEST reading is itself a flat measurement: a dropout
 * after a flat leaves `lastKpa` at 0, and that zero is a sensor that did not answer, not a tire at zero — measured
 * on the 2026-12-06 replay, where one such dropout on an absolute International (842) read as "gauge" and would
 * have cost every truck of its model its inherited encoding. Gauge needs TIRE_FLAT_CONFIRM_COUNT flat readings, the
 * newest near zero; absolute needs a run of TIRE_ABSOLUTE_FLAT_READINGS still parked at the barometer.
 */
export function encodingFromFlatState(
  s: { flatCount: number; dropoutCount: number; lastKpa: number | null },
  baroKpa: number | null,
): Exclude<TireEncoding, "unknown"> | null {
  if (s.dropoutCount > 0 || s.flatCount < TIRE_FLAT_CONFIRM_COUNT || s.lastKpa === null) return null;
  if (s.lastKpa <= TIRE_GAUGE_FLAT_MAX_KPA) return "gauge";
  if (s.flatCount >= TIRE_ABSOLUTE_FLAT_READINGS && baroKpa !== null && Math.abs(s.lastKpa - baroKpa) <= TIRE_ABSOLUTE_FLAT_BAND_KPA) return "absolute";
  return null;
}

export interface TruckEncoding {
  vehicleId: string;
  /** Make + model + model year as the roster holds it; null parts never match. */
  make: string | null;
  model: string | null;
  year: number | null;
  encoding: TireEncoding;
  source: TireEncodingSource;
}

const modelKey = (t: TruckEncoding): string | null =>
  t.make && t.model && t.year ? `${t.make.trim().toLowerCase()}|${t.model.trim().toLowerCase()}|${t.year}` : null;

/**
 * Trucks without their own proof inherit the encoding every PROVEN truck (tire_check / observed_flat) of the same
 * make + model + year agrees on, source `same_model`. Disagreement among the proven, or none proven, leaves
 * `unknown`. Own proof is never overwritten.
 */
export function inheritEncodings(trucks: readonly TruckEncoding[]): TruckEncoding[] {
  const proven = new Map<string, Set<TireEncoding>>();
  for (const t of trucks) {
    const k = modelKey(t);
    if (!k || (t.source !== "tire_check" && t.source !== "observed_flat") || t.encoding === "unknown") continue;
    proven.set(k, (proven.get(k) ?? new Set()).add(t.encoding));
  }
  return trucks.map((t) => {
    if (t.source === "tire_check" || t.source === "observed_flat") return t;
    const k = modelKey(t);
    const agreed = k ? proven.get(k) : undefined;
    return agreed && agreed.size === 1
      ? { ...t, encoding: [...agreed][0]!, source: "same_model" }
      : { ...t, encoding: "unknown", source: "none" };
  });
}

/** The stronger of two evidence sources (TIRE_ENCODING_SOURCES order). */
export const strongerSource = (a: TireEncodingSource, b: TireEncodingSource): TireEncodingSource =>
  TIRE_ENCODING_SOURCES.indexOf(a) <= TIRE_ENCODING_SOURCES.indexOf(b) ? a : b;

// ─── 5. Common mode: what every tire of the truck did together is not one tire's problem ─────────────────────────

/**
 * Other tires of the same truck with a value that a tire's value is compared with. Below this the comparison is
 * not made and the caller says so (`commonModeChecked: false`) — a truck with one or two retrofit sensors is still
 * judged, on its own numbers, with that caveat in the facts (plan §1 rule 2).
 */
export const TIRE_COMMON_MODE_MIN_OTHERS = 3;

/**
 * Each tire's value minus the median of the truck's OTHER tires' values. Measured 2026-12-06 (30-day replay of the
 * T1-4 contract): without it, a cold front moves the corrected pressure of every tire of a truck at once — the rim
 * sensor reads the wheel, not the air (F6) — and opened 252 "leaks" on 54 trucks; 764's real leak ran ~1 psi a day
 * while its neighbour held ±1. Null where fewer than TIRE_COMMON_MODE_MIN_OTHERS others have a value.
 */
export function relativeToTruck(values: ReadonlyMap<string, number | null>): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const [p, v] of values) {
    if (v === null) {
      out.set(p, null);
      continue;
    }
    const others = [...values].filter(([q, x]) => q !== p && x !== null).map(([, x]) => x!);
    out.set(p, others.length >= TIRE_COMMON_MODE_MIN_OTHERS ? v - median(others)! : null);
  }
  return out;
}

/** A leak's trend needs at least this many days on which the tire AND enough of its truck reported. */
export const TIRE_LEAK_MIN_REL_DAYS = 5;
/** …and must be a steady fall, not one bad day: the fit explains at least this much of the days' variance. ESTIMATE. */
export const TIRE_LEAK_MIN_R2 = 0.6;
/** …of at least this much a day against the truck (~0.5 psi/day; 764's leak ran ~1). ESTIMATE. */
export const TIRE_LEAK_KPA_PER_DAY = psi(0.5);
/** …adding up to at least this much over the days used (~3 psi). ESTIMATE. */
export const TIRE_LEAK_MIN_DROP_KPA = 20;

/**
 * A slow leak: a steady fall against the truck. A SHOP fact, not a driver message (plan T1-8). First sanity replay
 * of these estimates over the 30-day history (2026-12-06, scratch): 127 openings on 43 trucks — 764's real leak
 * among them 12 days before its flat, and many steady 5–15 psi falls the shop has no job for (drivers top tires up
 * at the pump, which FleetPal never sees). Not tuned here: T1-7's labelled replay sets these numbers.
 */
export const isSlowLeak = (t: TireRelativeTrend | null): boolean =>
  !!t && t.kpaPerDay <= -TIRE_LEAK_KPA_PER_DAY && t.r2 >= TIRE_LEAK_MIN_R2 && t.dropKpa >= TIRE_LEAK_MIN_DROP_KPA;

export interface TireRelativeTrend {
  /** kPa a day the tire falls against its truck's other tires (< 0 = falling). */
  kpaPerDay: number;
  r2: number;
  /** Fitted fall over the days used (kPa, > 0 = fell). */
  dropKpa: number;
  days: number;
}

/**
 * The tire's daily median minus the median of its truck's other tires' daily medians that same day, and the
 * straight-line trend of that difference. A day counts only when TIRE_COMMON_MODE_MIN_OTHERS others reported it.
 */
export function relativeTrend(rings: ReadonlyMap<string, readonly { day: string; medianKpa: number }[]>, position: string): TireRelativeTrend | null {
  const mine = rings.get(position) ?? [];
  const pts: Array<[number, number]> = [];
  for (const d of mine) {
    const others = [...rings].filter(([p]) => p !== position).flatMap(([, r]) => r.filter((x) => x.day === d.day).map((x) => x.medianKpa));
    if (others.length < TIRE_COMMON_MODE_MIN_OTHERS) continue;
    pts.push([Date.parse(`${d.day}T00:00:00Z`) / 86_400_000, d.medianKpa - median(others)!]);
  }
  if (pts.length < TIRE_LEAK_MIN_REL_DAYS) return null;
  const mx = pts.reduce((a, [x]) => a + x, 0) / pts.length;
  const my = pts.reduce((a, [, y]) => a + y, 0) / pts.length;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const [x, y] of pts) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
  }
  if (!sxx) return null;
  const k = sxy / sxx;
  return { kpaPerDay: k, r2: syy ? (sxy * sxy) / (sxx * syy) : 0, dropKpa: -k * (pts[pts.length - 1]![0] - pts[0]![0]), days: pts.length };
}
