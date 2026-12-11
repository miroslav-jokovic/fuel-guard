import { describe, expect, expectTypeOf, it } from "vitest";
import { isUnknown, UNIT_KEY_PATTERN } from "../unit.js";
import { HOS_CLOCK_FRESH_MS, HOS_TRIP_PLAN_UNIT, type HosTripPlan, type HosTripPlanAnswer, type HosTripPlanInput } from "./hosTripPlan.js";

// The contract lands before the model (HOURS step 1): these pin the shape RULES' LOG-3/LOG-19 and RSCH's RES-3 code
// against. The model's rule-by-rule tests come with LOG-17 itself.

const input: HosTripPlanInput = {
  asOf: "2026-12-11T14:00:00Z",
  drivers: [
    {
      driverId: "drv-a",
      clock: {
        dutyStatus: "on_duty",
        driveLeftMs: 6 * 3_600_000,
        shiftLeftMs: 8 * 3_600_000,
        breakLeftMs: 3 * 3_600_000,
        cycleLeftMs: 30 * 3_600_000,
        cycleTomorrowMs: null,
        cycleStartedAt: null,
        fetchedAt: "2026-12-11T13:55:00Z",
      },
      dutyPeriods: [{ status: "off_duty", startedAt: "2026-12-10T22:00:00Z", endedAt: "2026-12-11T08:00:00Z" }],
      logTimeZone: { unknownWhy: "where a driver's log zone is read is U63" },
    },
  ],
  stops: [{ stopId: "s1", kind: "pickup", load: "candidate", window: { earliest: "2026-12-11T18:00:00Z", latest: "2026-12-11T20:00:00Z" }, legDriveMs: 3 * 3_600_000 }],
  stopTimes: { pickupMs: 122 * 60_000, deliveryMs: 121 * 60_000, basis: "M31 p75 2026-12-09" },
};

const plan: HosTripPlan = {
  stops: [
    { stopId: "s1", kind: "pickup", load: "candidate", arriveAt: "2026-12-11T17:00:00Z", workStartsAt: "2026-12-11T18:00:00Z", departAt: "2026-12-11T20:02:00Z", fit: "inside", lateByMs: 0, waitMs: 3_600_000, drivenBy: "drv-a" },
  ],
  pauses: [],
  reachesEveryStop: true,
  hoursLeftAfter: [{ driverId: "drv-a", driveLeftMs: 3 * 3_600_000, shiftLeftMs: 2 * 3_600_000, breakLeftMs: 0, cycleLeftMs: 21 * 3_600_000 }],
  cycleChecks: [],
  factsNotUsed: [{ driverId: "drv-a", fact: "cycle_tomorrow", why: "Samsara's figure for tomorrow is not stored yet (O12)" }],
  stopTimesBasis: input.stopTimes.basis,
};

describe("LOG-17 hos_trip_plan contract", () => {
  it("declares its unit key in the flow record's key shape, at version 1", () => {
    expect(HOS_TRIP_PLAN_UNIT).toEqual({ key: "hos_trip_plan", version: 1 });
    expect(UNIT_KEY_PATTERN.test(HOS_TRIP_PLAN_UNIT.key)).toBe(true);
  });

  it("holds §5.10's freshness limit at 15 minutes", () => {
    expect(HOS_CLOCK_FRESH_MS).toBe(900_000);
  });

  it("answers a plan or an unknown, and isUnknown tells them apart", () => {
    const known: HosTripPlanAnswer = plan;
    const unknown: HosTripPlanAnswer = { unknownWhy: "drv-a's clock is 22 minutes old" };
    expect(isUnknown(known)).toBe(false);
    expect(isUnknown(unknown)).toBe(true);
  });

  it("takes one driver or a team of two, never three", () => {
    expectTypeOf(input.drivers).toEqualTypeOf<HosTripPlanInput["drivers"]>();
    // @ts-expect-error a truck carries at most two drivers (§5.10's team row)
    const three: HosTripPlanInput["drivers"] = [input.drivers[0], input.drivers[0], input.drivers[0]];
    expect(three).toHaveLength(3);
  });
});
