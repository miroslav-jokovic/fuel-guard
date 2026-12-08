/**
 * Truck tire pressure → a per-position BASELINE and LOW-PRESSURE EPISODES (OPERATIONS-ORCHESTRATOR-PLAN D-ORC21.2,
 * step ORC-P3). Pure: readings in, state and episode changes out — no clock, no I/O — so the collector tier
 * (`modules/samsara/tirePressureFeed.ts`), the `tires` playbook's gate and the 30-day replay
 * (`scripts/replay-tires.mjs`) all judge one reading the same way.
 *
 * ── WHERE THE READINGS COME FROM (measured 2026-12-01 and 2026-12-03, read-only, production token) ────────────
 * Not `/fleet/vehicles/stats?types=tirePressure` — empty for every vehicle. Samsara's Readings API carries it:
 * `axle{1-6}tirefromleft{1-4}pressure`, kPa, one entity per Samsara vehicle id. 70 vehicles report, all on a
 * 10-tire layout (steer 2 + two drive axles × 4): the 2027 Internationals (56 of 56) and 5 of 9 2027
 * Freightliners. `/readings/latest` takes at most 5 reading ids per request (it answers 400 above that).
 * About 124 readings per tire per day, so the raw stream is never stored (plan §9): a poll keeps this state.
 *
 * ── ZERO IS A SENSOR THAT DID NOT ANSWER, NOT A FLAT ────────────────────────────────────────────────────────
 * 12 of 54 fresh trucks showed at least one tire at 0; the history shows that same tire at 107–125 psi on both
 * sides of 10–12 zero rows in three days. One tire (truck 765, axle 2 left outer) read 0 for three days: a dead
 * sensor. So a reading under TIRE_DROPOUT_FLOOR_KPA is a DROPOUT: it moves no baseline, opens no episode, ends
 * none, and counts toward nothing but "this sensor is silent". The cost, stated rather than hidden: a tire that
 * goes from full to empty in one reading (a blowout) looks exactly like a dropout here. The driver knows about a
 * blowout before any message could reach them; what this playbook exists for is the slow leak nobody feels,
 * which passes through every band below on its way down and is caught there.
 *
 * ── THE BASELINE IS AN ESTIMATE OF THE TIRE'S COLD PRESSURE, NOT THE COLD PRESSURE ──────────────────────────
 * D-ORC21.2 asks for severity "from the cold-pressure baseline per position". True cold pressure — the tire at
 * ambient temperature after ~3 hours parked — is not observable from these readings: they carry no tire or air
 * temperature and no parked duration, and a tire reads ~10% higher hot than cold. A baseline taken as the
 * MEAN would sit at a mix of hot and cold, and every cold morning would read "10% low". So the baseline tracks
 * the LOWER part of the tire's own healthy readings (a running TIRE_BASELINE_QUANTILE quantile): the cold end of
 * its normal day, which is the closest thing to cold pressure the data holds. Healthy means: above the dropout
 * floor and not itself low against the baseline — so a leak never drags its own yardstick down to meet it.
 * The step sizes bound how fast it may move; see TIRE_BASELINE_STEP_KPA.
 */
import type { OpsSeverity } from "../ops/playbookContract.js";

export const KPA_PER_PSI = 6.894757;
export const kpaToPsi = (kpa: number): number => kpa / KPA_PER_PSI;
const psi = (p: number) => p * KPA_PER_PSI;

/**
 * Below this a reading is a dropout (header). 20 psi: measured healthy readings never come near it (fresh fleet
 * p1 94 psi, 2026-12-01), every dropout measured read exactly 0, and a real tire at 20 psi is far below every
 * band, so a slow leak has long since opened an episode by the time it could get here. ESTIMATE the owner may tune.
 */
export const TIRE_DROPOUT_FLOOR_KPA = psi(20);
/**
 * This many dropout readings in a row, with no healthy one between, is a DEAD sensor: reported, never messaged.
 * Counted in READINGS, not hours, because a parked truck stops reporting: measured over 30 days (2026-11-03 to
 * 12-03), 863 dropout runs spanned six hours or more, and almost all of them were one to three zero readings at
 * shutdown followed by a quiet night, then a healthy reading in the morning. 36 readings is three hours of a sensor
 * answering 0 while the truck is reporting. ESTIMATE.
 */
export const TIRE_DEAD_SENSOR_READINGS = 36;
/** D-ORC21.2: an episode opens only on at least this many low readings… */
export const TIRE_LOW_CONFIRM_COUNT = 2;
/** …spanning at least this long, first to last; and ends on as many in-band readings over as long. */
export const TIRE_CONFIRM_SPAN_MS = 10 * 60_000;

/** The three bands, worst first (D-ORC21.2), each with its corrective action from ONE fixed table. */
export const TIRE_BANDS = ["do_not_move_call", "stop_safe_place", "check_next_stop"] as const;
export type TireBand = (typeof TIRE_BANDS)[number];

/**
 * How far below the position's baseline each band starts, as a fraction: 20% / 30% / 40%. ESTIMATES the owner
 * may tune (orchestrator-log 2026-12-04-ORC-T1-detector.md, open question T1-Q1). The reasoning they were drafted
 * from: ~10% is the hot/cold swing the baseline already sits under, so the first band starts past it; ~25% below
 * placard is the FMVSS 138 TPMS warning point, which our 30% clears with margin for the baseline being an estimate.
 */
export const TIRE_BAND_BELOW_BASELINE: Readonly<Record<TireBand, number>> = {
  do_not_move_call: 0.4,
  stop_safe_place: 0.3,
  check_next_stop: 0.2,
};
/** Below this, whatever the baseline says, the band is `do_not_move_call`. 80 psi, under every healthy tire measured (p1 94). ESTIMATE. */
export const TIRE_ABSOLUTE_FLOOR_KPA = psi(80);

/**
 * The corrective action, by band — the FIXED table D-ORC21.2 asks for. Never a roadside call on its own: the
 * worst band tells the driver to call the office, and a person decides what comes next.
 *
 * The two texted bands say "do not add air" (owner approved the wording 2026-12-07, orchestrator-log
 * 2026-12-07-ORC-T1-rulings-and-signals.md): a truck tire run at 80 % or less of its pressure counts as flat to the
 * tire makers (USTMA, *Care and Service of Truck and Bus Tires*) and to TMC RP 235A, and is demounted and inspected
 * before it is aired up, because a sidewall run low can fail when it is reinflated. Both texted bands are at or past
 * that line (a flat; 20 % or more below the truck's other tires), so neither may say "inflate".
 */
export const TIRE_ACTION: Readonly<Record<TireBand, string>> = {
  check_next_stop: "check and inflate it at your next stop",
  stop_safe_place: "stop at the nearest safe place, do not add air to this tire, and call the office",
  do_not_move_call: "do not move the truck, do not add air to this tire, and call the office",
};

/** The engine's severity for each band (D-ORC12: `critical` is the desk's `urgent`). */
export const TIRE_BAND_SEVERITY: Readonly<Record<TireBand, OpsSeverity>> = {
  check_next_stop: "normal",
  stop_safe_place: "high",
  do_not_move_call: "critical",
};

/** Rank for "worse than": 0 is the worst. */
export const tireBandRank = (b: TireBand): number => TIRE_BANDS.indexOf(b);

/**
 * The baseline: readings before this many healthy samples build a plain mean (one hour of five-minute polls), and
 * no band but the absolute floor is judged until it is ready — a yardstick made of three readings measures nothing.
 */
export const TIRE_BASELINE_BOOTSTRAP = 12;
/** The quantile the baseline tracks after bootstrap: the cold end of a healthy day (header). ESTIMATE. */
export const TIRE_BASELINE_QUANTILE = 0.8;
/**
 * The tracker's step: each healthy reading above the baseline lifts it STEP × q, each below lowers it STEP × (1 − q).
 * 0.25 kPa: at ~288 readings a day the baseline can rise at most ~2 psi a day and fall at most ~8 psi a day, and in
 * a normal day (a fifth of the readings below it) it stands still. A leak slower than the fall rate inside the 10%
 * band could be followed rather than caught; the replay measures whether that happens. ESTIMATE.
 */
export const TIRE_BASELINE_STEP_KPA = 0.05;

// ─── Positions in words ──────────────────────────────────────────────────────────────────────────────────

const POSITION_RE = /^axle([1-6])tirefromleft([1-4])$/;
/** Every position Samsara can name, in its own reading-id order (`axle1tirefromleft1` …). */
export const TIRE_POSITIONS: readonly string[] = Array.from({ length: 6 }, (_, a) => Array.from({ length: 4 }, (_, t) => `axle${a + 1}tirefromleft${t + 1}`)).flat();
/** The Readings API's id for a position. */
export const tireReadingId = (position: string): string => `${position}pressure`;
/** The position a reading id names, or null for any other reading. */
export function tirePositionOf(readingId: string): string | null {
  const p = readingId.endsWith("pressure") ? readingId.slice(0, -"pressure".length) : "";
  return POSITION_RE.test(p) ? p : null;
}

const AXLE_NAME = ["front steer", "front drive", "rear drive", "fourth", "fifth", "sixth"];

/**
 * A position in the words a driver uses: "left front steer tire", "left inner tire on the rear drive axle".
 * `tiresOnAxle` is how many positions this truck reports on that axle (2 = single tires, 4 = duals); the world
 * reader counts them from the truck's own positions, so a layout is never assumed.
 */
export function tirePositionName(position: string, tiresOnAxle: number): string {
  const m = POSITION_RE.exec(position);
  if (!m) return "tire";
  const axle = Number(m[1]);
  const fromLeft = Number(m[2]);
  const where = AXLE_NAME[axle - 1]!;
  if (tiresOnAxle <= 2) {
    const side = fromLeft === 1 ? "left" : "right";
    return axle === 1 ? `${side} ${where} tire` : `${side} tire on the ${where} axle`;
  }
  const side = fromLeft <= 2 ? "left" : "right";
  const ring = fromLeft === 1 || fromLeft === 4 ? "outer" : "inner";
  return `${side} ${ring} tire on the ${where} axle`;
}

// ─── Bands ────────────────────────────────────────────────────────────────────────────────────────────────

/** The band one healthy reading is in, or null when it is in band. A dropout has no band (header). */
export function tireBandOf(kpa: number, baselineKpa: number | null): TireBand | null {
  if (kpa < TIRE_DROPOUT_FLOOR_KPA) return null;
  if (kpa < TIRE_ABSOLUTE_FLOOR_KPA) return "do_not_move_call";
  if (baselineKpa === null || baselineKpa <= 0) return null;
  const below = (baselineKpa - kpa) / baselineKpa;
  return TIRE_BANDS.find((b) => below >= TIRE_BAND_BELOW_BASELINE[b]) ?? null;
}

export const isTireDropout = (kpa: number): boolean => kpa < TIRE_DROPOUT_FLOOR_KPA;

// ─── The fold ─────────────────────────────────────────────────────────────────────────────────────────────

/** One position's state between polls (`tire_pressure_baselines`, one row per truck × position). */
export interface TirePositionState {
  baselineKpa: number | null;
  /** Healthy readings the baseline has seen; below TIRE_BASELINE_BOOTSTRAP it is a mean and not judged against. */
  samples: number;
  lastKpa: number | null;
  lastAt: string | null;
  /** The newest reading above the dropout floor. */
  lastHealthyAt: string | null;
  /** The first reading of the current unbroken run of dropouts, and how many; null / 0 after a healthy reading. */
  dropoutSince: string | null;
  dropoutCount: number;
  /** The current run of low readings (dropouts neither break nor extend it). */
  lowSince: string | null;
  lowCount: number;
  lowMinKpa: number | null;
  /** While an episode is open: the current run of in-band readings that may end it. */
  okSince: string | null;
  okCount: number;
}

export const EMPTY_TIRE_STATE: TirePositionState = {
  baselineKpa: null,
  samples: 0,
  lastKpa: null,
  lastAt: null,
  lastHealthyAt: null,
  dropoutSince: null,
  dropoutCount: 0,
  lowSince: null,
  lowCount: 0,
  lowMinKpa: null,
  okSince: null,
  okCount: 0,
};

/** One low-pressure episode (`tire_pressure_episodes`). `id` is the row's, absent until it is written. */
export interface TireEpisode {
  id?: string;
  startedAt: string;
  lastLowAt: string;
  endedAt: string | null;
  minKpa: number;
  baselineKpa: number;
  /** The band of the newest low reading: what the driver should do NOW. */
  band: TireBand;
  lowCount: number;
}

export interface TireReading {
  kpa: number;
  at: string;
}

export interface TireFoldResult {
  state: TirePositionState;
  /**
   * Every episode the fold opened, changed or ended, oldest first, each with what happened to it — `opened` is a
   * row to insert, `changed` one to update (by `id`). At most one is still open, and it is the last. On the live
   * cadence a poll brings one reading per position, so this holds at most one; the replay folds days at a time.
   */
  episodes: Array<{ episode: TireEpisode; change: "opened" | "changed" }>;
  /** The episode still open after the fold, or null. */
  open: TireEpisode | null;
  /** Readings this fold skipped as dropouts — the replay's "dropouts seen". */
  dropouts: number;
}

function nextBaseline(s: TirePositionState, kpa: number): number {
  if (s.baselineKpa === null) return kpa;
  if (s.samples < TIRE_BASELINE_BOOTSTRAP) return s.baselineKpa + (kpa - s.baselineKpa) / (s.samples + 1);
  const up = kpa > s.baselineKpa;
  return s.baselineKpa + TIRE_BASELINE_STEP_KPA * (up ? TIRE_BASELINE_QUANTILE : -(1 - TIRE_BASELINE_QUANTILE));
}

const ms = (iso: string) => Date.parse(iso);
const judged = (s: TirePositionState): number | null => (s.samples >= TIRE_BASELINE_BOOTSTRAP ? s.baselineKpa : null);
const LOW_RESET = { lowSince: null, lowCount: 0, lowMinKpa: null, okSince: null, okCount: 0 } as const;

/**
 * Fold readings onto one position's state and its open episode (if any). Readings at or before `state.lastAt` are
 * already folded — `/readings/latest` answers the same reading on every poll until the sensor sends a new one —
 * and are skipped, so polling twice changes nothing. `state` and `open` are not mutated.
 */
export function foldTireReadings(state: TirePositionState, open: TireEpisode | null, readings: readonly TireReading[]): TireFoldResult {
  let s: TirePositionState = { ...state };
  let ep: TireEpisode | null = open && open.endedAt === null ? { ...open } : null;
  let epChange: "opened" | "changed" | null = null;
  const touched: TireFoldResult["episodes"] = [];
  let dropouts = 0;
  const sorted = [...readings].filter((r) => Number.isFinite(r.kpa) && Number.isFinite(ms(r.at))).sort((a, b) => ms(a.at) - ms(b.at));
  for (const r of sorted) {
    if (s.lastAt && ms(r.at) <= ms(s.lastAt)) continue;
    s.lastKpa = r.kpa;
    s.lastAt = r.at;
    if (isTireDropout(r.kpa)) {
      dropouts += 1;
      s.dropoutSince ??= r.at;
      s.dropoutCount += 1;
      continue;
    }
    s.dropoutSince = null;
    s.dropoutCount = 0;
    s.lastHealthyAt = r.at;
    const band = tireBandOf(r.kpa, judged(s));
    if (band) {
      s.lowSince ??= r.at;
      s.lowCount += 1;
      s.lowMinKpa = Math.min(s.lowMinKpa ?? r.kpa, r.kpa);
      s.okSince = null;
      s.okCount = 0;
      if (ep) {
        ep = { ...ep, lastLowAt: r.at, minKpa: Math.min(ep.minKpa, r.kpa), band, lowCount: ep.lowCount + 1 };
        epChange ??= "changed";
      } else if (s.lowCount >= TIRE_LOW_CONFIRM_COUNT && ms(r.at) - ms(s.lowSince) >= TIRE_CONFIRM_SPAN_MS) {
        ep = { startedAt: s.lowSince, lastLowAt: r.at, endedAt: null, minKpa: s.lowMinKpa, baselineKpa: judged(s) ?? r.kpa, band, lowCount: s.lowCount };
        epChange = "opened";
      }
      continue;
    }
    // In band: the only readings the baseline learns from (a low one would drag its own yardstick down).
    s.baselineKpa = nextBaseline(s, r.kpa);
    s.samples += 1;
    if (!ep) {
      s = { ...s, ...LOW_RESET };
      continue;
    }
    s.okSince ??= r.at;
    s.okCount += 1;
    if (s.okCount >= TIRE_LOW_CONFIRM_COUNT && ms(r.at) - ms(s.okSince) >= TIRE_CONFIRM_SPAN_MS) {
      // Back in band on two readings ten minutes apart: the episode ends, and a fresh run of lows may open another.
      touched.push({ episode: { ...ep, endedAt: r.at }, change: epChange ?? "changed" });
      ep = null;
      epChange = null;
      s = { ...s, ...LOW_RESET };
    }
  }
  if (ep && epChange) touched.push({ episode: ep, change: epChange });
  return { state: s, episodes: touched, open: ep, dropouts };
}

/** True when the position's newest TIRE_DEAD_SENSOR_READINGS readings, at least, were all dropouts. */
export function isDeadTireSensor(s: Pick<TirePositionState, "dropoutCount">): boolean {
  return s.dropoutCount >= TIRE_DEAD_SENSOR_READINGS;
}
