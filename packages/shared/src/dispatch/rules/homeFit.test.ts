import { describe, expect, it } from "vitest";
import { boardMiles, BOARD_PLANNING_MPH, BOARD_RESET_MS } from "../../dispatchBoard.js";
import type { HosStopPlan, HosTripPlan } from "../hours/hosTripPlan.js";
import type { DriverHome } from "../research/driverHome.js";
import { isUnknown, unknownAnswer, type UnitAnswer } from "../unit.js";
import { homeFit, type HomeFit, type HomeFitInput } from "./homeFit.js";

// Planted: points on one meridian, made-up ids and cities.
const H = 3_600_000;
const DEPART = "2027-03-10T12:00:00.000Z";
const LAST = { lat: 35, lng: -90 };
const HOME = { city: "Planted", state: "ZZ", lat: 36, lng: -90 };
const driveHomeMs = Math.round(((boardMiles(LAST, [HOME]) as number) / BOARD_PLANNING_MPH) * H);

const stop = (departAt: string): HosStopPlan => ({
  stopId: "d",
  kind: "delivery",
  load: "candidate",
  arriveAt: departAt,
  workStartsAt: departAt,
  departAt,
  fit: "inside",
  lateByMs: 0,
  waitMs: 0,
  drivenBy: "d1",
});

const plan = (driveLeftMs = 8 * H, shiftLeftMs = 10 * H): HosTripPlan => ({
  stops: [stop(DEPART)],
  pauses: [],
  reachesEveryStop: true,
  hoursLeftAfter: [{ driverId: "d1", driveLeftMs, shiftLeftMs, breakLeftMs: 8 * H, cycleLeftMs: 40 * H }],
  cycleChecks: [],
  factsNotUsed: [],
  stopTimesBasis: "planted",
});

const home = (timeOff: DriverHome["timeOff"] = null): DriverHome => ({ driverId: "d1", home: HOME, timeOff });

const input = (over: Partial<HomeFitInput> = {}): HomeFitInput => ({
  loadId: "L1",
  homes: { drivers: [home()] },
  plan: plan(),
  lastStop: LAST,
  ...over,
});

const known = (a: UnitAnswer<HomeFit>): HomeFit => {
  if (isUnknown(a)) throw new Error(a.unknownWhy);
  return a;
};
const at = (ms: number) => new Date(Date.parse(DEPART) + ms).toISOString();

describe("LOG-6 home_fit", () => {
  it("measures the drive home on the board's basis from the last stop, from the last departure", () => {
    const f = known(homeFit(input()));
    expect(f.freeAt).toBe(DEPART);
    expect(f.drivers[0]).toMatchObject({ milesHome: boardMiles(LAST, [HOME]), timeHomeMs: driveHomeMs, restAdded: false, homeBy: at(driveHomeMs) });
  });

  it("adds the board's 10-hour rest when the drive home is longer than the hours left — boundary on each side", () => {
    expect(known(homeFit(input({ plan: plan(driveHomeMs) }))).drivers[0]?.restAdded).toBe(false);
    const short = known(homeFit(input({ plan: plan(driveHomeMs - 1) }))).drivers[0];
    expect(short).toMatchObject({ restAdded: true, timeHomeMs: driveHomeMs + BOARD_RESET_MS });
    expect(known(homeFit(input({ plan: plan(10 * H, driveHomeMs - 1) }))).drivers[0]?.restAdded).toBe(true);
  });

  it("time off: home exactly when it starts is intact; a millisecond later is not", () => {
    const exact = known(homeFit(input({ homes: { drivers: [home({ startsAt: at(driveHomeMs), returnsAt: at(100 * H) })] } }))).drivers[0];
    expect(exact?.timeOff).toMatchObject({ intact: true, spareMs: 0 });
    const late = known(homeFit(input({ homes: { drivers: [home({ startsAt: at(driveHomeMs - 1), returnsAt: at(100 * H) })] } }))).drivers[0];
    expect(late?.timeOff).toMatchObject({ intact: false, spareMs: -1 });
  });

  it("a load that ends after time off began breaks it", () => {
    const f = known(homeFit(input({ homes: { drivers: [home({ startsAt: at(-H), returnsAt: at(100 * H) })] } })));
    expect(f.drivers[0]?.timeOff?.intact).toBe(false);
  });

  it("no time off booked is an answer, not an unknown", () => {
    expect(known(homeFit(input())).drivers[0]?.timeOff).toBeNull();
  });

  it.each([
    ["the homes are unknown", { homes: unknownAnswer("no home city on file") }, /home unknown/],
    ["the plan is unknown", { plan: unknownAnswer("clock stale") }, /hours plan unknown/],
    ["the last stop has no coordinates", { lastStop: { lat: null, lng: -90 } }, /no coordinates/],
    ["the plan has no hours left for a driver", { homes: { drivers: [{ ...home(), driverId: "d2" }] } }, /d2/],
  ])("unknown when %s", (_name, over, why) => {
    const a = homeFit(input(over as Partial<HomeFitInput>));
    expect(isUnknown(a) && a.unknownWhy).toMatch(why);
  });
});
