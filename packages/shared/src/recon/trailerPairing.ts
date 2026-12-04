import { haversineMiles } from "../ai.js";

/**
 * Reefer trailer ↔ tractor pairing by GPS CO-LOCATION. When drivers don't select the trailer in the Samsara
 * app, Samsara produces no assignment — but a reefer with an Asset Gateway still reports its own GPS. This
 * module replicates Samsara's own auto-pairing logic: over a window, the trailer is paired to the truck it is
 * consistently co-located with (same place, same time, moving together). Pure + deterministic.
 */

export interface GpsSample {
  /** epoch ms */
  t: number;
  lat: number;
  lng: number;
  /** mph, when available — used to prefer "moving together" (hauling) over parked-in-the-same-yard. */
  speedMph?: number;
}
export interface TruckTrack {
  vehicleId: string;
  gps: GpsSample[];
}
export interface TrailerPairing {
  vehicleId: string;
  /** Share of the trailer's GPS samples co-located with the winning truck (0–1). */
  confidence: number;
  coSamples: number;
  totalSamples: number;
}

/** Parse a Samsara stats/history response (vehicles OR trailers — same gps point shape) into GPS tracks
 *  keyed by the asset's Samsara id. Defensive about the exact numeric/string shapes. */
export function parseAssetGps(response: { data?: { id?: string | number; gps?: unknown[] }[] }): Map<string, GpsSample[]> {
  const out = new Map<string, GpsSample[]>();
  for (const a of response.data ?? []) {
    if (a.id == null) continue;
    const pts: GpsSample[] = [];
    for (const raw of a.gps ?? []) {
      const p = raw as { time?: string; latitude?: number; longitude?: number; speedMilesPerHour?: number };
      if (!p.time || p.latitude == null || p.longitude == null) continue;
      const t = Date.parse(p.time);
      if (Number.isFinite(t)) pts.push({ t, lat: Number(p.latitude), lng: Number(p.longitude), speedMph: p.speedMilesPerHour ?? undefined });
    }
    out.set(String(a.id), pts);
  }
  return out;
}

const clean = (g: GpsSample[]): GpsSample[] =>
  g.filter((s) => Number.isFinite(s.t) && Number.isFinite(s.lat) && Number.isFinite(s.lng)).sort((a, b) => a.t - b.t);

/** Nearest sample in a TIME-SORTED track to instant `t`, within `tolMs`. Binary search. */
function nearestAt(sorted: GpsSample[], t: number, tolMs: number): GpsSample | null {
  if (sorted.length === 0) return null;
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  let best: GpsSample | null = null;
  let bestDelta = Infinity;
  for (const c of [sorted[lo], sorted[lo - 1]]) {
    if (c) {
      const d = Math.abs(c.t - t);
      if (d < bestDelta) {
        bestDelta = d;
        best = c;
      }
    }
  }
  return best && bestDelta <= tolMs ? best : null;
}

/**
 * Infer the truck a reefer trailer is paired to. For each trailer GPS sample, find the CLOSEST truck at that
 * instant (within `maxMatchMiles` and `timeTolMin`); the truck co-located on the most samples wins, provided
 * it clears an absolute floor (`minCoSamples`) AND a dominant share (`minShare`) — so a trailer parked in a
 * shared yard, or split evenly between two tractors, yields NO confident pairing rather than a wrong one.
 */
export function inferTrailerPairing(trailerGps: GpsSample[], trucks: TruckTrack[], opts: TrailerPairingOptions = {}): TrailerPairing | null {
  const tally = startTrailerPairing(trailerGps, opts);
  if (!tally) return null;
  tallyTrucks(tally, trucks);
  return finishTrailerPairing(tally);
}

export interface TrailerPairingOptions {
  maxMatchMiles?: number;
  timeTolMin?: number;
  minCoSamples?: number;
  minShare?: number;
  movingMph?: number;
}

/**
 * The matcher's running state for ONE trailer, so trucks can be fed to it a batch at a time.
 *
 * ── WHY IT IS INCREMENTAL ────────────────────────────────────────────────────────────────────────
 * The pairing sync used to hold five days of GPS for every truck AND every trailer at once. From the
 * 2026-12-02 19:12Z deploy on, that crossed the production worker's ~1 GB heap: the worker died of
 * "JavaScript heap out of memory" every ~36 minutes (82 sync_trailers runs lost to
 * "interrupted (lease expired / process died)" by 2026-12-04, the last good pairing 12-01 22:17Z),
 * and each death took every scheduler in the general lane with it. Each trailer sample only needs the
 * closest truck SO FAR, so a batch of trucks can be tallied and dropped; the sync now keeps one batch.
 *
 * Same answer as feeding every truck at once, by construction: `inferTrailerPairing` is these three
 * calls. Batches must arrive in the caller's truck order — a tie (`d <= bestD`) goes to the later
 * truck, exactly as it did inside one loop.
 */
export interface TrailerPairingTally {
  /** The trailer samples being matched, packed: five days of one trailer is ~10,000 points, and as
   *  objects they cost ~230 bytes each (1.8 M points ≈ 400 MB, measured 2026-12-04); packed, 24. */
  readonly t: Float64Array;
  readonly lat: Float64Array;
  readonly lng: Float64Array;
  readonly bestMiles: Float64Array;
  readonly bestVehicle: (string | null)[];
  readonly tolMs: number;
  readonly minCo: number;
  readonly minShare: number;
}

/** Null when the trailer has no usable GPS — nothing can pair it. */
export function startTrailerPairing(trailerGps: GpsSample[], opts: TrailerPairingOptions = {}): TrailerPairingTally | null {
  const maxMiles = opts.maxMatchMiles ?? 0.25; // ~400 m — Samsara's "moving together" radius
  const minCo = opts.minCoSamples ?? 8;
  const movingMph = opts.movingMph ?? 5;
  const all = clean(trailerGps);
  if (all.length === 0) return null;
  // Prefer MOVING trailer samples (driving together = hauling, not parked in a shared yard). Fall back to all
  // samples only when speed is absent or the trailer never moved in the window (e.g., synthetic data).
  const moving = all.filter((s) => s.speedMph != null && s.speedMph > movingMph);
  const samples = moving.length >= minCo ? moving : all;
  return {
    t: Float64Array.from(samples, (s) => s.t),
    lat: Float64Array.from(samples, (s) => s.lat),
    lng: Float64Array.from(samples, (s) => s.lng),
    bestMiles: new Float64Array(samples.length).fill(maxMiles),
    bestVehicle: new Array<string | null>(samples.length).fill(null),
    tolMs: (opts.timeTolMin ?? 10) * 60_000,
    minCo,
    minShare: opts.minShare ?? 0.6,
  };
}

/** Fold a batch of trucks into the tally: each trailer sample keeps the closest truck seen so far. */
export function tallyTrucks(tally: TrailerPairingTally, trucks: TruckTrack[]): void {
  for (const truck of trucks) {
    const gps = clean(truck.gps);
    if (gps.length === 0) continue;
    for (let i = 0; i < tally.t.length; i++) {
      const p = nearestAt(gps, tally.t[i]!, tally.tolMs);
      if (!p) continue;
      const d = haversineMiles(tally.lat[i]!, tally.lng[i]!, p.lat, p.lng);
      if (d <= tally.bestMiles[i]!) {
        tally.bestMiles[i] = d;
        tally.bestVehicle[i] = truck.vehicleId;
      }
    }
  }
}

/** The winner once every truck has been tallied — or null when no truck clearly travelled with it. */
export function finishTrailerPairing(tally: TrailerPairingTally): TrailerPairing | null {
  const { minCo, minShare } = tally;
  const hits = new Map<string, number>();
  let totalHits = 0; // trailer samples where SOME truck was co-located (excludes parked-alone time)
  for (const v of tally.bestVehicle) {
    if (v == null) continue;
    hits.set(v, (hits.get(v) ?? 0) + 1);
    totalHits += 1;
  }
  if (totalHits === 0) return null;

  let winner: string | null = null;
  let winCo = 0;
  for (const [v, c] of hits) {
    if (c > winCo) {
      winCo = c;
      winner = v;
    }
  }
  // Dominance among CO-LOCATED samples (not all trailer samples), so parked-alone / sparse reporting doesn't
  // dilute a real hauler, but a reefer split between two tractors still fails the share test.
  const share = winCo / totalHits;
  if (winner == null || winCo < minCo || share < minShare) return null;
  return { vehicleId: winner, confidence: Math.round(share * 100) / 100, coSamples: winCo, totalSamples: tally.t.length };
}
