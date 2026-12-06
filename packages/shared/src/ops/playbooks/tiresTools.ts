import { z } from "zod";
import { ATIS_SERIOUS_AFTER_MS } from "../../followUpRules.js";
import {
  kpaToPsi,
  TIRE_ABSOLUTE_FLOOR_KPA,
  TIRE_ACTION,
  TIRE_BAND_BELOW_BASELINE,
  TIRE_BANDS,
  TIRE_CONFIRM_SPAN_MS,
  TIRE_DEAD_SENSOR_READINGS,
  TIRE_DROPOUT_FLOOR_KPA,
  TIRE_LOW_CONFIRM_COUNT,
  isTireDropout,
  type TireBand,
} from "../../samsara/tirePressure.js";
import { tiresPlaybook, TIRES_HOLD_LABELS, untoldBand, type TiresFacts, type TiresHold } from "./tires.js";
import { TRAILER_TIRES_HOLD_LABELS, TRAILER_TIRES_MIN_ON_MS, trailerTiresPlaybook, type TrailerTiresFacts, type TrailerTiresHold } from "./trailerTires.js";

/**
 * The tire workers' READ tools (OPERATIONS-ORCHESTRATOR-PLAN §6, ORC-T1), as pure projections of the facts the two
 * playbooks already gather (`TiresFacts`, `TrailerTiresFacts`). The shape is idling's (`idlingTools.ts`): a name, a
 * one-line purpose, an output schema inside strict tools' limits (D-ORC66, units in the field names) and a
 * projection. Nothing here reads a database. The cards that wrap them for the model (`tiresWorker.ts`) come with the
 * prompt and the recordings (T1 slice 3), because `lint:agent-fixtures` ties a card to a prompt the day it has one.
 *
 * ── TWO PLAYBOOKS, TWO TOOL SETS ─────────────────────────────────────────────────────────────────────────────
 * Trucks are judged on a pressure against the tire's own baseline (D-ORC89, factory TPMS); trailers only on the ATIS
 * lamp (D-ORC85: 0 of the trailers report a pressure). A trailer tool that reported a psi would invent one.
 *
 * ── THE POLICY IS READ, NEVER RESTATED (D-ORC69) ─────────────────────────────────────────────────────────────
 * Every figure the worker is told is a ruled constant (`tirePressure.ts`, the desk's `atis` rule), and the reasons a
 * case may be closed as legitimate are DERIVED from the gates' own excusing holds and their labels. A dropout never
 * fires (D-ORC21.2): it is a hold, and "the sensor dropped out" is a legitimate close, never a message.
 *
 * ── NOT HERE YET (named gaps, each a T1 item, none routed around) ─────────────────────────────────────────────
 * tire temperature and the "hot tire" signal (§6: the collector keeps pressure only) · the trend over hours (the
 * baseline row keeps the newest reading, not a series; plan §9 forbids storing the raw stream) · the driver's duty
 * status and consent per channel (idling's per-turn reads, `gatherIdlingWorkerFacts`, are not yet shared) · nearest
 * tire shops (REPAIR-SEARCH-PLAN RS1's reader, read there, not copied) · `maintenance.open_problem` and
 * `fleetpal.draft_work_order` (§6's action tools; neither is registered).
 */

const round1 = (n: number) => Math.round(n * 10) / 10;
const psiOf = (kpa: number) => Math.round(kpaToPsi(kpa));
const pct = (f: number) => Math.round(f * 100);
const minutesBetween = (from: string, to: string) => round1((Date.parse(to) - Date.parse(from)) / 60_000);

// ─── Trucks: factory TPMS against the tire's own baseline ───────────────────────────────────────────────────

/** The truck gate's holds that close a case as legitimate: nothing is wrong with the tire, or nothing is known. */
const TIRES_POLICY_HOLDS = ["dead_sensor", "dropout", "back_in_band"] as const satisfies readonly TiresHold[];

const TIRES_RULED: Record<(typeof TIRES_POLICY_HOLDS)[number], string> = {
  dead_sensor: `${TIRE_DEAD_SENSOR_READINGS} dropout readings in a row while the truck reports: the sensor is broken, the tire unknown`,
  dropout: `a reading under ${psiOf(TIRE_DROPOUT_FLOOR_KPA)} psi is the sensor dropping out, never a flat`,
  back_in_band: `${TIRE_LOW_CONFIRM_COUNT} readings at least ${TIRE_CONFIRM_SPAN_MS / 60_000} min apart back within the tire's usual band`,
};

export const TIRES_LEGIT_REASONS = TIRES_POLICY_HOLDS.map((key) => ({ key, label: TIRES_HOLD_LABELS[key], when: TIRES_RULED[key] }));
export type TiresLegitReason = (typeof TIRES_LEGIT_REASONS)[number]["key"];

/** The ruled tire policy, as the worker's `tires_policy` tool returns it. */
export function tiresPolicy() {
  return {
    bands: TIRE_BANDS.map((band) => ({ band, starts_pct_below_usual: pct(TIRE_BAND_BELOW_BASELINE[band]), action: TIRE_ACTION[band] })),
    always_worst_band_below_psi: psiOf(TIRE_ABSOLUTE_FLOOR_KPA),
    dropout_below_psi: psiOf(TIRE_DROPOUT_FLOOR_KPA),
    low_confirmed_after_readings: TIRE_LOW_CONFIRM_COUNT,
    low_confirmed_over_min: TIRE_CONFIRM_SPAN_MS / 60_000,
    recheck_after_message_min: tiresPlaybook.recheckAfterMin,
    legit_reasons: TIRES_LEGIT_REASONS,
  };
}

export const tireNowSchema = z.object({
  open: z.boolean(),
  unit: z.string(),
  tire: z.string(),
  reading_psi: z.number().nullable(),
  /** The reading is a sensor dropout (under the floor): never a flat, never a message. */
  reading_is_dropout: z.boolean(),
  dead_sensor: z.boolean(),
  usual_psi: z.number().nullable(),
  below_usual_pct: z.number().nullable(),
  band: z.enum(TIRE_BANDS).nullable(),
  lowest_psi: z.number().nullable(),
  low_readings: z.number(),
  low_for_min: z.number().nullable(),
}).strict();

/** The tire now: its newest reading against its usual pressure, and the episode that made it a case. */
export function tireNow(f: TiresFacts): z.infer<typeof tireNowSchema> {
  const ep = f.episode;
  const usual = f.baselineKpa ?? ep?.baselineKpa ?? null;
  const kpa = f.reading?.kpa ?? null;
  const dropout = kpa !== null && isTireDropout(kpa);
  return {
    open: f.open,
    unit: f.unitNumber,
    tire: f.positionName,
    reading_psi: kpa === null ? null : psiOf(kpa),
    reading_is_dropout: dropout,
    dead_sensor: f.deadSensor,
    usual_psi: usual === null ? null : psiOf(usual),
    below_usual_pct: kpa === null || dropout || usual === null ? null : Math.max(0, pct(1 - kpa / usual)),
    band: ep?.band ?? null,
    lowest_psi: ep ? psiOf(ep.minKpa) : null,
    low_readings: ep?.lowCount ?? 0,
    low_for_min: ep ? minutesBetween(ep.startedAt, ep.lastLowAt) : null,
  };
}

const ruleAnswerShape = <H extends string>(holds: readonly [H, ...H[]]) =>
  z.object({
    rule_says: z.enum(["message", "hold"]),
    band: z.enum(TIRE_BANDS).nullable(),
    hold: z.enum(holds).nullable(),
    hold_label: z.string().nullable(),
    bands_already_told: z.array(z.enum(TIRE_BANDS)),
  }).strict();

export const tiresRuleAnswerSchema = ruleAnswerShape(tiresPlaybook.holdReasons as unknown as readonly [TiresHold, ...TiresHold[]]);

/** What the code rule (the fallback, D-ORC54) answers for the same facts — shown, never binding on the worker. */
export function tiresRuleAnswer(f: TiresFacts): z.infer<typeof tiresRuleAnswerSchema> {
  const g = tiresPlaybook.gate(f);
  const told = [...f.toldBands];
  if ("hold" in g) return { rule_says: "hold", band: null, hold: g.hold, hold_label: TIRES_HOLD_LABELS[g.hold], bands_already_told: told };
  return { rule_says: "message", band: f.episode ? untoldBand(f.episode.band, f.toldBands) : null, hold: null, hold_label: null, bands_already_told: told };
}

export const TIRES_READ_TOOLS = [
  { name: "tire_now", purpose: "The tire now: its newest reading against its usual pressure, the band, and how long it has been low.", output: tireNowSchema, read: tireNow },
  { name: "rule_answer", purpose: "What the fixed tire rule answers for these facts (the fallback when you cannot decide).", output: tiresRuleAnswerSchema, read: tiresRuleAnswer },
] as const;

// ─── Trailers: the ATIS lamp (D-ORC85) ──────────────────────────────────────────────────────────────────────

/** A lamp has one excusing hold: on too briefly to be the desk's episode. The others are "nobody to tell". */
const TRAILER_POLICY_HOLDS = ["atis_short"] as const satisfies readonly TrailerTiresHold[];

export const TRAILER_TIRES_LEGIT_REASONS = TRAILER_POLICY_HOLDS.map((key) => ({
  key,
  label: TRAILER_TIRES_HOLD_LABELS[key],
  when: `the lamp was on under ${TRAILER_TIRES_MIN_ON_MS / 60_000} min (Samsara's own lamp definition)`,
}));

export function trailerTiresPolicy() {
  return {
    lamp_counts_after_min: TRAILER_TIRES_MIN_ON_MS / 60_000,
    lamp_serious_after_min: ATIS_SERIOUS_AFTER_MS / 60_000,
    bands: (["check_next_stop", "stop_safe_place"] as const satisfies readonly TireBand[]).map((band) => ({ band, action: TIRE_ACTION[band] })),
    recheck_after_message_min: trailerTiresPlaybook.recheckAfterMin,
    legit_reasons: TRAILER_TIRES_LEGIT_REASONS,
  };
}

export const lampNowSchema = z.object({
  open: z.boolean(),
  trailer: z.string(),
  truck: z.string().nullable(),
  /** How the truck was found: the lamp's recorded hauler, the trailer's pairing (before the hauler is answered), or parked. */
  truck_from: z.enum(["hauler", "pairing", "parked"]).nullable(),
  driver_known: z.boolean(),
  lamp_on_min: z.number(),
  band: z.enum(TIRE_BANDS),
  /** Minutes since the lamps were last read successfully; null = never read. */
  lamp_checked_min_ago: z.number().nullable(),
}).strict();

/** The trailer's lamp now. `now` is the run's own clock (the engine's), so the age is the fact's, not the model's. */
export function lampNow(f: TrailerTiresFacts, now: Date): z.infer<typeof lampNowSchema> {
  return {
    open: f.open,
    trailer: f.trailerUnit,
    truck: f.truckUnit,
    truck_from: f.truckFrom,
    driver_known: !!f.driverId,
    lamp_on_min: Math.floor(f.minutesOn),
    band: f.band,
    lamp_checked_min_ago: f.lamp ? minutesBetween(f.lamp.checkedAt, now.toISOString()) : null,
  };
}

export const trailerTiresRuleAnswerSchema = ruleAnswerShape(trailerTiresPlaybook.holdReasons as unknown as readonly [TrailerTiresHold, ...TrailerTiresHold[]]);

export function trailerTiresRuleAnswer(f: TrailerTiresFacts): z.infer<typeof trailerTiresRuleAnswerSchema> {
  const g = trailerTiresPlaybook.gate(f);
  const told = [...f.toldBands];
  if ("hold" in g) return { rule_says: "hold", band: null, hold: g.hold, hold_label: TRAILER_TIRES_HOLD_LABELS[g.hold], bands_already_told: told };
  return { rule_says: "message", band: untoldBand(f.band, f.toldBands), hold: null, hold_label: null, bands_already_told: told };
}

export const TRAILER_TIRES_READ_TOOLS = [
  { name: "lamp_now", purpose: "The trailer's tire lamp now: how long it has been on, its band, the truck it is paired with, and how fresh the read is.", output: lampNowSchema, read: lampNow },
  { name: "rule_answer", purpose: "What the fixed trailer lamp rule answers for these facts (the fallback when you cannot decide).", output: trailerTiresRuleAnswerSchema, read: trailerTiresRuleAnswer },
] as const;
