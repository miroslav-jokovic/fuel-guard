import { describe, expect, it } from "vitest";
import { BOARD_HOS_STALE_MS } from "../../dispatchBoard.js";
import { isUnknown } from "../unit.js";
import { driverHours, dutyHistoryFrom, DRIVER_HOURS_UNIT, DUTY_HISTORY_DAYS, type DriverClock, type DriverHoursSeat } from "./driverHours.js";

const NOW = new Date("2026-12-11T15:00:00Z");
const H = 3_600_000;

const clock = (o: Partial<DriverClock> = {}): DriverClock => ({
  status: "driving", driveRemainingMs: 5 * H, shiftRemainingMs: 7 * H, cycleRemainingMs: 30 * H, breakRemainingMs: 3 * H,
  fetchedAt: new Date(NOW.getTime() - 60_000).toISOString(), cycleTomorrowMs: 38 * H, cycleStartedAt: "2026-12-05T06:00:00Z", ...o,
});

const seat = (driverId: string, o: Partial<DriverHoursSeat> = {}): DriverHoursSeat => ({
  driverId,
  clock: clock(),
  periods: [{ status: "on_duty", startedAt: "2026-12-11T06:00:00Z", endedAt: "2026-12-11T07:00:00Z" }, { status: "driving", startedAt: "2026-12-11T07:00:00Z", endedAt: null }],
  ...o,
});

describe("RES-3 driver_hours", () => {
  it("declares its key and version, and the 8-day window of the 70-hour rule", () => {
    expect(DRIVER_HOURS_UNIT).toEqual({ key: "driver_hours", version: 1 });
    expect(DUTY_HISTORY_DAYS).toBe(8);
    expect(dutyHistoryFrom(NOW)).toBe("2026-12-03T15:00:00.000Z");
  });

  it("answers a solo driver's four clocks, Samsara's figure for tomorrow and the periods", () => {
    const a = driverHours({ unitNumber: "501", seats: [seat("d-1")] }, NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.drivers).toHaveLength(1);
    expect(a.drivers[0]).toMatchObject({ driverId: "d-1", driveLeftMs: 5 * H, cycleLeftMs: 30 * H, cycleTomorrowMs: 38 * H });
    expect(a.drivers[0]!.periods).toHaveLength(2);
  });

  it("keeps a team's two drivers apart — never one sum (D-DSW67)", () => {
    const a = driverHours({ unitNumber: "501", seats: [seat("d-1"), seat("d-2", { clock: clock({ driveRemainingMs: 11 * H }) })] }, NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.drivers.map((d) => [d.driverId, d.driveLeftMs])).toEqual([["d-1", 5 * H], ["d-2", 11 * H]]);
  });

  it("is unknown with no driver seated", () => {
    expect(driverHours({ unitNumber: "501", seats: [] }, NOW)).toEqual({ unknownWhy: "truck 501: no driver seated" });
  });

  it("is unknown for a team when one seat has no clock", () => {
    const a = driverHours({ unitNumber: "501", seats: [seat("d-1"), seat("d-2", { clock: null })] }, NOW);
    expect(isUnknown(a) && a.unknownWhy).toBe("driver d-2: no HOS clock on file");
  });

  it("a clock exactly at the 15-minute bound is current; one millisecond older is unknown", () => {
    const at = (age: number) => clock({ fetchedAt: new Date(NOW.getTime() - age).toISOString() });
    expect(isUnknown(driverHours({ unitNumber: "501", seats: [seat("d-1", { clock: at(BOARD_HOS_STALE_MS) })] }, NOW))).toBe(false);
    const stale = driverHours({ unitNumber: "501", seats: [seat("d-1", { clock: at(BOARD_HOS_STALE_MS + 1) })] }, NOW);
    expect(isUnknown(stale) && stale.unknownWhy).toMatch(/older than 15 minutes/);
  });

  it("is unknown with no duty periods in the last eight days", () => {
    const a = driverHours({ unitNumber: "501", seats: [seat("d-1", { periods: [] })] }, NOW);
    expect(isUnknown(a) && a.unknownWhy).toMatch(/no duty periods in the last 8 days/);
  });

  it("a period that ended exactly at the window's start is outside it; one that ended a millisecond later is inside", () => {
    const from = Date.parse(dutyHistoryFrom(NOW));
    const ended = (t: number) => [{ status: "off_duty", startedAt: "2026-12-01T00:00:00Z", endedAt: new Date(t).toISOString() }];
    expect(isUnknown(driverHours({ unitNumber: "501", seats: [seat("d-1", { periods: ended(from) })] }, NOW))).toBe(true);
    expect(isUnknown(driverHours({ unitNumber: "501", seats: [seat("d-1", { periods: ended(from + 1) })] }, NOW))).toBe(false);
  });

  it("a period still open at the window's start counts", () => {
    const open = [{ status: "off_duty", startedAt: "2026-11-30T00:00:00Z", endedAt: null }];
    expect(isUnknown(driverHours({ unitNumber: "501", seats: [seat("d-1", { periods: open })] }, NOW))).toBe(false);
  });
});
