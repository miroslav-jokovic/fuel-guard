/**
 * How much fuel a truck burned between two of its fills — the denominator of every per-fill MPG
 * (D-MPG7, docs/plans/fuel/FLEET-MPG-CONSOLIDATION-PLAN.md).
 *
 * ── WHY THE OBVIOUS DENOMINATOR IS WRONG ─────────────────────────────────────────────────────────
 * A per-fill MPG used to divide the miles since the previous fill by THIS fill's gallons (plus any
 * intermediate fills'). That is the fill-to-full method, and it is exact only when both fills topped
 * the tank off: then this fill puts back precisely what the span burned. The fleet does not fill that
 * way — measured across 1,419 fills on 240-gallon tanks, trucks arrive at 33% and buy only 78% of the
 * empty space (carriedFuel.ts). When the previous fill stopped short, this fill also buys the fuel
 * that one did not, and the span reads as burning it.
 *
 * Truck 844, 2026-12-08, is the case that surfaced it: a new truck took 50 gal on 11-25 (2% → about a
 * quarter of a tank), drove 193 miles, then filled 150 gal on 12-04. Fill-to-full charged all 150 to
 * the 193 miles and the truck page charted **1.29 MPG** for a truck that runs about 7.
 *
 * ── THE CORRECTION ────────────────────────────────────────────────────────────────────────────────
 * Fuel burned over a span is what the tank held after the previous fill, plus anything bought in
 * between, less what it held just before this one. Written against the fill-to-full figure:
 *
 *     burned = (this fill's gallons + intermediate gallons) + scale × (afterPrev% − afterThis%) / 100
 *
 * which is fill-to-full exactly when both fills leave the tank at the same level, and corrects it by
 * the difference when they do not. It telescopes: summed over consecutive spans, the corrections cancel
 * except at the two ends, so a per-truck total over many fills moves only by the change in tank level
 * across the whole window — which is the physics, not an approximation of it.
 *
 * ── THE THREE CHOICES, EACH MEASURED (production, 120 days to 2026-12-08, 3,649 tank-confirmed spans) ──
 * Measured as the per-truck median absolute deviation of per-fill MPG (lower = a truck's fills agree
 * with each other), and the count of spans outside the 4–10 MPG range a loaded tractor lives in.
 * Fill-to-full: dispersion 7.7%, 147 spans below 4 MPG, 211 above 10. Median 6.99.
 *
 * 1. **Only tank-confirmed fills carry a level.** `fueling_time_basis = 'tank_confirmed'` means the
 *    recon saw the rise, so the before/after readings bracket THIS fill. A stop-estimated fill's levels
 *    may belong to another stop. A span with either end unconfirmed keeps fill-to-full.
 * 2. **The level after a fill is the HIGHER of the post-fill reading and `before + gallons ÷ scale`,
 *    capped at 100.** The post-fill reading is often taken before the sender settles (844's 12-04 fill
 *    read 6% → 22% for 150 gal, then 22% before the next fill 994 miles later — the tank was full).
 *    Reading alone: dispersion 9.4%, 138 below 4, 316 above 10 — worse than not correcting. Arithmetic
 *    alone: 7.6%, 64 / 108. The higher of the two: **7.2%, 70 / 118, median unchanged at 6.99.**
 * 3. **The scale is the SENSOR-measured capacity, not the entered one.** A level reading is a fraction
 *    of what the sender spans, and `sensorCapacityGal` is exactly that measurement (billed ÷ level rise).
 *    The 240-gal nameplate on trucks whose sender spans ~200 made it worse than doing nothing: 8.7%
 *    dispersion against fill-to-full's 7.7%. So `resolveCapacity` — which deliberately keeps a larger
 *    entered figure for the VOLUME rules — is the wrong function here, and this file does not call it.
 *    The entered capacity is used only when no sensor scale has been learned (6 spans of 3,649).
 *
 * The correction never applies when its answer is not physical (a non-positive burn — 7 of 3,649
 * spans, the sender contradicting the billed gallons); the span then keeps fill-to-full rather than
 * dividing by a guess.
 */
import type { TxnView, VehicleView } from "./types.js";

/** Which method produced a span's burned gallons. Never merged into one figure without being named. */
export type SpanBurnBasis = "tank_level" | "fill_to_full";

export interface SpanBurn {
  gallons: number;
  basis: SpanBurnBasis;
}

/**
 * Gallons per 100% of the tank sender, for turning a level change into fuel. The sensor-measured
 * capacity when learned; else the entered capacity; else 0, which turns the correction off. See the
 * header, choice 3, for why this is not `resolveCapacity`.
 */
export function tankLevelScaleGal(v: Pick<VehicleView, "sensorCapacityGal" | "tankCapacityGal">): number {
  if (v.sensorCapacityGal != null && Number.isFinite(v.sensorCapacityGal) && v.sensorCapacityGal > 0)
    return v.sensorCapacityGal;
  return Number.isFinite(v.tankCapacityGal) && v.tankCapacityGal > 0 ? v.tankCapacityGal : 0;
}

/** Tank level (%) right after `t` was pumped, by the rule in the header's choice 2. */
function levelAfterFillPct(t: TxnView, scaleGal: number): number | null {
  const level = t.tankLevel;
  if (!level) return null;
  const arithmetic = level.beforePct + (100 * t.gallons) / scaleGal;
  return Math.min(100, Math.max(level.afterPct, arithmetic));
}

/**
 * Fuel burned between `prev` and `txn`. `extraGallons` is the fuel from fills in between that were
 * skipped when `prev` was picked (WP4) — bought inside the span, so burned inside it. Null when there
 * is nothing to divide by.
 */
export function spanBurnGallons(
  txn: TxnView,
  prev: TxnView | null,
  extraGallons: number,
  scaleGal: number,
): SpanBurn | null {
  const bought = txn.gallons + Math.max(0, extraGallons);
  if (!(bought > 0)) return null;
  const fillToFull: SpanBurn = { gallons: bought, basis: "fill_to_full" };
  if (!prev || !(scaleGal > 0)) return fillToFull;
  const afterPrev = levelAfterFillPct(prev, scaleGal);
  const afterThis = levelAfterFillPct(txn, scaleGal);
  if (afterPrev == null || afterThis == null) return fillToFull;
  const burned = bought + (scaleGal * (afterPrev - afterThis)) / 100;
  return burned > 0 ? { gallons: burned, basis: "tank_level" } : fillToFull;
}
