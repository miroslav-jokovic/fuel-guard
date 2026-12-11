/**
 * LOG-17 `hos_trip_plan` — the hours model of DISPATCH-WORKERS-PLAN §5.10, written for the safety office's
 * signature (D-DSW67, Q-DSW26). Contract: `hosTripPlan.ts`. Cycle half: `hosCycle.ts`.
 *
 * ── HOW IT PLANS ───────────────────────────────────────────────────────────────────────────────────
 * It carries each driver's Samsara clocks forward from `asOf` through the trip, leg by leg and stop by stop,
 * driving as far as every limit allows and then stopping for what the limit needs: 30 minutes for the
 * break, 10 consecutive hours for the drive or the window, the next log midnight that returns hours for
 * the cycle. Driving first and resting when a limit says so gives the earliest arrival a legal plan can
 * reach on these rules, so a stop this plan reaches late, no other plan of the same rules reaches in time.
 *
 * ── WHERE IT IS STRICTER THAN THE RULE, ON PURPOSE (D-DSW67; the replay counts what it costs, U58) ───
 *  · Rest is 10 consecutive hours only — never the split of 395.1(g)(1)(ii), never the adverse-conditions
 *    two hours of 395.1(b)(1), never personal conveyance, never a 34-hour restart planned to make a load fit.
 *  · The minutes between the clock's reading and `asOf` (at most 15) are spent as driving, on every clock —
 *    unless the log shows the driver off duty through them, when they extend the rest the log holds.
 *  · Waiting for a window shorter than 10 hours is on duty: the window and the cycle run through it. A wait
 *    of 10 hours or more is a rest.
 *  · Work at a stop is the active driver's, on duty; the other driver of a team stays in the berth.
 *  · Hours a midnight returns are added at the end of the leg or wait that crosses it, never sooner.
 */
import { isUnknown, unknownAnswer, type UnitAnswer } from "../unit.js";
import {
  computedCycleTomorrow,
  cycleReturns,
  HOS_CYCLE_DAYS,
  HOS_CYCLE_LIMIT_MS,
  HOS_PLAN_HORIZON_MS,
  periodSpans,
  restartEndInLog,
  type CycleReturn,
} from "./hosCycle.js";
import {
  HOS_CLOCK_FRESH_MS,
  type HosCycleCheck,
  type HosDriverFacts,
  type HosFactNotUsed,
  type HosPlannedPause,
  type HosRuleRef,
  type HosStopPlan,
  type HosTripPlan,
  type HosTripPlanInput,
} from "./hosTripPlan.js";

const HOUR_MS = 3_600_000;

/** 395.3(a)(3)(i): 11 hours of driving between two rests. */
export const HOS_DRIVE_MS = 11 * HOUR_MS;
/** 395.3(a)(2): the 14-hour window after coming on duty. */
export const HOS_WINDOW_MS = 14 * HOUR_MS;
/** 395.3(a)(3)(ii): 8 hours of driving before a 30-minute interruption is needed. */
export const HOS_BREAK_AFTER_MS = 8 * HOUR_MS;
export const HOS_BREAK_MS = 30 * 60_000;
/** 395.3(a)(1): 10 consecutive hours off; for a team, in the berth (395.1(g)(1)(i)). */
export const HOS_REST_MS = 10 * HOUR_MS;
/**
 * How far LOG-17's cycle figure for tomorrow may sit from Samsara's before the answer is unknown (E48).
 * Both are read at the same instant, so they differ only by the clock's own rounding; 15 minutes is the
 * freshness bound reused, not a measured figure — the U63 replay measures the real spread and this is
 * set from it (HOURS' status file, question to MAIN).
 */
export const HOS_CYCLE_AGREE_MS = 15 * 60_000;

interface Driver {
  id: string;
  drive: number;
  shift: number;
  brk: number;
  cycle: number;
  /** Consecutive off-duty time up to now: a rest or a break completes when it is long enough. */
  rested: number;
  returns: CycleReturn[];
}

type Need = { readyIn: number; kind: "rest" | "break"; rule: HosRuleRef };

const iso = (ms: number): string => new Date(ms).toISOString();
const canDrive = (d: Driver): boolean => d.drive > 0 && d.shift > 0 && d.brk > 0 && d.cycle > 0;

/** Off duty (or in the berth) for `dt`: the window still runs; a long enough stretch completes a break or a rest. */
function offDuty(d: Driver, dt: number): void {
  d.rested += dt;
  d.shift -= dt;
  if (d.rested >= HOS_BREAK_MS) d.brk = HOS_BREAK_AFTER_MS;
  if (d.rested >= HOS_REST_MS) {
    d.drive = HOS_DRIVE_MS;
    d.shift = HOS_WINDOW_MS;
  }
}

/** On duty for `dt`; driving spends the drive and break clocks too. 30 minutes on duty not driving is the break (395.3(a)(3)(ii)). */
function onDuty(d: Driver, dt: number, driving: boolean): void {
  d.rested = 0;
  d.shift -= dt;
  d.cycle -= dt;
  if (driving) {
    d.drive -= dt;
    d.brk -= dt;
  } else if (dt >= HOS_BREAK_MS) d.brk = HOS_BREAK_AFTER_MS;
}

/** Adds the hours every log midnight in (from, to] returns, capped at the limit. */
function crossMidnights(d: Driver, from: number, to: number): void {
  for (const r of d.returns) if (r.at > from && r.at <= to) d.cycle = Math.min(HOS_CYCLE_LIMIT_MS, d.cycle + r.returnsMs);
}

/** What this driver needs before driving again, and how long until it is done. */
function need(d: Driver, t: number): Need {
  if (d.cycle <= 0) {
    const next = d.returns.find((r) => r.at > t && r.returnsMs > 0);
    return { readyIn: next ? next.at - t : Infinity, kind: "rest", rule: "395.3(b)(2)" };
  }
  if (d.shift <= 0) return { readyIn: Math.max(0, HOS_REST_MS - d.rested), kind: "rest", rule: "395.3(a)(2)" };
  if (d.drive <= 0) return { readyIn: Math.max(0, HOS_REST_MS - d.rested), kind: "rest", rule: "395.3(a)(3)(i)" };
  return { readyIn: Math.max(0, HOS_BREAK_MS - d.rested), kind: "break", rule: "395.3(a)(3)(ii)" };
}

/** Facts → a driver ready to plan, or why the answer is unknown (§5.10's last row). */
function driverOf(f: HosDriverFacts, asOf: number, notUsed: HosFactNotUsed[], checks: HosCycleCheck[]): Driver | string {
  if (isUnknown(f.clock)) return `${f.driverId}: no hours clock (${f.clock.unknownWhy})`;
  if (isUnknown(f.dutyPeriods)) return `${f.driverId}: duty periods not read (${f.dutyPeriods.unknownWhy})`;
  if (isUnknown(f.logTimeZone)) return `${f.driverId}: the log day cannot be placed (${f.logTimeZone.unknownWhy})`;
  const c = f.clock;
  const fetched = Date.parse(c.fetchedAt);
  if (!Number.isFinite(fetched)) return `${f.driverId}: the clock has no reading time`;
  const age = asOf - fetched;
  if (age > HOS_CLOCK_FRESH_MS) return `${f.driverId}: the clock is ${Math.round(age / 60_000)} minutes old`;
  const spans = periodSpans(f.dutyPeriods, asOf);
  if (!spans.some((s) => s.end > asOf - HOS_CYCLE_DAYS * 24 * HOUR_MS)) return `${f.driverId}: no duty periods in the last eight days`;
  const zone = f.logTimeZone;
  const cycleStart = c.cycleStartedAt !== null ? Date.parse(c.cycleStartedAt) : restartEndInLog(spans);
  if (c.cycleStartedAt === null) {
    notUsed.push({ driverId: f.driverId, fact: "cycle_started_at", why: cycleStart === null ? "Samsara's restart time is not stored and the log holds no 34-hour restart" : "Samsara's restart time is not stored; the log's own restart was used" });
  }
  let fromFetch: CycleReturn[];
  let returns: CycleReturn[];
  try {
    fromFetch = cycleReturns(spans, zone, fetched, cycleStart);
    returns = cycleReturns(spans, zone, asOf, cycleStart);
  } catch {
    return `${f.driverId}: the log's time zone "${zone}" is not a zone`;
  }
  if (c.cycleTomorrowMs === null) {
    notUsed.push({ driverId: f.driverId, fact: "cycle_tomorrow", why: "Samsara's figure for tomorrow is not stored yet (O12)" });
  } else {
    const computed = computedCycleTomorrow(c.cycleLeftMs, fromFetch);
    if (Math.abs(computed - c.cycleTomorrowMs) > HOS_CYCLE_AGREE_MS) {
      return `${f.driverId}: the cycle for tomorrow is ${Math.round(computed / 60_000)} min by the log and ${Math.round(c.cycleTomorrowMs / 60_000)} by Samsara`;
    }
    checks.push({ driverId: f.driverId, computedTomorrowMs: computed, samsaraTomorrowMs: c.cycleTomorrowMs });
  }
  const d: Driver = { id: f.driverId, drive: c.driveLeftMs, shift: c.shiftLeftMs, brk: c.breakLeftMs, cycle: c.cycleLeftMs, rested: 0, returns };
  // A driver resting now finishes the rest the log already holds, not a fresh ten hours: the off run that is
  // still open at `asOf` counts (§5.10, "past ones count as the log recorded them").
  const resting = offRunAt(spans, asOf);
  const spent = Math.max(0, age);
  if (resting > 0 && OFF_STATUSES.has(c.dutyStatus)) {
    d.rested = Math.max(0, resting - spent);
    offDuty(d, spent);
  } else if (spent > 0) onDuty(d, spent, true);
  return d;
}

const OFF_STATUSES: ReadonlySet<string> = new Set(["off_duty", "sleeper", "personal_conveyance"]);

/** The off-duty run still open at `asOf`: its length, or 0 when the newest period is not off duty or is closed. */
function offRunAt(spans: ReturnType<typeof periodSpans>, asOf: number): number {
  let start = asOf;
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i];
    if (!s || s.end !== start || !OFF_STATUSES.has(s.status)) break;
    start = s.start;
  }
  return asOf - start;
}

/** LOG-17. Pure: everything it uses is in `input` (D-DSW16). */
export function planHosTrip(input: HosTripPlanInput): UnitAnswer<HosTripPlan> {
  const asOf = Date.parse(input.asOf);
  if (!Number.isFinite(asOf)) return unknownAnswer("the plan has no valid start time");
  if (input.stops.length === 0) return unknownAnswer("the trip has no stops");
  if (input.stops.some((s) => !(s.legDriveMs >= 0))) return unknownAnswer("a leg has no drive time (LOG-4)");
  const notUsed: HosFactNotUsed[] = [];
  const checks: HosCycleCheck[] = [];
  const drivers: Driver[] = [];
  for (const f of input.drivers) {
    const d = driverOf(f, asOf, notUsed, checks);
    if (typeof d === "string") return unknownAnswer(d);
    drivers.push(d);
  }

  let t = asOf;
  let active = 0;
  // `drivers` has one or two entries and `active` always indexes one of them; the throw is unreachable and
  // only satisfies the index check.
  const at = (i: number): Driver => {
    const d = drivers[i];
    if (!d) throw new Error(`planHosTrip(): no driver ${i}`);
    return d;
  };
  const pauses: HosPlannedPause[] = [];
  const stops: HosStopPlan[] = [];
  const end = asOf + HOS_PLAN_HORIZON_MS;
  const pass = (dt: number, activeMode: "drive" | "work" | "off"): void => {
    drivers.forEach((d, i) => {
      if (i === active && activeMode !== "off") onDuty(d, dt, activeMode === "drive");
      else offDuty(d, dt);
      crossMidnights(d, t, t + dt);
    });
    t += dt;
  };

  for (const stop of input.stops) {
    let leg = stop.legDriveMs;
    while (leg > 0) {
      if (!canDrive(at(active))) {
        const other = drivers.findIndex((d, i) => i !== active && canDrive(d));
        if (other >= 0) active = other;
        else {
          let first = 0;
          let n = need(at(0), t);
          drivers.forEach((d, i) => {
            const m = need(d, t);
            if (m.readyIn < n.readyIn) [first, n] = [i, m];
          });
          if (t + n.readyIn > end) return unknownAnswer("the trip runs past the seven days the log can answer for");
          const startsAt = t - (n.rule !== "395.3(b)(2)" ? at(first).rested : 0);
          pass(n.readyIn, "off");
          pauses.push({ kind: n.kind, driverId: at(first).id, startsAt: iso(startsAt), endsAt: iso(t), rule: n.rule, beforeStopId: stop.stopId });
          active = first;
          continue;
        }
      }
      const d = at(active);
      const chunk = Math.min(leg, d.drive, d.shift, d.brk, d.cycle);
      pass(chunk, "drive");
      leg -= chunk;
      if (t > end) return unknownAnswer("the trip runs past the seven days the log can answer for");
    }

    const arriveAt = t;
    const drivenBy = at(active).id;
    const earliest = stop.window ? Date.parse(stop.window.earliest) : NaN;
    const latest = stop.window ? Date.parse(stop.window.latest) : NaN;
    if (stop.window && !(Number.isFinite(earliest) && Number.isFinite(latest) && latest >= earliest)) {
      return unknownAnswer(`stop ${stop.stopId}: its window cannot be read`);
    }
    const waitMs = stop.window && t < earliest ? earliest - t : 0;
    if (waitMs > 0) pass(waitMs, waitMs >= HOS_REST_MS ? "off" : "work");
    const workStartsAt = t;
    pass(stop.kind === "pickup" ? input.stopTimes.pickupMs : input.stopTimes.deliveryMs, "work");
    const lateByMs = stop.window && workStartsAt > latest ? workStartsAt - latest : 0;
    stops.push({
      stopId: stop.stopId,
      kind: stop.kind,
      load: stop.load,
      arriveAt: iso(arriveAt),
      workStartsAt: iso(workStartsAt),
      departAt: iso(t),
      fit: stop.window === null ? "no_window" : lateByMs > 0 ? "late" : "inside",
      lateByMs,
      waitMs,
      drivenBy,
    });
  }

  return {
    stops,
    pauses,
    reachesEveryStop: stops.every((s) => s.load !== "candidate" || s.fit !== "late"),
    hoursLeftAfter: drivers.map((d) => ({ driverId: d.id, driveLeftMs: Math.max(0, d.drive), shiftLeftMs: Math.max(0, d.shift), breakLeftMs: Math.max(0, d.brk), cycleLeftMs: Math.max(0, d.cycle) })),
    cycleChecks: checks,
    factsNotUsed: notUsed,
    stopTimesBasis: input.stopTimes.basis,
  };
}
