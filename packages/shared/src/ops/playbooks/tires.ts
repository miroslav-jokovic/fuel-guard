import { driverMessageTemplateKey, notifyDriverAction } from "../../driverMessagingContract.js";
import {
  kpaToPsi,
  TIRE_ACTION,
  TIRE_BAND_SEVERITY,
  TIRE_BANDS,
  TIRE_CONFIRM_SPAN_MS,
  TIRE_LOW_CONFIRM_COUNT,
  tireBandOf,
  tireBandRank,
  isTireDropout,
  type TireBand,
} from "../../samsara/tirePressure.js";
import { definePlaybook, type OpsEscalationRung, type OpsGateResult } from "../playbookContract.js";

/**
 * The `tires` playbook (OPERATIONS-ORCHESTRATOR-PLAN D-ORC21.2, step ORC-P3): a truck tire low against its own
 * baseline, from the TPMS episodes the samsara collector keeps (`tire_pressure_episodes`, folded by
 * `foldTireReadings`). In WATCH: it records the message it would send the driver, and sends nothing.
 *
 * ── TWO DECLARATIONS, NOT ONE (trailers are `trailer_tires`, trailerTires.ts) ────────────────────────────
 * D-ORC21.2 names trucks and trailers under one heading. They are two declarations because the contract makes
 * every fact a run reads a fact EVERY run of the playbook reads (D-ORC6 `freshnessHold` checks each declared fact,
 * and D-ORC36's breaker holds every run of a playbook when any of its sources is stale). A truck's tire reading and
 * a trailer's ATIS lamp come from two collectors on two cadences; one declaration would hold every trailer run
 * when the truck TPMS poll stalled, or ask a trailer run for a tire reading it can never have. Two declarations
 * also keep their promotion evidence apart (D-ORC32): "the trailer lamp was right 95% of the time" says nothing
 * about the TPMS bands, and the owner promotes each on its own numbers.
 *
 * ── THE SIGNAL IS CONFIRMED BEFORE IT EXISTS; THE GATE CHECKS IT AGAIN ─────────────────────────────────
 * The fold opens an episode only on two low readings ten minutes apart, ignoring dropouts (D-ORC21.2). The gate
 * re-asserts both (`single_low`, `under_10_min`) on the facts it was handed rather than trusting the row, so a
 * row written by anything else — a hand fix, a future writer — is judged by the same rule. A run's position
 * going silent is `dropout` (wait) or `dead_sensor` (ended): a silent sensor never sends a message.
 */

export const TIRES_HOLDS = ["dead_sensor", "dropout", "back_in_band", "single_low", "under_10_min", "no_driver", "already_told"] as const;
export type TiresHold = (typeof TIRES_HOLDS)[number];
/** The one hold that ends the run: a dead sensor says nothing more about this tire (TIRE_DEAD_SENSOR_READINGS). */
export const TIRES_FINAL_HOLDS: readonly TiresHold[] = ["dead_sensor"];

export const TIRES_HOLD_LABELS: Readonly<Record<TiresHold, string>> = {
  dead_sensor: "The tire's sensor has sent nothing for hours",
  dropout: "The tire's sensor dropped out (reads 0) — waiting for a real reading",
  back_in_band: "Back to normal pressure — waiting for a second reading to be sure",
  single_low: "Only one low reading so far",
  under_10_min: "Low for under 10 minutes so far",
  no_driver: "No driver on the truck",
  already_told: "The driver was already told about this",
};

/** The episode as the gate reads it — the row's facts, never its id. */
export interface TireEpisodeFact {
  band: TireBand;
  startedAt: string;
  lastLowAt: string;
  lowCount: number;
  minKpa: number;
  baselineKpa: number;
}

export interface TiresFacts {
  /** The episode is still open: the signal. Ended = back in band on two readings ten minutes apart (GREEN). */
  open: boolean;
  /** The position's newest reading — the one fact the engine dates (D-ORC6). Null = the truck sent none. */
  reading: { kpa: number; at: string } | null;
  /** The position's baseline now (an estimate, tirePressure.ts); null before it is ready. */
  baselineKpa: number | null;
  episode: TireEpisodeFact | null;
  deadSensor: boolean;
  /** The driver the roster puts on the truck (`vehicles.assigned_driver_id`). */
  driverId: string | null;
  carrier: string;
  unitNumber: string;
  /** "left front steer tire" (`tirePositionName`). */
  positionName: string;
  /** Bands this playbook already decided to message for this episode — its own steps (`recentActs`). */
  toldBands: readonly TireBand[];
}

/** The band the driver should be told about now, if any: worse than anything told, else null. */
export function untoldBand(band: TireBand, told: readonly TireBand[]): TireBand | null {
  const best = told.reduce<number>((m, b) => Math.min(m, tireBandRank(b)), Infinity);
  return tireBandRank(band) < best ? band : null;
}

function gate(f: TiresFacts): OpsGateResult<TiresHold> {
  if (f.deadSensor) return { hold: "dead_sensor" };
  if (!f.reading || isTireDropout(f.reading.kpa)) return { hold: "dropout" };
  if (!f.episode) return { hold: "single_low" };
  if (tireBandOf(f.reading.kpa, f.baselineKpa ?? f.episode.baselineKpa) === null) return { hold: "back_in_band" };
  if (f.episode.lowCount < TIRE_LOW_CONFIRM_COUNT) return { hold: "single_low" };
  if (Date.parse(f.episode.lastLowAt) - Date.parse(f.episode.startedAt) < TIRE_CONFIRM_SPAN_MS) return { hold: "under_10_min" };
  if (!f.driverId) return { hold: "no_driver" };
  if (!untoldBand(f.episode.band, f.toldBands)) return { hold: "already_told" };
  return { act: true };
}

/**
 * The message (D-ORC21.2): the tire in plain words, its pressure against its usual, and the fixed action — framed as
 * every `notify_driver` text is (carrier first, the STOP line last), as idling's fallback texts are (`idleTextMessage`).
 */
export function tiresMessage(f: Pick<TiresFacts, "carrier" | "unitNumber" | "positionName">, ep: Pick<TireEpisodeFact, "band" | "minKpa" | "baselineKpa">): string {
  const who = f.carrier.trim() || "Your carrier";
  const now = Math.round(kpaToPsi(ep.minKpa));
  const usual = Math.round(kpaToPsi(ep.baselineKpa));
  return `${who}: truck ${f.unitNumber}, the ${f.positionName} is low — ${now} psi, it usually runs about ${usual} psi. Please ${TIRE_ACTION[ep.band]}. Reply STOP to end.`;
}

/** `maintenance.tires.<band>` (D-ORC37): a tire is the shop's — the maintenance desk's category (D-ORC41). */
export const tiresTemplateKey = (band: TireBand): string => driverMessageTemplateKey("maintenance", `tires.${band}`);

/**
 * The ladder (D-ORC22): recipients derived from the role, minutes the owner sets on /settings/operations (Q-ORC8).
 * These minutes are the DECLARED default, an ESTIMATE: a tire the driver has not dealt with in half an hour is the
 * fleet manager's, and in two hours an admin's. Both roles can open the maintenance desk (the reachability test).
 */
export const TIRES_ESCALATION: readonly OpsEscalationRung[] = [
  { afterMin: 30, toRole: "fleet_manager" },
  { afterMin: 120, toRole: "admin" },
];

export const tiresPlaybook = definePlaybook<TiresFacts, TiresHold, { band: TireBand }>({
  key: "tires",
  label: "Truck tire pressure",
  version: 1,
  signals: ["tire_pressure_episodes"],
  // Thirty minutes: six of the collector's five-minute polls. A parked truck's sensors go quiet, so a run whose
  // truck stopped reporting holds on the data (GRAY) and the detector starts it again when readings return.
  facts: [{ key: "reading", maxAgeMs: 30 * 60_000, source: "samsara_tires" }],
  holdReasons: TIRES_HOLDS,
  recheckHolds: TIRES_HOLDS.filter((h) => !TIRES_FINAL_HOLDS.includes(h)),
  holdRecheckMin: 5,
  holdLabels: TIRES_HOLD_LABELS,
  gate,
  // ORC-T1 (D-ORC55/D-ORC65): app + SMS together by `notify_driver`, the one way a worker or its fallback reaches a
  // driver — as idling's card does. Version 1 still: no run of the `message_driver` declaration ever existed (it was
  // never registered), so there is no earlier version for a step to have been judged under.
  actions: [notifyDriverAction.key],
  // Thirty minutes after a message the tire is judged again: still low and WORSE is a new message; the same band
  // is `already_told`; back in band ends the episode and the run resolves.
  recheckAfterMin: 30,
  // One message per band at most, worst last.
  maxAttempts: TIRE_BANDS.length,
  escalation: TIRES_ESCALATION,
  caseCategory: "maintenance",
  severityOf: (s) => TIRE_BAND_SEVERITY[s.band],
  weeklyReport: { metrics: ["episodes_by_band", "would_message", "holds_by_reason", "dead_sensors", "dropouts_ignored"] },
  limits: {
    // One message per band per episode, and a driver rarely has two tires going at once. ESTIMATE.
    perDriverPerDay: TIRE_BANDS.length,
    // ESTIMATE: 61 equipped trucks × three bands is 183; past 200 in a day is a detector or band bug, and the
    // engine holds and opens one case rather than counting on (OWASP ASI08).
    perOrgPerDay: 200,
  },
});
