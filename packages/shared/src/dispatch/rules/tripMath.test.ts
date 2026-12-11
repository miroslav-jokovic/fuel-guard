import { describe, expect, it } from "vitest";
import { boardMiles, BOARD_PLANNING_MPH } from "../../dispatchBoard.js";
import { isUnknown, unknownAnswer, type UnitAnswer } from "../unit.js";
import { tripMath, type TripMath, type TripMathInput, type TripStop } from "./tripMath.js";

// Planted points along one meridian: a degree of latitude, about 69 straight-line miles.
const pt = (lat: number) => ({ lat, lng: -90 });
const stop = (stopId: string, kind: TripStop["kind"], lat: number | null): TripStop => ({ stopId, kind, lat, lng: lat == null ? null : -90 });

const base = (over: Partial<TripMathInput> = {}): TripMathInput => ({
  truckUnitNumber: "T1",
  loadId: "L1",
  freePlace: pt(30),
  stops: [stop("p", "pickup", 31), stop("d1", "delivery", 33), stop("d2", "delivery", 34)],
  ...over,
});

const known = (a: UnitAnswer<TripMath>): TripMath => {
  if (isUnknown(a)) throw new Error(a.unknownWhy);
  return a;
};

describe("LOG-4 on 360's own estimate (the board's basis, D-DB4)", () => {
  it("measures each leg exactly as the board does, and splits empty from loaded", () => {
    const t = known(tripMath(base()));
    expect(t.basis).toBe("estimate");
    expect(t.legs.map((l) => [l.toStopId, l.kind])).toEqual([["p", "empty"], ["d1", "loaded"], ["d2", "loaded"]]);
    expect(t.legs[0]?.miles).toBe(boardMiles(pt(30), [pt(31)]));
    expect(t.emptyMiles).toBe(boardMiles(pt(30), [pt(31)]));
    expect(t.loadedMiles).toBeCloseTo(boardMiles(pt(31), [pt(33), pt(34)]) as number, 9);
  });

  it("drive time is miles at the board's planning speed, summed over the legs", () => {
    const t = known(tripMath(base()));
    const leg0 = t.legs[0];
    expect(leg0?.driveMs).toBe(Math.round(((leg0?.miles ?? 0) / BOARD_PLANNING_MPH) * 3_600_000));
    expect(t.driveMs).toBe(t.legs.reduce((n, l) => n + l.driveMs, 0));
  });

  it("a truck already at the pickup has zero empty miles", () => {
    expect(known(tripMath(base({ freePlace: pt(31) }))).emptyMiles).toBe(0);
  });

  it("is unknown, with the reason, when the free place is unknown or has no coordinates", () => {
    const a = tripMath(base({ freePlace: unknownAnswer("no position") }));
    expect(isUnknown(a) && a.unknownWhy).toMatch(/free place is unknown \(no position\)/);
    expect(isUnknown(tripMath(base({ freePlace: { lat: null, lng: -90 } })))).toBe(true);
  });

  it("is unknown when any stop has no coordinates — a partial sum would read as the whole distance", () => {
    const a = tripMath(base({ stops: [stop("p", "pickup", 31), stop("d1", "delivery", null)] }));
    expect(isUnknown(a) && a.unknownWhy).toMatch(/stop d1 has no coordinates/);
  });
});

describe("LOG-4 on routed figures (RES-14)", () => {
  const routed = [{ miles: 80, driveMs: 5_000_000 }, { miles: 150, driveMs: 9_000_000 }, { miles: 70, driveMs: 4_000_000 }];

  it("takes each routed leg as given and never mixes in the estimate", () => {
    const t = known(tripMath(base({ routed, freePlace: unknownAnswer("not needed when routed") })));
    expect(t).toMatchObject({ basis: "routed", emptyMiles: 80, loadedMiles: 220, driveMs: 18_000_000 });
  });

  it("one failed leg makes the routed answer unknown, naming the leg", () => {
    const a = tripMath(base({ routed: [routed[0]!, unknownAnswer("routing timed out"), routed[2]!] }));
    expect(isUnknown(a) && a.unknownWhy).toMatch(/routing failed for the leg to stop d1 \(routing timed out\)/);
  });

  it("a leg count that does not match the stops is unknown", () => {
    expect(isUnknown(tripMath(base({ routed: routed.slice(0, 2) })))).toBe(true);
  });

  it("a negative routed figure is not a distance", () => {
    expect(isUnknown(tripMath(base({ routed: [routed[0]!, { miles: -1, driveMs: 1 }, routed[2]!] })))).toBe(true);
  });
});

describe("LOG-4 the shape of a trip", () => {
  it.each([
    ["no stops", []],
    ["first stop a delivery", [stop("d", "delivery", 31), stop("d2", "delivery", 32)]],
    ["last stop a pickup", [stop("p", "pickup", 31), stop("p2", "pickup", 32)]],
  ])("%s is unknown", (_name, stops) => {
    expect(isUnknown(tripMath(base({ stops: stops as TripStop[] })))).toBe(true);
  });

  it("a one-pickup, one-delivery load has one empty and one loaded leg", () => {
    const t = known(tripMath(base({ stops: [stop("p", "pickup", 31), stop("d", "delivery", 32)] })));
    expect(t.legs.map((l) => l.kind)).toEqual(["empty", "loaded"]);
  });
});
