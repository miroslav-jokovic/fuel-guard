import { describe, expect, it } from "vitest";
import {
  activeSwaps,
  encodingFromFlat,
  excessOverTruck,
  findSwaps,
  inheritEncodings,
  isHotWheel,
  relativeToTruck,
  relativeTrend,
  TIRE_LEAK_MIN_REL_DAYS,
  slopePrior,
  strongerSource,
  TIRE_ABSOLUTE_FLAT_READINGS,
  TIRE_BOOTSTRAP_SLOPE,
  TIRE_SWAP_HOLD_MS,
  type TireFramePoint,
  type TruckEncoding,
} from "./tireFrame.js";

const pt = (correctedKpa: number, tempC: number, at: string): TireFramePoint => ({ correctedKpa, tempC, at });
const A = "axle3tirefromleft1";
const B = "axle3tirefromleft3";
const C = "axle1tirefromleft1";

describe("slopePrior — derived from the truck, then the fleet, never a constant once anything is learned", () => {
  it("the truck's own learned slopes first", () => expect(slopePrior([2, null, 2.4], [1, 1, 1])).toBe(2.2));
  it("the fleet when the truck has none", () => expect(slopePrior([null], [2, 3, 4])).toBe(3));
  it("the bootstrap only before anything in the fleet has learned", () => expect(slopePrior([], [null])).toBe(TIRE_BOOTSTRAP_SLOPE));
});

describe("findSwaps — two positions trade pressure AND temperature at one instant (F7)", () => {
  const t1 = "2026-11-20T10:00:00.000Z";
  const t2 = "2026-11-20T10:05:00.000Z";
  it("finds a left-outer ↔ right-inner trade", () => {
    const prev = new Map([[A, pt(690, 30, t1)], [B, pt(620, 22, t1)], [C, pt(740, 18, t1)]]);
    const now = new Map([[A, pt(621, 22, t2)], [B, pt(689, 31, t2)], [C, pt(741, 18, t2)]]);
    expect(findSwaps(prev, now)).toEqual([[A, B]]);
  });
  it("two tires pumped up together are not a swap", () => {
    const prev = new Map([[A, pt(600, 20, t1)], [B, pt(610, 20, t1)]]);
    const now = new Map([[A, pt(700, 20, t2)], [B, pt(705, 20, t2)]]);
    expect(findSwaps(prev, now)).toEqual([]);
  });
  it("frames too far apart are not compared", () => {
    const prev = new Map([[A, pt(690, 30, t1)], [B, pt(620, 22, t1)]]);
    const now = new Map([[A, pt(621, 22, "2026-11-20T11:00:00.000Z")], [B, pt(689, 31, "2026-11-20T11:00:00.000Z")]]);
    expect(findSwaps(prev, now)).toEqual([]);
  });
  it("a pair stays a pair for TIRE_SWAP_HOLD_MS after its last swap", () => {
    const last = "2026-11-20T10:00:00.000Z";
    const within = new Date(Date.parse(last) + TIRE_SWAP_HOLD_MS - 1).toISOString();
    const after = new Date(Date.parse(last) + TIRE_SWAP_HOLD_MS).toISOString();
    expect(activeSwaps({ [`${A}|${B}`]: last }, within)).toEqual([[A, B]]);
    expect(activeSwaps({ [`${A}|${B}`]: last }, after)).toEqual([]);
  });
});

describe("hot wheel — a Shadow fact against the tire's usual excess over its truck", () => {
  it("an inner dual at 112 °C on a truck at ~45 °C is hot; its usual excess is subtracted first", () => {
    const t = "2026-12-06T15:00:00.000Z";
    const frame = new Map([[A, pt(700, 112, t)], [B, pt(700, 46, t)], [C, pt(740, 44, t)]]);
    const excess = excessOverTruck(A, frame);
    expect(excess).toBe(67);
    expect(isHotWheel(excess, 8)).toBe(true);
    expect(isHotWheel(excess, 50)).toBe(false);
    expect(isHotWheel(excess, null)).toBe(false);
  });
});

describe("encodingFromFlat — what a flat proves (F2)", () => {
  it("a flat near zero proves gauge", () => expect(encodingFromFlat({ kpa: [60, 20, 4, 4], baroKpa: 99 })).toBe("gauge"));
  it("a flat parked at the barometer for six hours proves absolute", () => {
    expect(encodingFromFlat({ kpa: Array(TIRE_ABSOLUTE_FLAT_READINGS).fill(104), baroKpa: 98 })).toBe("absolute");
  });
  it("too short a park proves nothing — a gauge tire passes ~100 on its way down", () => {
    expect(encodingFromFlat({ kpa: [104, 100, 96], baroKpa: 98 })).toBeNull();
  });
  it("no barometer proves no absolute", () => {
    expect(encodingFromFlat({ kpa: Array(TIRE_ABSOLUTE_FLAT_READINGS).fill(104), baroKpa: null })).toBeNull();
  });
});

describe("inheritEncodings — a new truck of a proven model inherits; nobody guesses (plan §1 rule 3)", () => {
  const t = (vehicleId: string, make: string, year: number, encoding: TruckEncoding["encoding"], source: TruckEncoding["source"]): TruckEncoding => ({
    vehicleId,
    make,
    model: "LT",
    year,
    encoding,
    source,
  });
  it("same make + model + year as a proven truck → same_model", () => {
    const out = inheritEncodings([t("a", "International", 2027, "absolute", "observed_flat"), t("b", "International", 2027, "unknown", "none")]);
    expect(out[1]).toMatchObject({ encoding: "absolute", source: "same_model" });
  });
  it("another model year, a disagreement among the proven, or no proof at all → unknown", () => {
    const out = inheritEncodings([
      t("a", "International", 2027, "absolute", "observed_flat"),
      t("b", "International", 2028, "unknown", "none"),
      t("c", "Retrofit", 2025, "gauge", "tire_check"),
      t("d", "Retrofit", 2025, "absolute", "observed_flat"),
      t("e", "Retrofit", 2025, "unknown", "none"),
    ]);
    expect(out[1]).toMatchObject({ encoding: "unknown", source: "none" });
    expect(out[4]).toMatchObject({ encoding: "unknown", source: "none" });
  });
  it("a truck's own proof is never overwritten, and an inherited answer is re-derived each time", () => {
    const out = inheritEncodings([t("a", "International", 2027, "absolute", "tire_check"), t("b", "International", 2027, "gauge", "same_model")]);
    expect(out[0]).toMatchObject({ encoding: "absolute", source: "tire_check" });
    expect(out[1]).toMatchObject({ encoding: "absolute", source: "same_model" });
  });
  it("evidence order: tire check > observed flat > same model > none", () => {
    expect(strongerSource("same_model", "tire_check")).toBe("tire_check");
    expect(strongerSource("observed_flat", "same_model")).toBe("observed_flat");
  });
});

describe("relativeToTruck / relativeTrend — what the whole truck did together is not one tire's problem", () => {
  it("subtracts the median of the OTHER tires; too few others gives null, not a guess", () => {
    const rel = relativeToTruck(new Map<string, number | null>([["a", 0.12], ["b", 0.02], ["c", 0.01], ["d", 0.03], ["e", null]]));
    expect(rel.get("a")).toBeCloseTo(0.1, 5);
    expect(rel.get("e")).toBeNull();
    expect(relativeToTruck(new Map<string, number | null>([["a", 0.12], ["b", 0.02], ["c", 0.01]])).get("a")).toBeNull();
  });

  const days = (vals: number[]) => vals.map((medianKpa, i) => ({ day: `2026-11-${String(10 + i).padStart(2, "0")}`, medianKpa }));
  it("a cold front that moves every tire is no trend; one tire falling against its truck is", () => {
    const front = [700, 690, 680, 670, 660, 650, 640];
    const rings = new Map([
      ["leak", days(front.map((v, i) => v - 7 * i))],
      ["b", days(front)],
      ["c", days(front.map((v) => v + 10))],
      ["d", days(front.map((v) => v - 5))],
    ]);
    const leak = relativeTrend(rings, "leak")!;
    expect(leak.kpaPerDay).toBeCloseTo(-7, 0);
    expect(leak.r2).toBeGreaterThan(0.9);
    expect(leak.dropKpa).toBeCloseTo(42, 0);
    expect(Math.abs(relativeTrend(rings, "b")!.kpaPerDay)).toBeLessThan(5);
  });

  it("needs TIRE_LEAK_MIN_REL_DAYS days the truck also reported", () => {
    const rings = new Map([["a", days([700, 690, 680])], ["b", days([700, 700, 700])], ["c", days([700, 700, 700])], ["d", days([700, 700, 700])]]);
    expect(relativeTrend(rings, "a")).toBeNull();
    expect(TIRE_LEAK_MIN_REL_DAYS).toBeGreaterThan(3);
  });
});
