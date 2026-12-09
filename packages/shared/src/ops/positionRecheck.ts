import { metersBetween } from "../idleEngine/timeline.js";
import { POSITION_FRESH_MS, SAME_PLACE_METERS } from "../idleTexts.js";
import type { OpsPositionHold } from "./playbookContract.js";

/**
 * D-ORC118 (2026-12-06), the owner's wrong fact #4 of 12-05: an AI turn acted at 20:33:21 on a position sampled at
 * 20:31:16 — fresh when the facts were gathered, two minutes old when the text would have gone
 * (orchestrator-log/2026-12-05-ORC-I2-wrong-fact-check.md). So right before any action the runner reads the truck's
 * position again — from `vehicle_positions`, the row the live map shows (samsaraPositionsFeed, every 5 s), never a
 * new Samsara call — and holds unless that row is fresh and in the same place as the one the decision used.
 *
 * Both bounds are the idle gate's own (`POSITION_FRESH_MS`, `SAME_PLACE_METERS`, idleTexts.ts), read, not restated:
 * the action is held to exactly what the gate would have accepted at that moment.
 */
export interface OpsPosition {
  lat: number;
  lng: number;
  sampledAt: string;
}

export interface OpsPositionVerdict {
  hold: OpsPositionHold;
  detail: { used: OpsPosition; now: OpsPosition | null; ageMs: number | null; movedMeters: number | null };
}

/**
 * How much younger than `POSITION_FRESH_MS` the re-read must be (D-ORC118, 2026-12-09). The check runs a few hundred
 * milliseconds to a second before the step it guards is written, and the wrong-fact check judges the step's own
 * instant: on 12-07 and 12-08 two positions passed at 1 min 59.9 s and were 2 min 0.6–1.2 s old at the act. Fifteen
 * seconds covers that gap many times over and costs at most one recheck window (`OPS_POSITION_RECHECK_MIN`).
 */
export const POSITION_ACT_MARGIN_MS = 15_000;

/** Null = act; else why not. `live` is the re-read row (null = the truck has none). Pure. */
export function positionRecheck(used: OpsPosition, live: OpsPosition | null, now: Date): OpsPositionVerdict | null {
  const t = live ? Date.parse(live.sampledAt) : NaN;
  if (!live || !Number.isFinite(t)) return { hold: "position_stale", detail: { used, now: live, ageMs: null, movedMeters: null } };
  const ageMs = now.getTime() - t;
  const movedMeters = Math.round(metersBetween(used, live));
  if (ageMs > POSITION_FRESH_MS - POSITION_ACT_MARGIN_MS) return { hold: "position_stale", detail: { used, now: live, ageMs, movedMeters } };
  if (movedMeters > SAME_PLACE_METERS) return { hold: "position_changed", detail: { used, now: live, ageMs, movedMeters } };
  return null;
}

/** How soon a position hold looks again: one freshness window, so the next look gathers facts the gate can take. */
export const OPS_POSITION_RECHECK_MIN = Math.ceil(POSITION_FRESH_MS / 60_000);
