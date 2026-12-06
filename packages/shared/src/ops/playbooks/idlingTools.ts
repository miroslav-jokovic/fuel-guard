import { z } from "zod";
import { IDLE_HISTORY_DAYS } from "./idlingWorkerFacts.js";
import { metersBetween } from "../../idleEngine/timeline.js";
import { IDLE_THRESHOLD_DEFAULTS } from "../../idleScoring.js";
import {
  atLoadStopNow,
  AT_STOP_EARLY_MIN,
  AT_STOP_EXCUSED_MIN,
  AT_STOP_LATE_MIN,
  AT_STOP_METERS,
  AT_YARD_EXCUSED_MIN,
  BREAK_EXCUSED_MIN,
  HOS_FRESH_MS,
  IDLE_CALL_AFTER_TEXT_MIN,
  IDLE_TEXT_FIRST_AT_MIN,
  IDLE_TEXT_HOLDS,
  IDLE_TEXT_MAX_PER_DRIVER_DAY,
  IDLE_TEXT_SECOND_AT_MIN,
  insideFence,
  POSITION_FRESH_MS,
  SLEEPER_COLD_F,
  type IdleTextHold,
} from "../../idleTexts.js";
import { idlingDecision, type IdlingFacts } from "./idling.js";

/**
 * A stop still open, with the gate's facts (D-ORC112: the tools no longer assert `gate!`). A closed stop has no
 * truck-now, driver or weather to report; the worker's tool wrapper answers it as unknown (`idlingWorker.ts`).
 */
export type OpenIdlingFacts = IdlingFacts & { gate: NonNullable<IdlingFacts["gate"]> };
export const isOpenStop = (f: IdlingFacts): f is OpenIdlingFacts => f.gate !== null;

/**
 * The idling worker's READ tools (OPERATIONS-ORCHESTRATOR-PLAN §5, ORC-I1), as pure projections of the facts the
 * playbook already gathers (`IdlingFacts`, from `gatherIdleFacts`, the same reads IDLE-TEXTS makes). Each tool is
 * a name, a one-line purpose for the model, an output schema and a projection; W1's tool registry (D-ORC49)
 * wraps them, scopes them to the run's subject, and hands the model their JSON. Nothing here reads a database.
 *
 * ── WITHIN STRICT TOOLS' LIMITS (D-ORC66) ─────────────────────────────────────────────────────────────────
 * Outputs are plain objects of strings, numbers, booleans and nulls; no `minLength`/`maximum`, because a schema W1
 * also uses for strict input must stay inside them. Units are in the field names (`_min`, `_f`, `_m`).
 *
 * ── THE POLICY IS READ, NEVER RESTATED (D-ORC69, Q-ORC31 revised) ────────────────────────────────────────
 * Every number the worker is told comes from the ruled constants (`idleTexts.ts`, `idleScoring.ts`), and the
 * reasons a stop may be closed as legitimate are DERIVED from the gate's own excusing holds and their labels.
 * "DPF regeneration" is not a reason: no collector reads a DPF state (audit §4).
 *
 * ── NOT HERE YET (named gaps, each an I1 item, none routed around) ──────────────────────────────────────
 * fuel level (Samsara live stat, not in the facts) · `trailer_type` (McLeod movement, not carried into the stops)
 * · `has_optimized_idle` (on `vehicles`, not read) · the truck's and driver's 30-day idle history (`idle_episodes`,
 * needs an exported reader from the idle module) · consent per channel (CN0's table, D-ORC72, lane M) · the problem
 * so far (the run's steps and messages, W1's).
 */

/** The ways a stop may be closed as legitimate: the gate's policy holds, in its words, with the ruled figures. */
const POLICY_HOLDS = ["at_stop", "at_yard", "on_break", "sleeper_cold", "extreme_temperature", "pto_running"] as const satisfies readonly IdleTextHold[];

const RULED_FIGURES: Record<(typeof POLICY_HOLDS)[number], string> = {
  // The time window is part of the rule (the 2026-12-05 Shadow day: a truck 70 m from a stop whose appointment was two
  // days off was closed as legit by the worker, because these words left the window out).
  at_stop: `within ${AT_STOP_METERS} m of a stop of the truck's own load, from ${AT_STOP_EARLY_MIN / 60} h before its arrival or appointment to ${AT_STOP_LATE_MIN / 60} h after it ends (or while the plan says the truck is there), for the first ${AT_STOP_EXCUSED_MIN} min`,
  at_yard: `inside one of our yards, for the first ${AT_YARD_EXCUSED_MIN} min`,
  on_break: `driver off duty or in the sleeper, for the first ${BREAK_EXCUSED_MIN} min`,
  sleeper_cold: `driver in the sleeper, outside air below ${SLEEPER_COLD_F} °F, truck without an APU`,
  extreme_temperature: `outside air below ${IDLE_THRESHOLD_DEFAULTS.climateLowF} °F or above ${IDLE_THRESHOLD_DEFAULTS.climateHighF} °F, truck without an APU`,
  pto_running: "the PTO is engaged (equipment is working)",
};

export const IDLING_LEGIT_REASONS = [
  ...POLICY_HOLDS.map((key) => ({ key, label: IDLE_TEXT_HOLDS[key], when: RULED_FIGURES[key] })),
  {
    key: "stated_mechanical_reason" as const,
    label: "Engine needed for a stated mechanical reason",
    when: "the driver's own reply names a mechanical reason the engine must run (a driver's words alone close nothing: they wake the worker, D-ORC69)",
  },
];
export type IdlingLegitReason = (typeof IDLING_LEGIT_REASONS)[number]["key"];

/** The ruled policy, as the worker's `idling_policy` tool returns it. */
export function idlingPolicy() {
  return {
    first_message_at_min: IDLE_TEXT_FIRST_AT_MIN,
    second_message_at_min: IDLE_TEXT_SECOND_AT_MIN,
    escalate_after_message_min: IDLE_CALL_AFTER_TEXT_MIN,
    max_messages_per_driver_day: IDLE_TEXT_MAX_PER_DRIVER_DAY,
    comfort_band_f: { low: IDLE_THRESHOLD_DEFAULTS.climateLowF, high: IDLE_THRESHOLD_DEFAULTS.climateHighF },
    sleeper_cold_below_f: SLEEPER_COLD_F,
    legit_reasons: IDLING_LEGIT_REASONS.map((r) => ({ key: r.key, label: r.label, when: r.when })),
  };
}

const minutesSince = (iso: string, now: Date) => Math.round(((now.getTime() - Date.parse(iso)) / 60_000) * 10) / 10;
const nowOf = (f: OpenIdlingFacts) => new Date(f.gate.now);

export const vehicleNowSchema = z.object({
  unit: z.string(),
  engine_state: z.enum(["On", "Idle", "Off"]).nullable(),
  speed_mph: z.number().nullable(),
  state: z.string().nullable(),
  idle_minutes: z.number(),
  moved_m_from_start: z.number(),
  sample_age_min: z.number(),
  sample_fresh: z.boolean(),
  /** Samsara's fuel level now; null when the truck does not report one or the turn did not read it. */
  fuel_percent: z.number().nullable(),
}).strict();

export function vehicleNow(f: OpenIdlingFacts): z.infer<typeof vehicleNowSchema> {
  const e = f.gate.episode;
  return {
    unit: f.unitNumber,
    engine_state: e.latest.engineState,
    speed_mph: e.latest.speedMph,
    state: e.state,
    idle_minutes: Math.round(f.idleMinutes),
    moved_m_from_start: Math.round(metersBetween(e.startedAt, e.latest)),
    sample_age_min: minutesSince(e.latest.sampledAt, nowOf(f)),
    sample_fresh: nowOf(f).getTime() - Date.parse(e.latest.sampledAt) <= POSITION_FRESH_MS,
    fuel_percent: f.worker?.fuel ? Math.round(f.worker.fuel.percent) : null,
  };
}

export const driverSchema = z.object({
  known: z.boolean(),
  duty_status: z.string().nullable(),
  hos_age_min: z.number().nullable(),
  /** D-ORC71: a duty status older than HOS_FRESH_MS is unknown. */
  hos_fresh: z.boolean(),
  on_this_truck: z.boolean(),
  others_on_truck: z.number(),
  has_phone: z.boolean(),
  texts_consent: z.enum(["agreed", "stopped", "none"]).nullable(),
  /** Per channel, from the consent record (CN0, D-ORC72): granted, revoked, or never asked; null when not read. */
  consent_texts: z.enum(["granted", "revoked", "none"]).nullable(),
  consent_calls: z.enum(["granted", "revoked", "none"]).nullable(),
  messages_today: z.number(),
}).strict();

export function driverOnTruck(f: OpenIdlingFacts): z.infer<typeof driverSchema> {
  const g = f.gate;
  const hos = g.hos;
  return {
    known: !!f.driverId,
    duty_status: hos?.dutyStatus ?? null,
    hos_age_min: hos ? minutesSince(hos.fetchedAt, nowOf(f)) : null,
    hos_fresh: !!hos && nowOf(f).getTime() - Date.parse(hos.fetchedAt) <= HOS_FRESH_MS,
    on_this_truck: hos?.onThisTruck ?? false,
    others_on_truck: hos?.othersOnTruck ?? 0,
    has_phone: !!g.driver?.phone,
    texts_consent: g.driver?.consent ?? null,
    consent_texts: f.worker?.consent?.texts ?? null,
    consent_calls: f.worker?.consent?.calls ?? null,
    messages_today: g.driver?.idleTextsToday.length ?? 0,
  };
}

export const weatherSchema = z.object({
  air_temp_f: z.number().nullable(),
  outside_comfort_band: z.boolean().nullable(),
  below_sleeper_cold: z.boolean().nullable(),
}).strict();

export function weatherAtTruck(f: OpenIdlingFacts): z.infer<typeof weatherSchema> {
  const t = f.gate.airTempF;
  const { climateLowF, climateHighF } = IDLE_THRESHOLD_DEFAULTS;
  return {
    air_temp_f: t === null ? null : Math.round(t),
    outside_comfort_band: t === null ? null : t < climateLowF || t > climateHighF,
    below_sleeper_cold: t === null ? null : t < SLEEPER_COLD_F,
  };
}

export const stopContextSchema = z.object({
  inside_our_yard: z.boolean(),
  load_stops: z.array(z.object({
    distance_m: z.number().nullable(),
    within_stop_radius: z.boolean(),
    arrived_or_due_at: z.string().nullable(),
    left_or_ends_at: z.string().nullable(),
    arrived_not_departed: z.boolean(),
    /** The fixed rule's own answer for this stop now (`atLoadStopNow`): distance AND time window. */
    counts_as_at_stop_now: z.boolean(),
  }).strict()),
}).strict();

export function stopContext(f: OpenIdlingFacts): z.infer<typeof stopContextSchema> {
  const g = f.gate;
  const p = g.episode.latest;
  return {
    inside_our_yard: g.yards.some((y) => insideFence(p, y)),
    load_stops: g.stops.map((s) => {
      const d = s.lat === null || s.lng === null ? null : Math.round(metersBetween(p, { lat: s.lat, lng: s.lng }));
      return { distance_m: d, within_stop_radius: d !== null && d <= AT_STOP_METERS, arrived_or_due_at: s.arrivedOrDueAt, left_or_ends_at: s.leftOrEndsAt, arrived_not_departed: s.arrivedNotDeparted, counts_as_at_stop_now: atLoadStopNow(p, s, new Date(g.now)) };
    }),
  };
}

export const equipmentSchema = z.object({
  has_apu: z.boolean().nullable(),
  pto_active: z.boolean().nullable(),
  has_optimized_idle: z.boolean().nullable(),
  trailer_type: z.string().nullable(),
  trailer_is_reefer: z.boolean().nullable(),
}).strict();

export function equipment(f: OpenIdlingFacts): z.infer<typeof equipmentSchema> {
  const t = f.worker?.trailer ?? null;
  return { has_apu: f.gate.hasApu, pto_active: f.gate.ptoActive, has_optimized_idle: f.worker?.hasOptimizedIdle ?? null, trailer_type: t?.type ?? null, trailer_is_reefer: t?.isReefer ?? null };
}

const periodSchema = z.object({ stops: z.number(), idle_hours: z.number() }).strict();
export const idleHistorySchema = z.object({
  known: z.boolean(),
  days: z.number(),
  truck: periodSchema.nullable(),
  driver: periodSchema.nullable(),
  truck_idled_here_before: z.number().nullable(),
}).strict();

/** The last 30 days' idle stops for this truck and driver, and how often the truck idled where it stands (§5). */
export function idleHistory(f: IdlingFacts): z.infer<typeof idleHistorySchema> {
  const h = f.worker?.history;
  const period = (p: { stops: number; idleHours: number } | null) => (p ? { stops: p.stops, idle_hours: p.idleHours } : null);
  return h
    ? { known: true, days: h.days, truck: period(h.truck), driver: period(h.driver), truck_idled_here_before: h.truckHereBefore }
    : { known: false, days: IDLE_HISTORY_DAYS, truck: null, driver: null, truck_idled_here_before: null };
}

export const ruleAnswerSchema = z.object({
  rule_says: z.enum(["message", "hold"]),
  message_kind: z.enum(["first", "second", "evening"]).nullable(),
  hold: z.string().nullable(),
  hold_label: z.string().nullable(),
}).strict();

/** What the code rule (the fallback, D-ORC54) answers for the same facts — shown, never binding on the worker. */
export function ruleAnswer(f: OpenIdlingFacts): z.infer<typeof ruleAnswerSchema> {
  const d = idlingDecision(f);
  return "send" in d
    ? { rule_says: "message", message_kind: d.send, hold: null, hold_label: null }
    : { rule_says: "hold", message_kind: null, hold: d.hold, hold_label: IDLE_TEXT_HOLDS[d.hold] };
}

/** Each read tool: name, purpose (the model reads it), output schema, projection. W1's registry wraps these. */
export const IDLING_READ_TOOLS = [
  { name: "vehicle_now", purpose: "The truck now: engine state, speed, minutes idling, how far it drifted, how fresh the sample is.", output: vehicleNowSchema, read: vehicleNow },
  { name: "driver_on_truck", purpose: "The driver logged into the truck: HOS duty status and its age, team, phone, texts consent, messages today.", output: driverSchema, read: driverOnTruck },
  { name: "weather_at_truck", purpose: "Outside air temperature at the truck and whether it is outside the ruled comfort band.", output: weatherSchema, read: weatherAtTruck },
  { name: "stop_context", purpose: "Whether the truck is in our yard or near a stop of its own load, with the stop's window.", output: stopContextSchema, read: stopContext },
  { name: "equipment", purpose: "Whether the truck has an APU, optimized idle, an engaged PTO, and its trailer's type.", output: equipmentSchema, read: equipment },
  { name: "idle_history", purpose: "The truck's and driver's idle stops in the last 30 days, and the truck's earlier stops here.", output: idleHistorySchema, read: idleHistory },
  { name: "rule_answer", purpose: "What the fixed idle-text rule answers for these facts (the fallback when you cannot decide).", output: ruleAnswerSchema, read: ruleAnswer },
] as const;
