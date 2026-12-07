import { z } from "zod";
import { ATIS_SERIOUS_AFTER_MS } from "../../followUpRules.js";
import { TIRE_ENCODING_SOURCES } from "../../samsara/tireFrame.js";
import { kpaToPsi, TIRE_ACTION, TIRE_BANDS } from "../../samsara/tirePressure.js";
import { psiProven, signalBand, TIRE_JOB_BEFORE_MS, TIRE_TEXT_LOSS, tiresPlaybook, TIRES_HOLD_LABELS, TIRES_RUN_KINDS, untoldBand, type TiresFacts, type TiresHold } from "./tires.js";
import { TRAILER_TIRES_HOLD_LABELS, TRAILER_TIRES_MIN_ON_MS, trailerTiresPlaybook, type TrailerTiresFacts, type TrailerTiresHold } from "./trailerTires.js";

/**
 * The tire workers' READ tools (OPERATIONS-ORCHESTRATOR-PLAN §6, ORC-T1), as pure projections of the facts the two
 * playbooks already gather (`TiresFacts`, `TrailerTiresFacts`). The shape is idling's (`idlingTools.ts`): a name, a
 * one-line purpose, an output schema inside strict tools' limits (D-ORC66, units in the field names) and a
 * projection. Nothing here reads a database. The cards that wrap them for the model (`tiresWorker.ts`) come with the
 * prompt and the recordings (T1 slice 3), because `lint:agent-fixtures` ties a card to a prompt the day it has one.
 *
 * ── TWO PLAYBOOKS, TWO TOOL SETS ─────────────────────────────────────────────────────────────────────────────
 * Trucks are judged on the tire data contract's signals (ORC-T1 v2: a flat, or air loss against the truck's other
 * tires); trailers only on the ATIS lamp (D-ORC85: 0 of the trailers report a pressure). A trailer tool that reported
 * a psi would invent one, and a truck tool reports one only where a person proved the sensor's encoding (T1-Q2).
 *
 * ── THE POLICY IS READ, NEVER RESTATED (D-ORC69) ─────────────────────────────────────────────────────────────
 * Every figure the worker is told is a declared constant (`tires.ts`, the desk's `atis` rule), and the reasons a
 * case may be closed as legitimate are DERIVED from the gates' own excusing holds and their labels.
 *
 * ── NOT HERE YET (named gaps, each a T1 item, none routed around) ─────────────────────────────────────────────
 * the hot wheel and the slow leak (folded since T1-6, but the shop's facts: they start no run) · the driver's duty
 * status and consent per channel (idling's per-turn reads, `gatherIdlingWorkerFacts`, are not yet shared) · nearest
 * tire shops (REPAIR-SEARCH-PLAN RS1's reader, read there, not copied) · `maintenance.open_problem` and
 * `fleetpal.draft_work_order` (§6's action tools; neither is registered).
 */

const round1 = (n: number) => Math.round(n * 10) / 10;
const psiOf = (kpa: number) => Math.round(kpaToPsi(kpa));
const pct = (f: number) => Math.round(f * 100);
const minutesBetween = (from: string, to: string) => round1((Date.parse(to) - Date.parse(from)) / 60_000);

// ─── Trucks: the tire data contract's signals (ORC-T1 v2) ───────────────────────────────────────────────────

/** The truck gate's holds that close a case as legitimate: the shop has it, or it is the shop's and not a text. */
const TIRES_POLICY_HOLDS = ["tire_job", "shop_only", "not_compared"] as const satisfies readonly TiresHold[];

const TIRES_RULED: Record<(typeof TIRES_POLICY_HOLDS)[number], string> = {
  tire_job: `a FleetPal tire job on the truck opened from ${TIRE_JOB_BEFORE_MS / 3_600_000} h before the signal on: the shop has the tire, and the reading may be the tire being worked on`,
  shop_only: `air loss under ${pct(TIRE_TEXT_LOSS)}% against the truck's other tires is recorded for the shop, never texted`,
  not_compared: "fewer than three other tires of the truck report, so the weather cannot be ruled out",
};

export const TIRES_LEGIT_REASONS = TIRES_POLICY_HOLDS.map((key) => ({ key, label: TIRES_HOLD_LABELS[key], when: TIRES_RULED[key] }));
export type TiresLegitReason = (typeof TIRES_LEGIT_REASONS)[number]["key"];

/** The tire policy, as the worker's `tires_policy` tool returns it. */
export function tiresPolicy() {
  return {
    flat: { band: "do_not_move_call" as const, action: TIRE_ACTION.do_not_move_call },
    air_loss: { band: "stop_safe_place" as const, from_pct_below_other_tires: pct(TIRE_TEXT_LOSS), action: TIRE_ACTION.stop_safe_place },
    psi_when_the_data_proved_the_sensor_type: true,
    recheck_after_message_min: tiresPlaybook.recheckAfterMin,
    legit_reasons: TIRES_LEGIT_REASONS,
  };
}

export const tireNowSchema = z.object({
  open: z.boolean(),
  unit: z.string(),
  tire: z.string(),
  kind: z.enum(TIRES_RUN_KINDS).nullable(),
  /** Two tires that traded readings: the signal is one of the two, and the text names both. */
  swapped_pair: z.boolean(),
  loss_now_pct: z.number().nullable(),
  loss_worst_pct: z.number().nullable(),
  compared_with_other_tires: z.boolean(),
  /** Gauge psi where the data proved the sensor's encoding (a flat it reported, or its model's flats); null otherwise. */
  psi_now: z.number().nullable(),
  psi_usual: z.number().nullable(),
  encoding_source: z.enum(TIRE_ENCODING_SOURCES as unknown as readonly [string, ...string[]]),
  band: z.enum(TIRE_BANDS).nullable(),
  /** Minutes the signal has been open, by its own readings. */
  open_for_min: z.number().nullable(),
  shop_tire_job: z.boolean(),
}).strict();

/** The tire now: its signal, its loss against the truck's other tires, and whether the shop already has it. */
export function tireNow(f: TiresFacts): z.infer<typeof tireNowSchema> {
  const s = f.signal;
  const proven = psiProven(f);
  return {
    open: f.open,
    unit: f.unitNumber,
    tire: f.positionName,
    kind: s?.kind ?? null,
    swapped_pair: (s?.positions.length ?? 0) > 1,
    loss_now_pct: s?.lossNow == null ? null : pct(s.lossNow),
    loss_worst_pct: s?.kind === "air_loss" && s.peak !== null ? pct(s.peak) : null,
    compared_with_other_tires: s?.commonModeChecked ?? false,
    psi_now: proven && s?.gaugeNowKpa != null ? psiOf(s.gaugeNowKpa) : null,
    psi_usual: proven && s?.gaugeUsualKpa != null ? psiOf(s.gaugeUsualKpa) : null,
    encoding_source: f.encodingSource,
    band: s ? signalBand(s) : null,
    open_for_min: s ? minutesBetween(s.startedAt, s.lastAt) : null,
    shop_tire_job: f.tireJobAt !== null,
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
  const band = f.signal ? signalBand(f.signal) : null;
  return { rule_says: "message", band: band ? untoldBand(band, f.toldBands) : null, hold: null, hold_label: null, bands_already_told: told };
}

export const TIRES_READ_TOOLS = [
  { name: "tire_now", purpose: "The tire now: flat or losing air against the truck's other tires, by how much, and whether the shop already has it.", output: tireNowSchema, read: tireNow },
  { name: "rule_answer", purpose: "What the fixed tire rule answers for these facts (the fallback when you cannot decide).", output: tiresRuleAnswerSchema, read: tiresRuleAnswer },
] as const;

// ─── Trailers: the ATIS lamp (D-ORC85) ──────────────────────────────────────────────────────────────────────

/**
 * Version 2 (trailerTires.ts header): every lamp is the shop's meter, so `shop_meter` is the excusing hold. Version 1's
 * `atis_short` stays listed so its recorded closes keep their reason.
 */
const TRAILER_POLICY_HOLDS = ["shop_meter", "atis_short"] as const satisfies readonly TrailerTiresHold[];

const TRAILER_RULED: Record<(typeof TRAILER_POLICY_HOLDS)[number], string> = {
  shop_meter: "always, since version 2: the lamp says which trailers leak, not which day a driver should act (2026-12-07)",
  atis_short: `version 1 only: the lamp was on under ${TRAILER_TIRES_MIN_ON_MS / 60_000} min (Samsara's own lamp definition)`,
};

export const TRAILER_TIRES_LEGIT_REASONS = TRAILER_POLICY_HOLDS.map((key) => ({ key, label: TRAILER_TIRES_HOLD_LABELS[key], when: TRAILER_RULED[key] }));

export function trailerTiresPolicy() {
  return {
    texts_driver: false,
    lamp_counts_after_min: TRAILER_TIRES_MIN_ON_MS / 60_000,
    lamp_serious_after_min: ATIS_SERIOUS_AFTER_MS / 60_000,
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
