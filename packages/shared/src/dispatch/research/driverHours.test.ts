import { describe, expect, it } from "vitest";
import { HOS_CLOCK_FRESH_MS } from "../hours/hosTripPlan.js";
import { isUnknown } from "../unit.js";
import { driverHours, dutyPeriodsFrom, DRIVER_HOURS_UNIT, DUTY_PERIOD_DAYS, type DriverClockRow, type DriverHoursSeat } from "./driverHours.js";

const NOW = new Date("2026-12-11T15:00:00Z");
const H = 3_600_000;

const clock = (o: Partial<DriverClockRow> = {}): DriverClockRow => ({
  status: "driving", driveRemainingMs: 5 * H, shiftRemainingMs: 7 * H, cycleRemainingMs: 30 * H, breakRemainingMs: 3 * H,
  cycleTomorrowMs: 38 * H, cycleStartedAt: "2026-12-05T06:00:00Z", fetchedAt: new Date(NOW.getTime() - 60_000).toISOString(), ...o,
});

const seat = (driverId: string, o: Partial<DriverHoursSeat> = {}): DriverHoursSeat => ({
  driverId,
  clock: clock(),
  periods: { ok: true, rows: [{ status: "driving", startedAt: "2026-12-11T07:00:00Z", endedAt: null }, { status: "on_duty", startedAt: "2026-12-11T06:00:00Z", endedAt: "2026-12-11T07:00:00Z" }] },
  ...o,
});

const one = (s: DriverHoursSeat) => {
  const a = driverHours({ unitNumber: "501", seats: [s] }, NOW);
  if (isUnknown(a)) throw new Error(a.unknownWhy);
  return a[0]!;
};

describe("RES-3 driver_hours", () => {
  it("declares its key and version, and reads 8 days of periods (395.3(b)(2))", () => {
    expect(DRIVER_HOURS_UNIT).toEqual({ key: "driver_hours", version: 1 });
    expect(DUTY_PERIOD_DAYS).toBe(8);
    expect(dutyPeriodsFrom(NOW)).toBe("2026-12-03T15:00:00.000Z");
  });

  it("answers the hours model's facts for one driver: clocks, Samsara's tomorrow, periods oldest first", () => {
    const f = one(seat("d-1"));
    expect(f.driverId).toBe("d-1");
    expect(f.clock).toMatchObject({ dutyStatus: "driving", driveLeftMs: 5 * H, cycleLeftMs: 30 * H, cycleTomorrowMs: 38 * H });
    if (isUnknown(f.dutyPeriods)) throw new Error(f.dutyPeriods.unknownWhy);
    expect(f.dutyPeriods.map((p) => p.status)).toEqual(["on_duty", "driving"]);
  });

  it("keeps a team's two drivers apart (D-DSW67)", () => {
    const a = driverHours({ unitNumber: "501", seats: [seat("d-1"), seat("d-2", { clock: clock({ driveRemainingMs: 11 * H }) })] }, NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.map((d) => [d.driverId, !isUnknown(d.clock) && d.clock.driveLeftMs])).toEqual([["d-1", 5 * H], ["d-2", 11 * H]]);
  });

  it("is unknown as a whole only with no driver seated", () => {
    expect(driverHours({ unitNumber: "501", seats: [] }, NOW)).toEqual({ unknownWhy: "truck 501: no driver seated" });
  });

  it("a clock exactly at the freshness bound is used; a millisecond older is unknown", () => {
    const at = (age: number) => clock({ fetchedAt: new Date(NOW.getTime() - age).toISOString() });
    expect(isUnknown(one(seat("d-1", { clock: at(HOS_CLOCK_FRESH_MS) })).clock)).toBe(false);
    const stale = one(seat("d-1", { clock: at(HOS_CLOCK_FRESH_MS + 1) })).clock;
    expect(isUnknown(stale) && stale.unknownWhy).toMatch(/older than 15 minutes/);
  });

  it("no clock row, or an empty clock, is unknown; a missing tomorrow figure is not (O12)", () => {
    expect(isUnknown(one(seat("d-1", { clock: null })).clock)).toBe(true);
    expect(isUnknown(one(seat("d-1", { clock: clock({ breakRemainingMs: null }) })).clock)).toBe(true);
    const c = one(seat("d-1", { clock: clock({ cycleTomorrowMs: null, cycleStartedAt: null }) })).clock;
    expect(!isUnknown(c) && c.cycleTomorrowMs).toBeNull();
  });

  it("an empty period list is an answer, left to the model; a failed read is unknown", () => {
    expect(one(seat("d-1", { periods: { ok: true, rows: [] } })).dutyPeriods).toEqual([]);
    expect(isUnknown(one(seat("d-1", { periods: { ok: false, error: "timeout" } })).dutyPeriods)).toBe(true);
  });

  it("the log time zone is unknown until U63", () => {
    const z = one(seat("d-1")).logTimeZone;
    expect(isUnknown(z) && z.unknownWhy).toMatch(/U63/);
  });

  it("an unrecognised duty status is 'unknown', never guessed", () => {
    const c = one(seat("d-1", { clock: clock({ status: "weird" }) })).clock;
    expect(!isUnknown(c) && c.dutyStatus).toBe("unknown");
  });
});
