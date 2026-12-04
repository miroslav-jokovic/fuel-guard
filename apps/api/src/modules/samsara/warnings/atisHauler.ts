/**
 * Which truck a trailer was with when its tire lamp came on (Q-BD1, ruled on measurement 2026-12-04).
 *
 * ── WHY NOT THE TRAILER'S PAIRING ────────────────────────────────────────────────────────────────
 * A trailer has no driver of its own; the tire list and the desk name the truck pulling it. The roster's
 * answer, `trailers.assigned_vehicle_id`, is a five-day GPS majority refreshed once a day, so it names
 * the truck the trailer USUALLY travelled with, days ago. Measured on production, 88 lamp episodes over
 * 2026-11-27 → 12-04 (one per trailer per day, on ≥ 10 minutes):
 *
 *   · GPS at the moment the lamp came on (this file) named a truck for all 88. Where McLeod had the
 *     trailer on a load at that time (75), it named McLeod's truck every time — two independent
 *     sources, no disagreement.
 *   · The pairing named a different truck for 11 and none for 3 (84% right). Nine of the eleven were
 *     moving with another truck at 100% co-location over 44–239 GPS points: trailer swaps the daily
 *     majority had not caught up with.
 *   · McLeod alone has no load for 10 of the 85 (yard moves, empty repositioning).
 *
 * So the truck is recorded on the warning itself, once, from the trailer's own GPS: the truck within a
 * quarter mile of it, moving with it, in the 20 minutes either side of the lamp coming on. The matcher
 * is the pairing's own (`inferTrailerPairing`), with a 3-point floor instead of 8 because the window is
 * 40 minutes, not five days. It still refuses a split between two trucks (60% share), so a trailer
 * parked among tractors in a yard is answered "no truck", never a neighbour.
 *
 * ── COST ─────────────────────────────────────────────────────────────────────────────────────────
 * Episodes are grouped into half-hour windows; one window costs one trailer request plus one request
 * per 20 trucks (13 for 255 trucks), each 40 minutes of GPS. Measured 2026-12-04: 65 qualifying
 * episodes in 48 h, in 43 windows — about 300 short requests a day. A tick answers at most
 * HAULER_WINDOWS_PER_RUN windows, so the first run after release works through its two-day backlog
 * over the following hour instead of in one burst.
 */
import { inferTrailerPairing, type GpsSample, type TruckTrack } from "@silvicom/shared";
import { fetchGpsWindow, type WarningFetchContext } from "./warningFetch.js";

/** Either side of the lamp coming on. */
export const HAULER_WINDOW_MS = 20 * 60_000;
/** Episodes that close together share one window of truck GPS. */
export const HAULER_GROUP_MS = 30 * 60_000;
/** Windows answered per collector tick. */
export const HAULER_WINDOWS_PER_RUN = 4;
/** Ids per Samsara request — the pairing sync's batch. */
export const HAULER_ID_BATCH = 20;
/** A 40-minute window has ~40 trailer points when moving; 3 co-located is a truck, not a pass-by. */
export const HAULER_MIN_CO_SAMPLES = 3;

export interface HaulerQuestion {
  key: string;
  trailerSamsaraId: string;
  /** When the lamp came on. */
  at: string;
}

export interface HaulerAnswer {
  key: string;
  /** The truck's Samsara id; null when no truck clearly travelled with the trailer (or it sent no GPS). */
  vehicleSamsaraId: string | null;
  coSamples: number;
  confidence: number | null;
}

/** Group questions, oldest first, into windows no longer than HAULER_GROUP_MS between first and last. */
export function haulerWindows(questions: readonly HaulerQuestion[]): HaulerQuestion[][] {
  const sorted = [...questions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const out: HaulerQuestion[][] = [];
  for (const q of sorted) {
    const cur = out[out.length - 1];
    if (cur && Date.parse(q.at) - Date.parse(cur[0]!.at) <= HAULER_GROUP_MS) cur.push(q);
    else out.push([q]);
  }
  return out;
}

/** The answer for one question, from GPS already fetched for its window. Pure. */
export function haulerOf(q: HaulerQuestion, trailerGps: readonly GpsSample[], trucks: readonly TruckTrack[]): HaulerAnswer {
  const at = Date.parse(q.at);
  const near = trailerGps.filter((s) => Math.abs(s.t - at) <= HAULER_WINDOW_MS);
  const m = inferTrailerPairing(near, [...trucks], { minCoSamples: HAULER_MIN_CO_SAMPLES });
  return { key: q.key, vehicleSamsaraId: m?.vehicleId ?? null, coSamples: m?.coSamples ?? 0, confidence: m?.confidence ?? null };
}

/**
 * Answer up to HAULER_WINDOWS_PER_RUN windows of questions. `truckSamsaraIds` is every truck that could
 * be pulling a trailer. Read-only against Samsara; a failed request throws and nothing is answered for
 * that window, so it is asked again next tick.
 */
export async function findHaulers(ctx: WarningFetchContext, questions: readonly HaulerQuestion[], truckSamsaraIds: readonly string[]): Promise<HaulerAnswer[]> {
  const answers: HaulerAnswer[] = [];
  for (const group of haulerWindows(questions).slice(0, HAULER_WINDOWS_PER_RUN)) {
    const startIso = new Date(Date.parse(group[0]!.at) - HAULER_WINDOW_MS).toISOString();
    const endIso = new Date(Date.parse(group[group.length - 1]!.at) + HAULER_WINDOW_MS).toISOString();
    const trailerIds = [...new Set(group.map((q) => q.trailerSamsaraId))];
    const trailerGps = new Map<string, GpsSample[]>();
    for (let i = 0; i < trailerIds.length; i += HAULER_ID_BATCH) {
      for (const [id, gps] of await fetchGpsWindow(ctx, "trailers", trailerIds.slice(i, i + HAULER_ID_BATCH), startIso, endIso)) trailerGps.set(id, gps);
    }
    const trucks: TruckTrack[] = [];
    for (let i = 0; i < truckSamsaraIds.length; i += HAULER_ID_BATCH) {
      for (const [id, gps] of await fetchGpsWindow(ctx, "vehicles", truckSamsaraIds.slice(i, i + HAULER_ID_BATCH), startIso, endIso)) trucks.push({ vehicleId: id, gps });
    }
    for (const q of group) answers.push(haulerOf(q, trailerGps.get(q.trailerSamsaraId) ?? [], trucks));
  }
  return answers;
}
