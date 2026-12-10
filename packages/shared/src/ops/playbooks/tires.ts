import { driverMessageTemplateKey, notifyDriverAction } from "../../driverMessagingContract.js";
import type { TireEncodingSource } from "../../samsara/tireFrame.js";
import { kpaToPsi, TIRE_ACTION, TIRE_BAND_SEVERITY, TIRE_BANDS, tireBandRank, type TireBand } from "../../samsara/tirePressure.js";
import type { TireEncoding } from "../../samsara/tireSignal.js";
import type { TireSignalEpisode } from "../../samsara/tireStateSchema.js";
import { definePlaybook, type OpsEscalationRung, type OpsGateResult } from "../playbookContract.js";

/**
 * The `tires` playbook, VERSION 2 (ORC-T1 v2 step T1-8; plan `orchestrator-log/2026-12-06-ORC-T1-v2-plan.md`): a
 * truck tire the tire data contract calls flat, or losing air against the truck's other tires — the signal episodes
 * the collector folds (`tire_signal_episodes`, `foldTruckPoll`), no longer the 0720 baseline's bands. In WATCH it
 * records the message it would send and sends nothing.
 *
 * ── WHAT CHANGED FROM VERSION 1, AND WHY THE EVIDENCE DOES NOT CARRY OVER ─────────────────────────────────
 * Version 1 judged one tire against its own slow baseline, so a cold morning lowered every tire of a truck together
 * and read as three "low" tires (the 2026-12-06 study: weather is most of the 0720 episodes). Version 2's air loss is
 * against the truck's OTHER tires (common mode removed), and its flat is the fold's confirmed flat, read from the
 * first reading on a new sensor. Facts and gate both changed, so no `evidenceCarriesFrom` (D-ORC32).
 *
 * ── THE TEXT LINE: 20 % AGAINST THE TRUCK, RULED 2026-12-07 ─────────────────────────────────────────────
 * T1-7's labelled replay (plan §6): every air-loss episode at ≥ 20 % against the truck led to a shop tire job within
 * a week, none appeared on a truck the shop never touched, while at 15 % half were on untouched trucks. So ≥ 20 % is
 * texted, and below it the episode is a SHOP fact (`shop_only`): recorded, never texted. The owner ruled the levels
 * and the words on 2026-12-07 (T1-Q1; orchestrator-log 2026-12-07-ORC-T1-rulings-and-signals.md): a flat and a tire
 * 20 % under the truck's other tires both say "do not add air … call the office" (`TIRE_ACTION`), because the tire
 * makers count a tire run 20 % low as flat. Slow leaks, dead sensors and hot wheels never start a run at all: they
 * are the shop's, and reach it through the repair worker's hand-off (2026-12-07 worker audit, A6), not a text.
 * ── A TIRE THE SHOP IS ALREADY WORKING ON IS NOT THE DRIVER'S NEWS ──────────────────────────────────────
 * Two cases in T1-7's replay, both on the day of a tire job: 842's old sensor, left in the tire bay after the tire was
 * replaced, read the atmosphere for hours — a perfect flat on a tire that was new; and 800's new steer tire read 78 %
 * "lost" fifteen minutes after its replacement job opened — a tire being mounted. A FleetPal tire job on the truck
 * opened from a day before the signal on holds it (`tire_job`, rechecked): the shop has the tire. Over the corpus this
 * hold removes exactly those two texts and keeps every flat the shop later wrote (`tires.replay.test.ts`).
 *
 * ── PSI FROM THE TRUCK'S OWN DATA, NEVER FROM A GAUGE ────────────────────────────────────────────────────
 * A psi figure depends on the encoding (absolute vs gauge, F2/F4). The owner ruled on 2026-12-06 that nobody gauges a
 * tire for this (the trucks are on the road; every variable comes from the data), so the T1-Q2 yard check is
 * withdrawn and the proof is the data's own: a flat the truck reported (`observed_flat`, a gauge sensor reads ~0, an
 * absolute one parks at the barometer) or the agreement of every truck of the same make, model and year that
 * showed its own flat (`same_model`). With either, the text gives the gauge psi now and usual (reading + offset − the truck's barometer,
 * `tireFrame.ts`); with neither (`none`), only the percent against the other tires, which no encoding changes.
 * `tire_check` stays a source only so a gauge reading somebody does write down is never thrown away.
 */

/** The text line: air loss against the truck's other tires that is texted (T1-Q1, ruled 2026-12-07). */
export const TIRE_TEXT_LOSS = 0.2;
/** A FleetPal tire job opened this long before the signal, or after it, means the shop has the tire. */
export const TIRE_JOB_BEFORE_MS = 24 * 3_600_000;
/**
 * A FleetPal job is a tire job when its name or description says tire, flat or TPMS (an order's own description lists
 * every job on it, so the job's words are read, not the order's). One rule for the runtime's `tire_job` hold and the
 * replay corpus's labels (T1-7), so the two cannot disagree on what the shop did.
 */
export const isTireJobText = (text: string): boolean => /tire|flat|tpms/i.test(text);
/** The signal kinds that start a run. The others (slow leak, dead sensor, hot wheel) are the shop's facts. */
export const TIRES_RUN_KINDS = ["flat", "air_loss"] as const;
export type TiresRunKind = (typeof TIRES_RUN_KINDS)[number];

export const TIRES_HOLDS = ["tire_job", "not_compared", "shop_only", "no_driver", "already_told"] as const;
export type TiresHold = (typeof TIRES_HOLDS)[number];

export const TIRES_HOLD_LABELS: Readonly<Record<TiresHold, string>> = {
  tire_job: "The shop has a tire job on this truck — the reading may be the tire being worked on",
  not_compared: "Too few of the truck's other tires report to rule out the weather",
  // Under the 20 % line the loss is not handed to the shop either (tireHandoff.ts), so the label says only what happens.
  shop_only: "A small loss — recorded, not texted and not sent to the shop",
  no_driver: "No driver on the truck",
  already_told: "The driver was already told about this",
};

/** The signal episode as the gate reads it — the row's facts, never its id. */
export interface TireSignalFact {
  kind: TiresRunKind;
  /** One tire, or the two of a swapped pair (the fold cannot say which of the two it is). */
  positions: readonly string[];
  startedAt: string;
  lastAt: string;
  /** Air loss against the truck NOW (fraction); null for a flat. */
  lossNow: number | null;
  /** The worst loss of the episode (fraction); a flat's is its reading. */
  peak: number | null;
  /** The loss was measured against at least three other tires of the truck (common mode removed). */
  commonModeChecked: boolean;
  /** Gauge pressure now and usual, in kPa, where the encoding is known; read only when a person proved it. */
  gaugeNowKpa: number | null;
  gaugeUsualKpa: number | null;
}

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * A `flat` or `air_loss` episode row as the gate reads it. The row's `detail` holds the facts at the episode's worst
 * moment (0729), so an air loss's `lossNow` is that moment's loss, falling back to `peak`. One reader for the run's
 * facts (the `tires` runtime) and the shop hand-off (`tireHandoff.ts`), so the two cannot disagree on what a loss is.
 */
export function tireSignalFactOf(ep: TireSignalEpisode & { kind: TiresRunKind }): TireSignalFact {
  return {
    kind: ep.kind,
    positions: ep.positions,
    startedAt: ep.startedAt,
    lastAt: ep.lastAt,
    lossNow: ep.kind === "air_loss" ? numOrNull(ep.detail.lossNow) ?? ep.peak : null,
    peak: ep.peak,
    commonModeChecked: ep.detail.commonModeChecked === true,
    gaugeNowKpa: numOrNull(ep.detail.gaugeNowKpa),
    gaugeUsualKpa: numOrNull(ep.detail.gaugeUsualKpa),
  };
}

export const isTiresRunKind = (kind: string): kind is TiresRunKind => (TIRES_RUN_KINDS as readonly string[]).includes(kind);

export interface TiresFacts {
  /** The episode is still open: the signal. Ended = refuted by real readings (the fold's rule). */
  open: boolean;
  /** The newest reading of the episode's tire — the one fact the engine dates (D-ORC6). Null = none yet. */
  reading: { kpa: number; at: string } | null;
  signal: TireSignalFact | null;
  encoding: TireEncoding;
  encodingSource: TireEncodingSource;
  /** When a FleetPal tire job on the truck was opened, from TIRE_JOB_BEFORE_MS before the signal on; else null. */
  tireJobAt: string | null;
  /** The driver the roster puts on the truck (`vehicles.assigned_driver_id`). */
  driverId: string | null;
  carrier: string;
  unitNumber: string;
  /** "left front steer tire", or "left outer or left inner tire on the rear axle" for a swapped pair. */
  positionName: string;
  /** Bands this playbook already decided to message for this episode — its own steps (`recentActs`). */
  toldBands: readonly TireBand[];
}

/** The band the driver should be told about now, if any: worse than anything told, else null. */
export function untoldBand(band: TireBand, told: readonly TireBand[]): TireBand | null {
  const best = told.reduce<number>((m, b) => Math.min(m, tireBandRank(b)), Infinity);
  return tireBandRank(band) < best ? band : null;
}

/** The band a signal means: a flat is "do not move", air loss past the text line is "stop and check"; else none. */
export function signalBand(s: Pick<TireSignalFact, "kind" | "lossNow">): TireBand | null {
  if (s.kind === "flat") return "do_not_move_call";
  return s.lossNow !== null && s.lossNow >= TIRE_TEXT_LOSS ? "stop_safe_place" : null;
}

function gate(f: TiresFacts): OpsGateResult<TiresHold> {
  const s = f.signal;
  if (!s) return { hold: "shop_only" };
  if (f.tireJobAt !== null) return { hold: "tire_job" };
  if (s.kind === "air_loss" && !s.commonModeChecked) return { hold: "not_compared" };
  const band = signalBand(s);
  if (!band) return { hold: "shop_only" };
  if (!f.driverId) return { hold: "no_driver" };
  if (!untoldBand(band, f.toldBands)) return { hold: "already_told" };
  return { act: true };
}

/**
 * The data proved the truck's encoding — a flat it reported, or the trucks of its make, model and year that did
 * (header) — so its gauge psi is a fact. One rule for the text and the worker's `tire_now` tool.
 */
export const psiProven = (f: Pick<TiresFacts, "encoding" | "encodingSource">): boolean => f.encodingSource !== "none" && f.encoding !== "unknown";

const psiShown = (f: Pick<TiresFacts, "encoding" | "encodingSource">, s: Pick<TireSignalFact, "gaugeNowKpa" | "gaugeUsualKpa">) =>
  psiProven(f) && s.gaugeNowKpa !== null && s.gaugeUsualKpa !== null
    ? ` — ${Math.round(kpaToPsi(s.gaugeNowKpa))} psi, it usually runs about ${Math.round(kpaToPsi(s.gaugeUsualKpa))} psi`
    : "";

/**
 * The message (D-ORC21.2's frame, as idling's fallback texts: carrier first, the STOP line last). A flat says flat; an
 * air loss says how much lower than the truck's other tires, in percent.
 */
export function tiresMessage(f: Pick<TiresFacts, "carrier" | "unitNumber" | "positionName" | "encoding" | "encodingSource">, s: TireSignalFact, band: TireBand): string {
  const who = f.carrier.trim() || "Your carrier";
  const what =
    s.kind === "flat"
      ? `the ${f.positionName} reads flat`
      : `the ${f.positionName} is about ${Math.round((s.lossNow ?? s.peak ?? 0) * 100)}% lower than the truck's other tires${psiShown(f, s)}`;
  return `${who}: truck ${f.unitNumber}, ${what}. Please ${TIRE_ACTION[band]}. Reply STOP to end.`;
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
  version: 2,
  signals: ["tire_signal_episodes"],
  // Thirty minutes: six of the collector's five-minute polls. A parked truck's sensors go quiet, so a run whose
  // truck stopped reporting holds on the data (GRAY) and the detector starts it again when readings return.
  facts: [{ key: "reading", maxAgeMs: 30 * 60_000, source: "samsara_tires" }],
  holdReasons: TIRES_HOLDS,
  // Every hold can change: the job closes, the other tires report, the loss grows, a driver is assigned.
  recheckHolds: TIRES_HOLDS,
  holdRecheckMin: 5,
  holdLabels: TIRES_HOLD_LABELS,
  gate,
  // ORC-T1 (D-ORC55/D-ORC65): app + SMS together by `notify_driver`, as idling's card does.
  actions: [notifyDriverAction.key],
  // Thirty minutes after a message the tire is judged again: worse is a new message (air loss → flat); the same band
  // is `already_told`; an episode the fold ended resolves the run.
  recheckAfterMin: 30,
  // One message per band at most, worst last: a loss, then a flat.
  maxAttempts: 2,
  escalation: TIRES_ESCALATION,
  caseCategory: "maintenance",
  severityOf: (s) => TIRE_BAND_SEVERITY[s.band],
  weeklyReport: { metrics: ["episodes_by_band", "would_message", "holds_by_reason", "dead_sensors", "dropouts_ignored"] },
  limits: {
    // A flat after a loss is the most a driver is told about one tire; two tires at once is rare. ESTIMATE.
    perDriverPerDay: TIRE_BANDS.length,
    // ESTIMATE: the replay's month had 6 flats and 4 losses past the line on 70 trucks; past 200 in a day is a
    // detector or fold bug, and the engine holds and opens one case rather than counting on (OWASP ASI08).
    perOrgPerDay: 200,
  },
});
