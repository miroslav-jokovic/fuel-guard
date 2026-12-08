/**
 * Trailer air facts (ORC-T1, trailers first): what a trailer's ATIS lamp, its 7-way voltage and its GPS speed say
 * about how much air its tires lose, derived per trailer per day and judged over a rolling 14 days. Pure: no clock,
 * no I/O. The collector feeds it Samsara's `/readings/history` (`atisLamp`, `trailerVoltage`, `gpsSpeed`).
 *
 * Every rule below is a measurement from `docs/plans/architecture/orchestrator-log/2026-12-06-ORC-T1-trailer-tire-data.md`
 * (30 days, 123 lamp trailers, 3.6 M voltage readings), and §8 of it corrects §3:
 *
 * 1. **The lamp speaks only on tractor power.** 99.6 % of "on" readings have ≥ 11 V on the trailer; a trailer
 *    parked alone reads "off" because the lamp circuit is dead. So a lamp reading counts only while powered.
 * 2. **When the lamp comes on decides what it means.** Starting ≤ 5 min after the voltage rises (a tractor plugged
 *    in), it is the ATIS putting back what leaked while parked — the HOOK-UP REFILL, the leak meter. Later and
 *    moving, it is air flowing now (ON-ROAD). Later and standing, PARKED. An episode under a minute is a BLIP
 *    (70 % of all episodes, median 6 s): counted, never judged.
 * 3. **A refill is measured only when it FINISHES on power** (§8). An episode the unhook cut short is a lower
 *    bound, never a length: five trailers light at almost every hook-up and go dark only at the unhook, and
 *    counting those as refills invented "six nightly leakers" in §3. So every episode records how it ended —
 *    `finished` (off while the voltage stays up), `unhooked` (power gone at, or before, the off), `open`.
 *
 * The verdict carries two independent facts, because one trailer can show both (537632: 29 finished refills,
 * median 67 min, and 122 cut short):
 *   · `leak` — enough finished hook-up refills, and their median long enough: a measured leak, in minutes.
 *   · `refillNeverFinishes` — most lit hook-ups cut short by the unhook: a lamp/valve/wiring fault or a leak the
 *     ATIS cannot keep up with; the data cannot tell which, so the wording must not claim a measured leak.
 * Both are maintenance facts, never a driver text (study §6). The thresholds are the study's recommendation to
 * Q-T1, pending the owner's word; they are named here so the replay and the shop can read them.
 */
import { lastDaysStart, shiftDay, type CalendarDay } from "../calendarDay.js";

/** Voltage at or above which the trailer is on tractor power (7-way: 13.9 V plugged in, ~0 V alone). */
export const TRAILER_POWERED_VOLTS = 11;
/** A voltage reading stands for at most this long (Samsara writes one every ~10 min while nothing changes). */
export const TRAILER_VOLT_STALE_MS = 15 * 60_000;
/** A lamp episode starting this soon after a power-on is that hook-up's refill. */
export const TRAILER_HOOKUP_WINDOW_MS = 5 * 60_000;
/** …and one reported up to this long BEFORE the voltage reading that showed the power-on still is (clock skew). */
export const TRAILER_HOOKUP_LEAD_MS = 60_000;
/** Under this, a lamp episode is a blip: one reading, not a refill. */
export const TRAILER_BLIP_MS = 60_000;
/** Moving: GPS speed above this (m/s — Samsara's `gpsSpeed` unit; 5 m/s ≈ 11 mph). */
export const TRAILER_MOVING_MPS = 5;
/** A speed reading counts for the moment it is nearest to, within this. */
export const TRAILER_SPEED_NEAR_MS = 5 * 60_000;
/** A refill "finished" when the power is still on this long after the lamp went off (not the unhook switching both). */
export const TRAILER_FINISH_HOLD_MS = 5 * 60_000;
/** An on-road episode at least this long is a leak happening now (study §6, the one lamp signal about now). */
export const TRAILER_ON_ROAD_MIN_MS = 3 * 60_000;

/** The verdict's window, in days. */
export const TRAILER_AIR_WINDOW_DAYS = 14;
/** Q-T1 (recommended, pending): a leak needs at least this many finished hook-up refills in the window… */
export const TRAILER_LEAK_MIN_FINISHED = 5;
/** …with a median of at least this many minutes (normal top-ups finish in 0–7). */
export const TRAILER_LEAK_MEDIAN_MIN = 15;
/** Q-T1 (recommended, pending): "refill never finishes" needs at least this many lit hook-ups in the window… */
export const TRAILER_NEVER_FINISHES_MIN_LIT = 10;
/** …and at least this share of them cut short by the unhook. */
export const TRAILER_NEVER_FINISHES_SHARE = 0.8;

export interface LampReading {
  at: number;
  on: boolean;
}
export interface VoltReading {
  at: number;
  volts: number;
}
export interface SpeedReading {
  at: number;
  mps: number;
}

export type LampEpisodeClass = "hookup" | "on_road" | "parked" | "unpowered" | "blip";
export type LampEpisodeEnd = "finished" | "unhooked" | "open";

export interface LampEpisode {
  start: number;
  /** The first "off" reading; null while still on at the end of the data. */
  end: number | null;
  cls: LampEpisodeClass;
  ended: LampEpisodeEnd;
  /** Minutes on, to the end or (open) to the end of the data — a lower bound unless `finished`. */
  minutes: number;
  /** For a `hookup` episode, the power-on it refills after; null otherwise. */
  powerOn: number | null;
}

/** One trailer's facts for one day: the row the collector stores. */
export interface TrailerAirDay {
  /** Minutes the trailer had tractor power inside the day. */
  poweredMinutes: number;
  /** Power-on moments inside the day. */
  hookups: number;
  /** …of which a lamp episode was the refill (rule 2). */
  litHookups: number;
  /** Minutes of each hook-up refill that FINISHED on power, ascending — the leak meter (rule 3). */
  refillsFinishedMin: number[];
  /** Hook-up refills the unhook cut short (their length is unknown, only that it outlasted the connection). */
  refillsUnhooked: number;
  /** Hook-up refills still on when the data ends. */
  refillsOpen: number;
  /** Lamp minutes of episodes that started while moving, not at a hook-up. */
  onRoadMinutes: number;
  /** On-road episodes of at least TRAILER_ON_ROAD_MIN_MS. */
  onRoadEpisodes: number;
  /** Lamp minutes of episodes that started powered and standing, not at a hook-up. */
  parkedMinutes: number;
  /** Episodes under a minute. */
  blips: number;
  /** "On" readings while unpowered — the lamp circuit should be dead; counted as a data fact, never judged. */
  lampOnUnpowered: number;
  lampReadings: number;
  voltReadings: number;
  speedReadings: number;
}

export interface TrailerAirDayInput {
  dayStart: number;
  dayEnd: number;
  /** The end of the data read (≥ dayEnd for a closed day, or now): an episode still on here is `open`. */
  readEnd: number;
  /** Ascending, from before dayStart (the lead-in that tells the state at midnight) to readEnd. */
  lamp: readonly LampReading[];
  volts: readonly VoltReading[];
  /** Only needed for trailers whose lamp lit; empty otherwise. */
  speeds: readonly SpeedReading[];
}

/** Index of the last element with `at` ≤ t, or -1. */
function lastAtOrBefore<T extends { at: number }>(xs: readonly T[], t: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]!.at <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Powered at t: the latest voltage reading at or before t, no older than TRAILER_VOLT_STALE_MS, is ≥ 11 V. */
export function poweredAt(volts: readonly VoltReading[], t: number): boolean {
  const i = lastAtOrBefore(volts, t);
  if (i < 0) return false;
  const r = volts[i]!;
  return t - r.at <= TRAILER_VOLT_STALE_MS && r.volts >= TRAILER_POWERED_VOLTS;
}

/** Power-on moments: a reading ≥ 11 V right after one below it. */
export function powerOns(volts: readonly VoltReading[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < volts.length; i++) {
    if (volts[i - 1]!.volts < TRAILER_POWERED_VOLTS && volts[i]!.volts >= TRAILER_POWERED_VOLTS) out.push(volts[i]!.at);
  }
  return out;
}

function movingAt(speeds: readonly SpeedReading[], t: number): boolean {
  const i = lastAtOrBefore(speeds, t);
  let best: SpeedReading | null = null;
  for (const c of [speeds[i], speeds[i + 1]]) {
    if (c && Math.abs(c.at - t) <= TRAILER_SPEED_NEAR_MS && (!best || Math.abs(c.at - t) < Math.abs(best.at - t))) best = c;
  }
  return best !== null && best.mps > TRAILER_MOVING_MPS;
}

/** Raw lamp episodes: the first "on" to the first "off" after it (no merging — a gap is a new episode). */
export function lampEpisodes(input: Pick<TrailerAirDayInput, "lamp" | "volts" | "speeds" | "readEnd">): LampEpisode[] {
  const ons = powerOns(input.volts).map((at) => ({ at }));
  const out: LampEpisode[] = [];
  let start: number | null = null;
  const close = (s: number, end: number | null) => {
    const stop = end ?? input.readEnd;
    const minutes = (stop - s) / 60_000;
    const onIdx = lastAtOrBefore(ons, s + TRAILER_HOOKUP_LEAD_MS);
    const powerOn = onIdx >= 0 ? ons[onIdx]!.at : null;
    const cls: LampEpisodeClass =
      end !== null && end - s < TRAILER_BLIP_MS
        ? "blip"
        : powerOn !== null && s - powerOn <= TRAILER_HOOKUP_WINDOW_MS
          ? "hookup"
          : !poweredAt(input.volts, s)
            ? "unpowered"
            : movingAt(input.speeds, s)
              ? "on_road"
              : "parked";
    const ended: LampEpisodeEnd =
      end === null ? "open" : poweredAt(input.volts, end + TRAILER_BLIP_MS) && poweredAt(input.volts, end + TRAILER_FINISH_HOLD_MS) ? "finished" : "unhooked";
    out.push({ start: s, end, cls, ended, minutes, powerOn: cls === "hookup" ? powerOn : null });
  };
  for (const r of input.lamp) {
    if (r.on) {
      if (start === null) start = r.at;
    } else if (start !== null) {
      close(start, r.at);
      start = null;
    }
  }
  if (start !== null) close(start, null);
  return out;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** One trailer-day's facts. Episodes and hook-ups belong to the day they START in. */
export function deriveTrailerAirDay(input: TrailerAirDayInput): TrailerAirDay {
  const inDay = (t: number) => t >= input.dayStart && t < input.dayEnd;
  const episodes = lampEpisodes(input).filter((e) => inDay(e.start));
  const dayOns = powerOns(input.volts).filter(inDay);
  const hookupEps = episodes.filter((e) => e.cls === "hookup");

  let poweredMs = 0;
  for (let i = 0; i < input.volts.length; i++) {
    const r = input.volts[i]!;
    if (r.volts < TRAILER_POWERED_VOLTS) continue;
    const next = input.volts[i + 1]?.at ?? input.readEnd;
    const from = Math.max(r.at, input.dayStart);
    const to = Math.min(next, r.at + TRAILER_VOLT_STALE_MS, input.dayEnd);
    if (to > from) poweredMs += to - from;
  }

  const sumMin = (cls: LampEpisodeClass) => round1(episodes.filter((e) => e.cls === cls).reduce((t, e) => t + e.minutes, 0));
  return {
    poweredMinutes: Math.round(poweredMs / 60_000),
    hookups: dayOns.length,
    // A hook-up is lit once, however many episodes follow its power-on (a flicker is two).
    litHookups: new Set(hookupEps.map((e) => e.powerOn)).size,
    refillsFinishedMin: hookupEps
      .filter((e) => e.ended === "finished")
      .map((e) => round1(e.minutes))
      .sort((a, b) => a - b),
    refillsUnhooked: hookupEps.filter((e) => e.ended === "unhooked").length,
    refillsOpen: hookupEps.filter((e) => e.ended === "open").length,
    onRoadMinutes: sumMin("on_road"),
    onRoadEpisodes: episodes.filter((e) => e.cls === "on_road" && e.minutes * 60_000 >= TRAILER_ON_ROAD_MIN_MS).length,
    parkedMinutes: sumMin("parked"),
    blips: episodes.filter((e) => e.cls === "blip").length,
    lampOnUnpowered: input.lamp.filter((r) => r.on && inDay(r.at) && !poweredAt(input.volts, r.at)).length,
    lampReadings: input.lamp.filter((r) => inDay(r.at)).length,
    voltReadings: input.volts.filter((r) => inDay(r.at)).length,
    speedReadings: input.speeds.filter((r) => inDay(r.at)).length,
  };
}

export interface TrailerAirVerdict {
  days: number;
  hookups: number;
  litHookups: number;
  refillsFinished: number;
  /** Median / p90 minutes of the finished hook-up refills; null with none. */
  refillMedianMin: number | null;
  refillP90Min: number | null;
  /** Median of the finished refills in the window's first and second half — the trend; null when a half has none. */
  refillMedianFirstHalfMin: number | null;
  refillMedianSecondHalfMin: number | null;
  refillsUnhooked: number;
  /** Unhooked / (finished + unhooked); null with neither. */
  unhookedShare: number | null;
  onRoadEpisodes: number;
  /** A measured leak (header). */
  leak: boolean;
  /** Lit at almost every hook-up and dark only at the unhook (header). */
  refillNeverFinishes: boolean;
}

function quantile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.floor(p * (sorted.length - 1))]!;
}

/** The rolling verdict over a trailer's days, oldest first (at most TRAILER_AIR_WINDOW_DAYS are read). */
export function trailerAirVerdict(daysOldestFirst: readonly TrailerAirDay[]): TrailerAirVerdict {
  const days = daysOldestFirst.slice(-TRAILER_AIR_WINDOW_DAYS);
  const half = Math.floor(days.length / 2);
  const finished = (ds: readonly TrailerAirDay[]) => ds.flatMap((d) => d.refillsFinishedMin).sort((a, b) => a - b);
  const all = finished(days);
  const sum = (f: (d: TrailerAirDay) => number) => days.reduce((t, d) => t + f(d), 0);
  const unhooked = sum((d) => d.refillsUnhooked);
  const litHookups = sum((d) => d.litHookups);
  const median = quantile(all, 0.5);
  return {
    days: days.length,
    hookups: sum((d) => d.hookups),
    litHookups,
    refillsFinished: all.length,
    refillMedianMin: median,
    refillP90Min: quantile(all, 0.9),
    refillMedianFirstHalfMin: quantile(finished(days.slice(0, half)), 0.5),
    refillMedianSecondHalfMin: quantile(finished(days.slice(half)), 0.5),
    refillsUnhooked: unhooked,
    unhookedShare: all.length + unhooked > 0 ? unhooked / (all.length + unhooked) : null,
    onRoadEpisodes: sum((d) => d.onRoadEpisodes),
    leak: all.length >= TRAILER_LEAK_MIN_FINISHED && median !== null && median >= TRAILER_LEAK_MEDIAN_MIN,
    refillNeverFinishes:
      litHookups >= TRAILER_NEVER_FINISHES_MIN_LIT && all.length + unhooked > 0 && unhooked / (all.length + unhooked) >= TRAILER_NEVER_FINISHES_SHARE,
  };
}

/** One stored day of one trailer (`trailer_air_days`), keyed by its org-zone calendar day. */
export interface TrailerAirDayRow {
  day: CalendarDay;
  facts: TrailerAirDay;
}

/**
 * Where a trailer stands on `asOfDay`, and since when. The verdict is over the 14 CALENDAR days ending on `asOfDay`:
 * a row exists only on a day the lamp reported, so `trailerAirVerdict`'s "last 14 rows" would judge a trailer that
 * rarely reports on weeks-old refills. The rows are cut to the calendar window here, and the verdict then reads all
 * of them.
 *
 * `leakSince` / `refillNeverFinishesSince` are the first day of the unbroken run of days, ending on `asOfDay`, on
 * each of which that verdict was true (each day judged over its own 14-day window); null when it is false on
 * `asOfDay`. This is the shop hand-off's key (`tireHandoff.ts`): it stays the same while the trailer stays bad, so a
 * person's close stands, and a trailer that clears and goes bad again gets a new one. It depends on every row back to
 * the run's start, so the caller passes them all — `trailer_air_days` keeps every row (0731 has no retention).
 */
export interface TrailerAirStanding {
  trailerId: string;
  asOfDay: CalendarDay;
  verdict: TrailerAirVerdict;
  leakSince: CalendarDay | null;
  refillNeverFinishesSince: CalendarDay | null;
}

const windowRows = (rows: readonly TrailerAirDayRow[], to: CalendarDay): TrailerAirDay[] => {
  const from = lastDaysStart(to, TRAILER_AIR_WINDOW_DAYS);
  return rows.filter((r) => r.day >= from && r.day <= to).map((r) => r.facts);
};

/** The trailer's standing on `asOfDay` (above). `rows` = every stored day of this one trailer, any order. */
export function trailerAirStanding(trailerId: string, rows: readonly TrailerAirDayRow[], asOfDay: CalendarDay): TrailerAirStanding {
  const sorted = [...rows].filter((r) => r.day <= asOfDay).sort((a, b) => (a.day < b.day ? -1 : 1));
  const verdict = trailerAirVerdict(windowRows(sorted, asOfDay));
  const since = (pick: (v: TrailerAirVerdict) => boolean): CalendarDay | null => {
    if (!pick(verdict) || sorted.length === 0) return null;
    const first = sorted[0]!.day;
    let start = asOfDay;
    for (let d = shiftDay(asOfDay, -1); d >= first; d = shiftDay(d, -1)) {
      if (!pick(trailerAirVerdict(windowRows(sorted, d)))) break;
      start = d;
    }
    return start;
  };
  return { trailerId, asOfDay, verdict, leakSince: since((v) => v.leak), refillNeverFinishesSince: since((v) => v.refillNeverFinishes) };
}
