import { describe, expect, it } from "vitest";
import { isUnknown } from "../unit.js";
import type { HosDriverFacts, HosTripPlan, HosTripPlanInput, HosTripStop } from "./hosTripPlan.js";
import { HOS_CYCLE_AGREE_MS, planHosTrip } from "./planHosTrip.js";

// Every driver, id and time here is written by hand. The zone is America/Chicago (CST, UTC−6, in December).
const H = 3_600_000;
const M = 60_000;
const AS_OF = Date.parse("2026-12-11T14:00:00Z"); // 08:00 CST
const iso = (ms: number) => new Date(ms).toISOString();

/** A driver who has just come off a full rest: every clock full, the rest still open in the log. */
function driver(over: Partial<HosDriverFacts["clock"] & object> = {}, id = "drv-a", periods?: HosDriverFacts["dutyPeriods"]): HosDriverFacts {
  return {
    driverId: id,
    clock: {
      dutyStatus: "off_duty",
      driveLeftMs: 11 * H,
      shiftLeftMs: 14 * H,
      breakLeftMs: 8 * H,
      cycleLeftMs: 70 * H,
      cycleTomorrowMs: null,
      cycleStartedAt: null,
      fetchedAt: iso(AS_OF),
      ...over,
    },
    dutyPeriods: periods ?? [{ status: "off_duty", startedAt: iso(AS_OF - 10 * H), endedAt: null }],
    logTimeZone: "America/Chicago",
  };
}

const leg = (ms: number, extra: Partial<HosTripStop> = {}): HosTripStop => ({ stopId: extra.stopId ?? "s1", kind: "delivery", load: "candidate", window: null, legDriveMs: ms, ...extra });

function plan(stops: HosTripStop[], drivers: HosTripPlanInput["drivers"] = [driver()], pickupMs = 2 * H, deliveryMs = 2 * H): HosTripPlan {
  const a = planHosTrip({ asOf: iso(AS_OF), drivers, stops, stopTimes: { pickupMs, deliveryMs, basis: "test" } });
  if (isUnknown(a)) throw new Error(`expected a plan, got unknown: ${a.unknownWhy}`);
  return a;
}
const arrive = (p: HosTripPlan, i = 0) => Date.parse(p.stops[i]!.arriveAt) - AS_OF;
const why = (input: Partial<HosTripPlanInput>) => {
  const a = planHosTrip({ asOf: iso(AS_OF), drivers: [driver()], stops: [leg(H)], stopTimes: { pickupMs: H, deliveryMs: H, basis: "t" }, ...input });
  return isUnknown(a) ? a.unknownWhy : null;
};

describe("395.3(a)(3)(ii) — 30 minutes after 8 hours of driving", () => {
  it("8 hours of driving reach the stop with no break; one minute more needs the break first", () => {
    expect(plan([leg(8 * H)]).pauses).toEqual([]);
    const p = plan([leg(8 * H + M)]);
    expect(p.pauses).toMatchObject([{ kind: "break", rule: "395.3(a)(3)(ii)" }]);
    expect(arrive(p)).toBe(8 * H + 30 * M + M);
  });

  it("30 minutes on duty at a stop is the interruption; 29 minutes is not", () => {
    const stops = [leg(7 * H, { stopId: "p", kind: "pickup" }), leg(2 * H, { stopId: "d" })];
    expect(plan(stops, [driver()], 30 * M).pauses).toEqual([]);
    expect(plan(stops, [driver()], 29 * M).pauses).toMatchObject([{ kind: "break", beforeStopId: "d" }]);
  });
});

describe("395.3(a)(3)(i) — 11 hours of driving between rests", () => {
  it("11 hours of driving arrive after one break; a minute more needs a 10-hour rest", () => {
    const p11 = plan([leg(11 * H)]);
    expect(p11.pauses.map((x) => x.kind)).toEqual(["break"]);
    expect(arrive(p11)).toBe(11 * H + 30 * M);
    const p = plan([leg(11 * H + M)]);
    expect(p.pauses.map((x) => [x.kind, x.rule])).toEqual([["break", "395.3(a)(3)(ii)"], ["rest", "395.3(a)(3)(i)"]]);
    expect(arrive(p)).toBe(11 * H + 30 * M + 10 * H + M);
  });
});

describe("395.3(a)(2) — no driving after the 14th hour", () => {
  it("a 5-hour window reaches a 5-hour leg; a minute more waits out a 10-hour rest", () => {
    const d = () => [driver({ dutyStatus: "on_duty", shiftLeftMs: 5 * H }, "drv-a", [{ status: "on_duty", startedAt: iso(AS_OF - 9 * H), endedAt: null }])] as HosTripPlanInput["drivers"];
    expect(plan([leg(5 * H)], d()).pauses).toEqual([]);
    const p = plan([leg(5 * H + M)], d());
    expect(p.pauses).toMatchObject([{ kind: "rest", rule: "395.3(a)(2)" }]);
    expect(arrive(p)).toBe(5 * H + 10 * H + M);
  });

  it("a wait under 10 hours runs the window; a wait of 10 hours is a rest that resets it", () => {
    const at = (h: number) => ({ earliest: iso(AS_OF + h), latest: iso(AS_OF + h + H) });
    const stops = (wait: number) => [leg(H, { stopId: "p", kind: "pickup", window: at(H + wait) }), leg(4 * H, { stopId: "d" })];
    // 1 h driving + wait + 2 h work + 4 h driving: with a 9 h 59 m wait the window (14 h) runs out on the last leg.
    expect(plan(stops(9 * H + 59 * M)).pauses.some((x) => x.rule === "395.3(a)(2)")).toBe(true);
    expect(plan(stops(10 * H)).pauses).toEqual([]);
  });
});

describe("windows", () => {
  it("early waits and is inside; starting exactly at the close is inside; a minute after is late by that minute", () => {
    const w = (closeAfter: number) => ({ earliest: iso(AS_OF + 2 * H), latest: iso(AS_OF + closeAfter) });
    const early = plan([leg(H, { window: w(3 * H) })]).stops[0]!;
    expect([early.fit, early.waitMs, Date.parse(early.workStartsAt) - AS_OF]).toEqual(["inside", H, 2 * H]);
    expect(plan([leg(3 * H, { window: w(3 * H) })]).stops[0]).toMatchObject({ fit: "inside", lateByMs: 0 });
    expect(plan([leg(3 * H + M, { window: w(3 * H) })]).stops[0]).toMatchObject({ fit: "late", lateByMs: M });
  });

  it("only a candidate stop decides reachesEveryStop", () => {
    const late = { earliest: iso(AS_OF), latest: iso(AS_OF) };
    expect(plan([leg(H, { stopId: "c", load: "current", window: late }), leg(H, { stopId: "x" })]).reachesEveryStop).toBe(true);
    expect(plan([leg(H, { window: late })]).reachesEveryStop).toBe(false);
  });
});

describe("395.3(b)(2) — 70 hours in 8 days, hours returned at the log's midnights", () => {
  // asOf is Fri 12-11 08:00 CST. The next midnight (12-12 00:00 CST) returns the day leaving the eight: 12-04.
  const cst = (d: string, h: number) => iso(Date.parse(`${d}T00:00:00Z`) + (h + 6) * H);
  const log = [
    { status: "on_duty" as const, startedAt: cst("2026-12-04", 10), endedAt: cst("2026-12-04", 15) },
    { status: "off_duty" as const, startedAt: iso(AS_OF - 10 * H), endedAt: null },
  ];

  it("2 hours of cycle reach a 2-hour leg; a 3-hour leg waits for the midnight that returns 12-04's 5 hours", () => {
    expect(plan([leg(2 * H)], [driver({ cycleLeftMs: 2 * H }, "drv-a", log)]).pauses).toEqual([]);
    const p = plan([leg(3 * H)], [driver({ cycleLeftMs: 2 * H }, "drv-a", log)]);
    expect(p.pauses).toMatchObject([{ kind: "rest", rule: "395.3(b)(2)", endsAt: cst("2026-12-12", 0) }]);
    expect(p.stops[0]!.arriveAt).toBe(cst("2026-12-12", 1));
    expect(p.hoursLeftAfter[0]!.cycleLeftMs).toBe(4 * H - 2 * H); // 0 + 5 returned − 1 driven − 2 at the stop
  });

  it("hours worked before the last restart return nothing", () => {
    const a = planHosTrip({ asOf: iso(AS_OF), drivers: [driver({ cycleLeftMs: 2 * H, cycleStartedAt: cst("2026-12-05", 0) }, "drv-a", log)], stops: [leg(3 * H)], stopTimes: { pickupMs: H, deliveryMs: H, basis: "t" } });
    expect(isUnknown(a) && a.unknownWhy).toMatch(/seven days/);
  });

  it("agrees with Samsara's tomorrow within HOS_CYCLE_AGREE_MS, and is unknown a minute past it", () => {
    const tomorrow = 2 * H + 5 * H;
    expect(plan([leg(H)], [driver({ cycleLeftMs: 2 * H, cycleTomorrowMs: tomorrow + HOS_CYCLE_AGREE_MS }, "drv-a", log)]).cycleChecks).toEqual([
      { driverId: "drv-a", computedTomorrowMs: tomorrow, samsaraTomorrowMs: tomorrow + HOS_CYCLE_AGREE_MS },
    ]);
    expect(why({ drivers: [driver({ cycleLeftMs: 2 * H, cycleTomorrowMs: tomorrow + HOS_CYCLE_AGREE_MS + M }, "drv-a", log)] })).toMatch(/cycle for tomorrow/);
  });

  it("names Samsara's figures it did not have", () => {
    expect(plan([leg(H)]).factsNotUsed.map((f) => f.fact).sort()).toEqual(["cycle_started_at", "cycle_tomorrow"]);
  });
});

describe("395.1(g)(1)(i) — a team, each driver on their own clocks", () => {
  it("16 hours drive straight through by swapping at each driver's eighth hour; a minute more takes one break", () => {
    const team = () => [driver({}, "drv-a"), driver({}, "drv-b")] as HosTripPlanInput["drivers"];
    const p = plan([leg(16 * H)], team());
    expect([arrive(p), p.pauses, p.stops[0]!.drivenBy]).toEqual([16 * H, [], "drv-b"]);
    const q = plan([leg(16 * H + M)], team());
    expect(q.pauses).toMatchObject([{ kind: "break", driverId: "drv-b" }]);
    expect(arrive(q)).toBe(16 * H + 30 * M + M);
  });
});

describe("the clocks as the log left them", () => {
  it("a driver 9 hours into a rest finishes it in one more hour, the rest starting where the log has it", () => {
    const resting = driver({ dutyStatus: "sleeper", driveLeftMs: 0, shiftLeftMs: 0 }, "drv-a", [{ status: "sleeper", startedAt: iso(AS_OF - 9 * H), endedAt: null }]);
    const p = plan([leg(H)], [resting]);
    expect(p.pauses).toMatchObject([{ kind: "rest", startsAt: iso(AS_OF - 9 * H), endsAt: iso(AS_OF + H) }]);
    expect(arrive(p)).toBe(2 * H);
  });

  it("the minutes since a driving driver's clock was read are spent as driving", () => {
    const d = driver({ dutyStatus: "driving", fetchedAt: iso(AS_OF - 10 * M) }, "drv-a", [{ status: "driving", startedAt: iso(AS_OF - H), endedAt: null }]);
    expect(plan([leg(8 * H - 10 * M)], [d]).pauses).toEqual([]);
    expect(plan([leg(8 * H - 9 * M)], [d]).pauses).toMatchObject([{ kind: "break" }]);
  });
});

describe("§5.10's last row — a fact it does not have makes the answer unknown", () => {
  it("a clock 15 minutes old is used; one a minute older is not", () => {
    expect(why({ drivers: [driver({ dutyStatus: "driving", fetchedAt: iso(AS_OF - 15 * M) })] })).toBeNull();
    expect(why({ drivers: [driver({ fetchedAt: iso(AS_OF - 16 * M) })] })).toMatch(/16 minutes old/);
  });

  it("no clock, no duty periods in eight days, an unplaced log day, a zone that is not one", () => {
    expect(why({ drivers: [{ ...driver(), clock: { unknownWhy: "no Samsara driver" } }] })).toMatch(/no hours clock/);
    expect(why({ drivers: [driver({}, "drv-a", [{ status: "off_duty", startedAt: iso(AS_OF - 9 * 24 * H), endedAt: iso(AS_OF - 8 * 24 * H - M) }])] })).toMatch(/eight days/);
    expect(why({ drivers: [{ ...driver(), logTimeZone: { unknownWhy: "U63" } }] })).toMatch(/cannot be placed/);
    expect(why({ drivers: [{ ...driver(), logTimeZone: "Mars/Olympus" }] })).toMatch(/not a zone/);
  });

  it("no stops, or a leg without its drive time", () => {
    expect(why({ stops: [] })).toMatch(/no stops/);
    expect(why({ stops: [leg(Number.NaN)] })).toMatch(/drive time/);
  });
});
