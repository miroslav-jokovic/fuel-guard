/**
 * LOG-17's cycle half: the 70-hour, 8-day rule of 49 CFR 395.3(b)(2), which the fleet runs (D-FP2,
 * `smartFueling/solver.ts`), worked from the driver's own log (DISPATCH-WORKERS-PLAN §5.10, D-DSW67).
 *
 * Samsara gives today's cycle time left. What the plan needs beyond today is when hours come back: at each
 * midnight of the driver's log, the on-duty time of the day leaving the eight returns. That day is in the
 * past for every midnight up to seven days ahead, so it is read from the stored duty periods (M28) — never
 * estimated — and a trip that would need a later midnight is beyond what the model reads (`HOS_PLAN_HORIZON_MS`).
 *
 * Pure (D-DSW16): the zone math is `Intl` through `calendarDay.ts`, which reads no clock.
 */
import type { HosStatus } from "../../hos.js";
import { wallClockInZone, wallClockToUtc } from "../../calendarDay.js";
import type { HosDutyPeriod } from "./hosTripPlan.js";

const HOUR_MS = 3_600_000;
/** 395.3(b)(2): 70 hours on duty in any 8 consecutive days. */
export const HOS_CYCLE_LIMIT_MS = 70 * HOUR_MS;
export const HOS_CYCLE_DAYS = 8;
/** 395.3(c)(2): an 8-day period may end with 34 or more consecutive hours off duty. */
export const HOS_RESTART_MS = 34 * HOUR_MS;
/**
 * The furthest ahead a plan may reach. A midnight more than seven days out returns a day that is not in the
 * log yet, only in the plan; §5.10 reads returned hours from the log, so the model stops there and answers
 * unknown rather than counting its own guesses back as hours.
 */
export const HOS_PLAN_HORIZON_MS = 7 * 24 * HOUR_MS;

/**
 * The statuses whose time counts toward the cycle (395.2: driving and on duty not driving; a yard move is
 * on duty). Personal conveyance is off duty. `unknown` counts as zero here on purpose: these totals are
 * hours that COME BACK, so counting an unknown period as on duty would hand back hours nobody proved — the
 * loose direction (D-DSW67). Note `hos.ts`' `hosDutyKind` puts yard moves and personal conveyance in
 * `excluded`: that is the idling meaning, not the hours one, and is not reused here.
 */
const ON_DUTY: ReadonlySet<HosStatus> = new Set<HosStatus>(["driving", "on_duty", "yard_move"]);
const OFF_DUTY: ReadonlySet<HosStatus> = new Set<HosStatus>(["off_duty", "sleeper", "personal_conveyance"]);

interface Span {
  start: number;
  end: number;
  status: HosStatus;
}

/** Duty periods as millisecond spans, an open one closed at `asOf` (nothing after `asOf` is in the log). */
export function periodSpans(periods: readonly HosDutyPeriod[], asOf: number): Span[] {
  return periods
    .map((p) => ({ start: Date.parse(p.startedAt), end: p.endedAt === null ? asOf : Math.min(Date.parse(p.endedAt), asOf), status: p.status }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.start - b.start);
}

/** On-duty time inside [from, to). */
export function onDutyWithin(spans: readonly Span[], from: number, to: number): number {
  let ms = 0;
  for (const s of spans) {
    if (!ON_DUTY.has(s.status)) continue;
    const a = Math.max(s.start, from);
    const b = Math.min(s.end, to);
    if (b > a) ms += b - a;
  }
  return ms;
}

/**
 * The end of the newest run of 34 or more consecutive hours off duty in the log, or null. Runs are joined
 * only where one period ends exactly as the next starts: a gap in the log is not proved to be off duty.
 */
export function restartEndInLog(spans: readonly Span[]): number | null {
  let found: number | null = null;
  let runStart: number | null = null;
  let runEnd = 0;
  for (const s of spans) {
    if (!OFF_DUTY.has(s.status)) {
      runStart = null;
      continue;
    }
    if (runStart === null || s.start !== runEnd) runStart = s.start;
    runEnd = s.end;
    if (runEnd - runStart >= HOS_RESTART_MS) found = runEnd;
  }
  return found;
}

/** The first instant of the log day `offset` days from the one holding `t`, in `zone`. */
export function logDayStart(t: number, zone: string, offset = 0): number {
  const wc = wallClockInZone(new Date(t), zone);
  return wallClockToUtc({ year: wc.year, month: wc.month, day: wc.day + offset, hour: 0, minute: 0, second: 0 }, zone);
}

/** One midnight of the driver's log and the on-duty time that comes back at it. */
export interface CycleReturn {
  at: number;
  returnsMs: number;
}

/**
 * Every log midnight after `from` up to `from + HOS_PLAN_HORIZON_MS`, each with the hours it returns: the
 * on-duty time of the day that leaves the eight. Time before `cycleStart` (the last restart) returns
 * nothing — the restart already gave it back, and counting it again would double it.
 */
export function cycleReturns(spans: readonly Span[], zone: string, from: number, cycleStart: number | null): CycleReturn[] {
  const out: CycleReturn[] = [];
  for (let k = 1; ; k++) {
    const at = logDayStart(from, zone, k);
    if (at > from + HOS_PLAN_HORIZON_MS) break;
    let dayFrom = logDayStart(at, zone, -HOS_CYCLE_DAYS);
    const dayTo = logDayStart(at, zone, -(HOS_CYCLE_DAYS - 1));
    if (cycleStart !== null) dayFrom = Math.max(dayFrom, cycleStart);
    out.push({ at, returnsMs: dayTo > dayFrom ? onDutyWithin(spans, dayFrom, dayTo) : 0 });
  }
  return out;
}

/**
 * LOG-17's own figure for the cycle time at the start of tomorrow, the one Samsara also sends
 * (`cycle_tomorrow_ms`, E48): today's time left at the clock's reading, plus what the next midnight returns,
 * capped at the limit. It assumes no more duty today — the same assumption a figure for "tomorrow" read
 * mid-day has to make.
 */
export function computedCycleTomorrow(cycleLeftMs: number, returns: readonly CycleReturn[]): number {
  const next = returns[0];
  return Math.min(HOS_CYCLE_LIMIT_MS, cycleLeftMs + (next ? next.returnsMs : 0));
}
