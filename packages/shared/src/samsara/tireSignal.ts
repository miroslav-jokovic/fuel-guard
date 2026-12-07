/**
 * The TIRE DATA CONTRACT, one tire position (ORC-T1 v2, step T1-4; orchestrator-log 2026-12-06-ORC-T1-v2-plan.md).
 * Pure: a reading in, the position's next state and its signals out — no clock, no I/O — so the collector, the
 * replay over Samsara's 30-day history and the playbook's gate judge a reading the same way. The truck-level half
 * (barometer, position swaps, hot wheel, encoding evidence) is `tireFrame.ts`.
 *
 * It replaces what `tirePressure.ts`'s fold assumed, on the 2026-12-06 measurements (30 days, 1,508,295 readings of
 * every tire, pressure AND temperature; quoted as F1–F11 in the plan entry):
 *
 * ── A DROPOUT IS PRESSURE 0 AND TEMPERATURE 0; ANYTHING ELSE IS A MEASUREMENT, HOWEVER LOW (F2, F4) ──────────────
 * 37,181 of 37,181 zero-pressure readings carried temperature 0. A flat keeps a live temperature and reads ~104 kPa
 * on a truck that reports ABSOLUTE pressure (it parks at the atmosphere) and ~4 kPa on one that reports GAUGE. The
 * old 138 kPa "dropout floor" threw both away. So a reading ≤ TIRE_FLAT_MAX_KPA with a live temperature is a flat
 * in EITHER encoding — which is why a flat is judged from a sensor's first reading, before anything is learned.
 *
 * ── PRESSURE IS JUDGED AT 20 °C, WITH THE TIRE'S OWN SLOPE (F1, F6) ───────────────────────────────────────────────
 * Samsara sends each tire's temperature at the instant of its pressure. A day's spread falls from 34.6 kPa raw to
 * 4.8 kPa after a per-tire linear fit (R² 0.98, 2,108 clean tire-days); the ideal-gas form does NOT fit (the sensor
 * sits on the rim and reads the wheel, not the air). So each position learns its own slope, online, on STABLE
 * frames only (temperature moved ≤ 1 °C since the previous reading, ≤ 20 min before) — a frame where the wheel heats
 * faster than the air (brakes, F6's 826) would teach it a wrong slope. Until its own slope is ready, the caller's
 * prior is used (the truck's other tires, then the fleet — `tireFrame.ts`), never a constant.
 *
 * ── THE YARDSTICK IS THE TIRE'S OWN LAST SEVEN DAYS, AND A NEW SENSOR LEARNS FIRST ─────────────────────────────────
 * One corrected median a (UTC) day, kept seven days. Air loss is today's corrected pressure against the median of
 * those days; their trend is a fact, and the leak is that trend against the truck's other tires (`tireFrame.ts`,
 * because a cold front moves every tire at once). Both wait for TIRE_READY_DAYS complete days: a sensor that starts reporting
 * tomorrow is `learning` for three days — said, not hidden — while flat and dead sensor are judged from its first
 * reading (plan §1 rule 2: a new sensor needs no list, no code change, no hand step).
 */
import { TIRE_DEAD_SENSOR_READINGS } from "./tirePressure.js";

/** The temperature every pressure is compared at. */
export const TIRE_REF_TEMP_C = 20;
/**
 * At or under this, with a live temperature, the tire is flat in either encoding: ~6 psi gauge on an absolute sensor
 * (140 − one atmosphere), 20 psi on a gauge one. Measured: in 1.49 M readings no value lies between 4 and 104 kPa,
 * and the fleet's lowest healthy tire is far above (p1 ~94 psi). A slow leak is long since `air_loss` by here.
 */
export const TIRE_FLAT_MAX_KPA = 140;
/** Readings that confirm a flat: two, at two different instants (one TPMS frame is one reading). */
export const TIRE_FLAT_CONFIRM_COUNT = 2;
/** Complete days of corrected history before air loss and leak are judged. ESTIMATE, replay (T1-7) checks it. */
export const TIRE_READY_DAYS = 3;
/** Days the yardstick keeps. */
export const TIRE_RING_DAYS = 7;
/** A day enters the yardstick only with this many measurements (2 h at the 5-minute cadence, F5). */
export const TIRE_DAY_MIN_READINGS = 24;
/** Stable frame for slope learning: temperature moved at most this much since the previous reading… */
export const TIRE_STABLE_DELTA_C = 1;
/** …which was at most this long before. */
export const TIRE_STABLE_GAP_MS = 20 * 60_000;
/** The slope forgets with this weight per reading: ~1,000 readings of memory, ~3.5 days of driving. */
export const TIRE_SLOPE_DECAY = 0.999;
/** Own slope is used once this much weight is learned… */
export const TIRE_SLOPE_MIN_WEIGHT = 200;
/** …over a temperature lever of at least this variance (°C², a 4 °C standard deviation). */
export const TIRE_SLOPE_MIN_VAR_C2 = 16;
/** A learned slope outside these bounds (kPa/°C) is a fit gone wrong, not physics; the prior is used instead. */
export const TIRE_SLOPE_BOUNDS = [0, 6] as const;
/** "Now" is the median of this many newest corrected readings — one reading's noise is ~0.7 %. */
export const TIRE_NOW_READINGS = 3;
/** Days of medians the tire's own trend needs (a fact only — the leak is judged against the truck, `tireFrame.ts`). */
export const TIRE_TREND_MIN_DAYS = 4;

/** Samsara's per-tire temperature reading id (°C), sent at the same instant as the pressure (F1). */
export const tireTemperatureReadingId = (position: string): string => `${position}temperature`;
/** The position a temperature reading id names, or null for any other reading. */
export function tirePositionOfTemperature(readingId: string): string | null {
  const p = readingId.endsWith("temperature") ? readingId.slice(0, -"temperature".length) : "";
  return /^axle[1-6]tirefromleft[1-4]$/.test(p) ? p : null;
}
/** The truck's own barometer (kPa, F3) — what turns an absolute sensor's pressure into gauge. */
export const TIRE_BAROMETER_READING_ID = "barometerPressure";

export type TireReadingClass = "dropout" | "measurement";

/** F4: a dropout is pressure 0 AND temperature 0 (or no temperature sent). Pressure 0 with a live temperature is a flat. */
export function classifyTireReading(kpa: number, tempC: number | null): TireReadingClass {
  return kpa <= 0 && (tempC === null || tempC === 0) ? "dropout" : "measurement";
}

/** Pressure at TIRE_REF_TEMP_C with the slope given (kPa/°C); unchanged without a temperature. */
export const correctedKpa = (kpa: number, tempC: number | null, slope: number): number =>
  tempC === null ? kpa : kpa - slope * (tempC - TIRE_REF_TEMP_C);

// ─── The slope: weighted online regression of pressure on temperature ─────────────────────────────────────────────

export interface TireSlopeState {
  /** Decayed weight (≈ readings remembered). */
  w: number;
  meanT: number;
  meanP: number;
  /** Decayed co-moments Σ(T−T̄)² and Σ(T−T̄)(p−p̄). */
  ctt: number;
  ctp: number;
}
export const EMPTY_SLOPE: TireSlopeState = { w: 0, meanT: 0, meanP: 0, ctt: 0, ctp: 0 };

export function learnSlope(s: TireSlopeState, tempC: number, kpa: number): TireSlopeState {
  const w = s.w * TIRE_SLOPE_DECAY + 1;
  const dT = tempC - s.meanT;
  const meanT = s.meanT + dT / w;
  const meanP = s.meanP + (kpa - s.meanP) / w;
  return {
    w,
    meanT,
    meanP,
    ctt: s.ctt * TIRE_SLOPE_DECAY + dT * (tempC - meanT),
    ctp: s.ctp * TIRE_SLOPE_DECAY + dT * (kpa - meanP),
  };
}

/** The position's own slope, or null while it is still learning (then the caller's prior applies). */
export function ownSlope(s: TireSlopeState): number | null {
  if (s.w < TIRE_SLOPE_MIN_WEIGHT || s.ctt / s.w < TIRE_SLOPE_MIN_VAR_C2) return null;
  const a = s.ctp / s.ctt;
  return a >= TIRE_SLOPE_BOUNDS[0] && a <= TIRE_SLOPE_BOUNDS[1] ? a : null;
}

// ─── The yardstick: one corrected median a day, seven days ────────────────────────────────────────────────────────

export interface TireDay {
  /** UTC date, `YYYY-MM-DD`. */
  day: string;
  /** Median corrected pressure, reported units (kPa). */
  medianKpa: number;
  /** The truck's mean barometer that day (kPa), null if it sent none — what turns an absolute median into gauge. */
  baroKpa: number | null;
  n: number;
}

/** Today's corrected readings, as a 1-kPa histogram (a day's corrected spread is ~5 kPa: a few dozen buckets). */
export interface TireToday {
  day: string;
  counts: Record<string, number>;
  n: number;
  baroSum: number;
  baroN: number;
}

export function medianOfCounts(counts: Record<string, number>): number | null {
  const keys = Object.keys(counts).map(Number).sort((a, b) => a - b);
  const n = keys.reduce((t, k) => t + counts[String(k)]!, 0);
  if (n === 0) return null;
  let seen = 0;
  for (const k of keys) {
    seen += counts[String(k)]!;
    if (seen * 2 >= n) return k;
  }
  return keys[keys.length - 1]!;
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Closes `today` into the ring when its day has passed (enough readings) and keeps the newest TIRE_RING_DAYS. */
export function rollDay(ring: readonly TireDay[], today: TireToday | null, day: string): { ring: TireDay[]; today: TireToday } {
  if (today && today.day === day) return { ring: [...ring], today };
  let next = [...ring];
  const med = today ? medianOfCounts(today.counts) : null;
  if (today && med !== null && today.n >= TIRE_DAY_MIN_READINGS) {
    next = [...next.filter((d) => d.day !== today.day), { day: today.day, medianKpa: med, baroKpa: today.baroN ? today.baroSum / today.baroN : null, n: today.n }]
      .sort((a, b) => a.day.localeCompare(b.day))
      .slice(-TIRE_RING_DAYS);
  }
  return { ring: next, today: { day, counts: {}, n: 0, baroSum: 0, baroN: 0 } };
}

// ─── One position's state and the fold ───────────────────────────────────────────────────────────────────────────

export interface TireSensorState {
  slope: TireSlopeState;
  ring: TireDay[];
  today: TireToday | null;
  /** Newest corrected readings, oldest first, at most TIRE_NOW_READINGS. */
  recent: Array<{ at: string; correctedKpa: number }>;
  lastAt: string | null;
  lastKpa: number | null;
  lastTempC: number | null;
  firstSeenAt: string | null;
  dropoutSince: string | null;
  dropoutCount: number;
  flatSince: string | null;
  flatCount: number;
}
export const EMPTY_SENSOR_STATE: TireSensorState = {
  slope: EMPTY_SLOPE,
  ring: [],
  today: null,
  recent: [],
  lastAt: null,
  lastKpa: null,
  lastTempC: null,
  firstSeenAt: null,
  dropoutSince: null,
  dropoutCount: 0,
  flatSince: null,
  flatCount: 0,
};

export interface TireSensorReading {
  kpa: number;
  tempC: number | null;
  at: string;
}

/** What the caller knows about the truck at that reading (`tireFrame.ts` derives it). */
export interface TireTruckContext {
  /** Slope to use while the position's own is not ready (kPa/°C): the truck's other tires, else the fleet. */
  priorSlope: number;
  /** The truck's barometer at that minute (kPa), null if not sent. */
  baroKpa: number | null;
}

const ms = (iso: string) => Date.parse(iso);

/**
 * Folds one reading. Readings at or before `lastAt` are already folded (`/readings/latest` repeats the newest
 * until the sensor sends again) and leave the state unchanged — so a poll may re-send, and a replay may overlap.
 */
export function foldTireSensor(state: TireSensorState, r: TireSensorReading, truck: TireTruckContext): TireSensorState {
  if (!Number.isFinite(r.kpa) || !Number.isFinite(ms(r.at))) return state;
  if (state.lastAt && ms(r.at) <= ms(state.lastAt)) return state;
  const prev = state;
  let s: TireSensorState = { ...state, lastAt: r.at, lastKpa: r.kpa, lastTempC: r.tempC, firstSeenAt: state.firstSeenAt ?? r.at };

  if (classifyTireReading(r.kpa, r.tempC) === "dropout") {
    return { ...s, dropoutSince: s.dropoutSince ?? r.at, dropoutCount: s.dropoutCount + 1 };
  }
  s = { ...s, dropoutSince: null, dropoutCount: 0 };

  if (r.kpa <= TIRE_FLAT_MAX_KPA) {
    // A flat neither teaches the slope nor enters the yardstick: it is the thing the yardstick measures.
    return { ...s, flatSince: s.flatSince ?? r.at, flatCount: s.flatCount + 1 };
  }
  s = { ...s, flatSince: null, flatCount: 0 };

  const slope = ownSlope(prev.slope) ?? truck.priorSlope;
  const c = correctedKpa(r.kpa, r.tempC, slope);
  const stable =
    r.tempC !== null &&
    prev.lastTempC !== null &&
    prev.lastAt !== null &&
    ms(r.at) - ms(prev.lastAt) <= TIRE_STABLE_GAP_MS &&
    Math.abs(r.tempC - prev.lastTempC) <= TIRE_STABLE_DELTA_C;
  // A tire already losing air would teach the slope its leak; learn only while it is within 10 % of its yardstick.
  const ref = yardstickKpa(prev.ring);
  const healthy = ref === null || c >= ref * 0.9;
  if (stable && healthy) s = { ...s, slope: learnSlope(prev.slope, r.tempC!, r.kpa) };

  const rolled = rollDay(s.ring, s.today, r.at.slice(0, 10));
  const bucket = String(Math.round(c));
  const today: TireToday = {
    ...rolled.today,
    counts: { ...rolled.today.counts, [bucket]: (rolled.today.counts[bucket] ?? 0) + 1 },
    n: rolled.today.n + 1,
    baroSum: rolled.today.baroSum + (truck.baroKpa ?? 0),
    baroN: rolled.today.baroN + (truck.baroKpa === null ? 0 : 1),
  };
  return { ...s, ring: rolled.ring, today, recent: [...s.recent, { at: r.at, correctedKpa: c }].slice(-TIRE_NOW_READINGS) };
}

/** The yardstick: median of the ring's daily medians (reported units), null before TIRE_READY_DAYS. */
export function yardstickKpa(ring: readonly TireDay[]): number | null {
  return ring.length >= TIRE_READY_DAYS ? median(ring.map((d) => d.medianKpa)) : null;
}

// ─── Signals ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type TireEncoding = "absolute" | "gauge" | "unknown";

export type TireSensorStatus = "dropout" | "dead_sensor" | "flat" | "measuring" | "silent";

export interface TireSignals {
  status: TireSensorStatus;
  /** The flat is confirmed (TIRE_FLAT_CONFIRM_COUNT readings). */
  flatConfirmed: boolean;
  /** The yardstick is ready; false = `learning` (air loss and leak are null, not zero). */
  ready: boolean;
  /** Fraction under the yardstick now, gauge when the encoding allows it (> 0 = lost air). */
  airLoss: number | null;
  /**
   * Daily medians' own trend, kPa a day (< 0 = falling); null under TIRE_TREND_MIN_DAYS. A FACT, not the leak: on
   * its own it moves with the weather on every tire of a truck at once (252 "leaks" on 54 trucks in the 30-day
   * replay), so the leak is this tire against its truck — `relativeTrend` in `tireFrame.ts`.
   */
  trendKpaPerDay: number | null;
  /** Corrected gauge pressure now (kPa), only when the encoding is known and (absolute) the barometer sent. */
  gaugeNowKpa: number | null;
  /** Corrected gauge yardstick (kPa), same condition. */
  gaugeUsualKpa: number | null;
}

/** OLS slope of the ring's medians against their day number (kPa a day). */
function trendOf(ring: readonly TireDay[]): number | null {
  if (ring.length < TIRE_TREND_MIN_DAYS) return null;
  const xs = ring.map((d) => ms(`${d.day}T00:00:00Z`) / 86_400_000);
  const ys = ring.map((d) => d.medianKpa);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < xs.length; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) ** 2;
  }
  return sxx ? sxy / sxx : null;
}

/**
 * The standard atmosphere a `gauge` sensor subtracts. Measured 2026-12-06 (orchestrator-log
 * `2026-12-06-ORC-T1-trailer-tire-data.md` §1): no TPMS truck's reading follows its own barometer — regressing each
 * tire's temperature-corrected reading on the truck's `barometerPressure` over 30 days (55 trucks that drove through
 * ≥ 6 kPa of altitude) gives a fleet median slope of −0.15, and −0.12 to −0.56 on the Freightliners, where a true
 * gauge would give −1. So a `gauge` sensor reports the tire's ABSOLUTE pressure minus a FIXED sea-level atmosphere,
 * not minus the air around it: its flat reads ~0 (F2) because the trucks were at ~sea level, and at 79 kPa (~2,000 m)
 * the same reading is ~3 psi under the tire's true gauge pressure.
 */
export const TIRE_GAUGE_REFERENCE_KPA = 101.325;

/**
 * Reported units → gauge pressure against the air the truck is in. Both encodings carry the tire's absolute pressure
 * (above): `absolute` as is, `gauge` less the fixed TIRE_GAUGE_REFERENCE_KPA. So gauge = absolute − the truck's own
 * barometer (F3) for both. Without a barometer a `gauge` reading is returned as reported — gauge against sea level,
 * at most ~3 psi off in the mountains — and an `absolute` one is null; `unknown` is always null.
 */
export function toGaugeKpa(kpa: number, encoding: TireEncoding, baroKpa: number | null): number | null {
  if (encoding === "gauge") return baroKpa === null ? kpa : kpa + TIRE_GAUGE_REFERENCE_KPA - baroKpa;
  if (encoding === "absolute" && baroKpa !== null) return kpa - baroKpa;
  return null;
}

/**
 * The position's signals now. `silent` = no reading at all yet. An `unknown` encoding still yields air loss — in
 * reported units, which understates an absolute sensor's loss by about a tenth of itself (one atmosphere over ~8),
 * the conservative side — and never a gauge number, so no psi reaches a text (plan §1 rule 3).
 */
export function tireSignals(s: TireSensorState, encoding: TireEncoding, baroKpa: number | null): TireSignals {
  const status: TireSensorStatus =
    s.lastAt === null
      ? "silent"
      : s.dropoutCount >= TIRE_DEAD_SENSOR_READINGS
        ? "dead_sensor"
        : s.dropoutCount > 0
          ? "dropout"
          : s.flatCount > 0
            ? "flat"
            : "measuring";
  const ref = yardstickKpa(s.ring);
  const now = s.recent.length ? median(s.recent.map((x) => x.correctedKpa)) : null;
  const refBaro = s.ring.length ? s.ring.reduce((t, d) => t + (d.baroKpa ?? baroKpa ?? 0), 0) / s.ring.length : baroKpa;
  const gaugeUsual = ref === null ? null : toGaugeKpa(ref, encoding, refBaro);
  const gaugeNow = now === null ? null : toGaugeKpa(now, encoding, baroKpa);
  let airLoss: number | null = null;
  if (status === "measuring" && ref !== null && now !== null) {
    airLoss = gaugeUsual !== null && gaugeNow !== null && gaugeUsual > 0 ? (gaugeUsual - gaugeNow) / gaugeUsual : (ref - now) / ref;
  }
  const trend = ref === null ? null : trendOf(s.ring);
  return {
    status,
    flatConfirmed: s.flatCount >= TIRE_FLAT_CONFIRM_COUNT,
    ready: ref !== null,
    airLoss,
    trendKpaPerDay: trend,
    gaugeNowKpa: status === "measuring" ? gaugeNow : null,
    gaugeUsualKpa: gaugeUsual,
  };
}
