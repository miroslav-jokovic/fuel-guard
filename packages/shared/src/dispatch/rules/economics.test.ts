import { describe, expect, it } from "vitest";
import { isUnknown, unknownAnswer, type UnitAnswer } from "../unit.js";
import {
  bandIndex,
  economics,
  economicsOrder,
  M41_BAND_EDGES,
  type BasisLoad,
  type CandidateLoad,
  type EconomicsPolicy,
  type LoadEconomics,
} from "./economics.js";

// Planted figures in plain units (no currency): a basis load of L loaded miles, no empty miles and a rate of
// rpm × L has exactly that rate per mile, so each band's middle is chosen by the test.
const basis = (loadedMiles: number, rpm: number, n = 1): BasisLoad[] =>
  Array.from({ length: n }, () => ({ loadedMiles, emptyMiles: 0, rate: rpm * loadedMiles }));

const policy = (over: Partial<EconomicsPolicy> = {}): EconomicsPolicy => ({
  bandEdges: M41_BAND_EDGES,
  minLoadsPerBand: 3,
  lureCapRatio: 1.5,
  ...over,
});

const load = (loadId: string, loadedMiles: number, emptyMiles: number, rate: number | null): CandidateLoad => ({
  loadId,
  rate,
  loadedMiles,
  emptyMiles,
  truckDays: 1,
});

const known = (a: UnitAnswer<LoadEconomics> | undefined): LoadEconomics => {
  if (!a || isUnknown(a)) throw new Error("expected a known load");
  return a;
};

// Three loads in every band, middles 4, 3, 2.5, 2.2, 2 from shortest to longest.
const fullBasis = [...basis(100, 4, 3), ...basis(200, 3, 3), ...basis(400, 2.5, 3), ...basis(600, 2.2, 3), ...basis(1000, 2, 3)];

describe("LOG-5 length bands (M41's five; a load at an edge is in the longer band)", () => {
  it.each([
    [149, 0],
    [150, 1],
    [299, 1],
    [300, 2],
    [499, 2],
    [500, 3],
    [799, 3],
    [800, 4],
    [3000, 4],
  ])("%d loaded miles → band %d", (miles, band) => {
    expect(bandIndex(miles, M41_BAND_EDGES)).toBe(band);
  });

  it("compares a load with the band its LOADED miles fall in, on the all-miles basis", () => {
    // 299 loaded + 1 empty = 300 miles; 300 × 3 = rate → 3 a mile against band 1's middle of 3.
    const a = known(economics({ candidates: [load("x", 299, 1, 900)], basis: fullBasis, policy: policy() }).loads[0]);
    expect(a.comparedWith?.bands).toEqual([1]);
    expect(a.ratePerMile).toBe(3);
    expect(a.ratioToBand).toBe(1);
  });

  it("counts the empty miles: the same rate with more empty miles is a lower figure (D-DSW69)", () => {
    const r = economics({ candidates: [load("near", 400, 0, 1000), load("far", 400, 100, 1000)], basis: fullBasis, policy: policy() });
    expect(known(r.loads[0]).ratioToBand).toBeGreaterThan(known(r.loads[1]).ratioToBand as number);
  });

  it("orders a short and a long load on their ratio to their own band, not on the bare figure (M41)", () => {
    // Short: 4.4 a mile against a middle of 4 → 1.1. Long: 2.4 a mile against 2 → 1.2. The bare figure would put short first.
    const r = economics({ candidates: [load("short", 100, 0, 440), load("long", 1000, 0, 2400)], basis: fullBasis, policy: policy() });
    expect(economicsOrder(r)).toEqual(["long", "short"]);
  });
});

describe("LOG-5 a thin band borrows from its neighbour (D-DSW118)", () => {
  it("a band at the minimum stands alone; one load short of it merges with the next longer band", () => {
    const at = economics({ candidates: [], basis: fullBasis, policy: policy() });
    expect(at.bands.map((b) => b.bands)).toEqual([[0], [1], [2], [3], [4]]);
    const short = economics({ candidates: [], basis: [...basis(100, 4, 2), ...fullBasis.slice(3)], policy: policy() });
    expect(short.bands[0]).toMatchObject({ bands: [0, 1], loads: 5, fromMiles: 0, toMiles: 300 });
    expect(short.bands[1]?.bands).toEqual([1]);
  });

  it("keeps merging longer until there are enough, and records every band merged", () => {
    const thin = [...basis(100, 4, 1), ...basis(200, 3, 1), ...basis(400, 2.5, 1), ...basis(600, 2.2, 3), ...basis(1000, 2, 3)];
    const r = economics({ candidates: [load("x", 120, 0, 480)], basis: thin, policy: policy() });
    expect(known(r.loads[0]).comparedWith).toMatchObject({ bands: [0, 1, 2], loads: 3, toMiles: 500, medianRatePerMile: 3 });
  });

  it("the longest band, thin alone, borrows from the next shorter (its only neighbour)", () => {
    const r = economics({ candidates: [], basis: [...fullBasis.slice(0, 12), ...basis(1000, 2, 2)], policy: policy() });
    expect(r.bands[4]).toMatchObject({ bands: [3, 4], loads: 5, fromMiles: 500, toMiles: null });
  });

  it("an empty band with enough loads beside it borrows; it never falls back to the bare figure alone", () => {
    const r = economics({ candidates: [load("x", 100, 0, 300)], basis: [...basis(200, 3, 3)], policy: policy() });
    expect(r.measure).toBe("ratio_to_band");
    expect(known(r.loads[0]).comparedWith?.bands).toEqual([0, 1]);
  });

  it("only when the whole basis is thin is the bare figure used, and then for every load", () => {
    const r = economics({ candidates: [load("a", 100, 0, 400), load("b", 1000, 0, 2000)], basis: basis(200, 3, 2), policy: policy() });
    expect(r.measure).toBe("bare_rate_per_mile");
    expect(r.bareWhy).toMatch(/fewer than 3/);
    expect(r.loads.map((l) => known(l).orderValue)).toEqual([4, 2]);
    expect(r.loads.every((l) => known(l).comparedWith === null)).toBe(true);
  });

  it("a basis load with no miles or no rate is not counted", () => {
    const junk: BasisLoad[] = [{ loadedMiles: 0, emptyMiles: 50, rate: 100 }, { loadedMiles: 200, emptyMiles: 0, rate: 0 }];
    expect(economics({ candidates: [], basis: [...junk, ...basis(200, 3, 2)], policy: policy() }).measure).toBe("bare_rate_per_mile");
  });

  it("the middle of an even count is the mean of the two middle figures", () => {
    const r = economics({ candidates: [], basis: [...basis(200, 2, 2), ...basis(200, 4, 2)], policy: policy({ minLoadsPerBand: 4 }) });
    expect(r.bands[1]?.medianRatePerMile).toBe(3);
  });
});

describe("LOG-5 the lure guard (D-DSW69, D-DSW48)", () => {
  // Band 2's middle is 2.5; a cap of 1.5 is 3.75 a mile.
  const at = (rpm: number, cap: number | null = 1.5) =>
    known(economics({ candidates: [load("x", 400, 0, rpm * 400)], basis: fullBasis, policy: policy({ lureCapRatio: cap }) }).loads[0]);

  it("exactly at the cap is not a lure", () => {
    expect(at(3.75)).toMatchObject({ lure: "none", orderValue: 1.5 });
  });

  it("above the cap is ordered at the cap and marked, its own ratio kept", () => {
    expect(at(5)).toMatchObject({ lure: "capped", orderValue: 1.5, ratioToBand: 2 });
  });

  it("a capped lure ranks no higher than an honest load at the cap", () => {
    const r = economics({ candidates: [load("lure", 400, 0, 4000), load("honest", 400, 0, 1500)], basis: fullBasis, policy: policy() });
    expect(economicsOrder(r)).toEqual(["lure", "honest"]); // tie at 1.5 keeps the input order
    const r2 = economics({ candidates: [load("honest", 400, 0, 1500), load("lure", 400, 0, 4000)], basis: fullBasis, policy: policy() });
    expect(economicsOrder(r2)).toEqual(["honest", "lure"]);
  });

  it("with the cap not set nothing is capped, and each load says so", () => {
    expect(at(5, null)).toMatchObject({ lure: "cap_not_set", orderValue: 2 });
  });
});

describe("LOG-5 no rate, unknown miles, and days", () => {
  it("a load with no rate is never guessed: it has no figure and goes after every rated load, fewest empty miles first", () => {
    const r = economics({
      candidates: [load("noRateFar", 400, 90, null), load("rated", 400, 0, 100), load("noRateNear", 400, 10, null)],
      basis: fullBasis,
      policy: policy(),
    });
    expect(known(r.loads[0])).toMatchObject({ ratePerMile: null, orderValue: null, ratioToBand: null });
    expect(economicsOrder(r)).toEqual(["rated", "noRateNear", "noRateFar"]);
  });

  it("unknown loaded or empty miles make that load unknown, with the reason, and leave it out of the order", () => {
    const r = economics({
      candidates: [{ ...load("a", 400, 0, 1000), emptyMiles: unknownAnswer("routing failed") }, load("b", 400, 0, 1000)],
      basis: fullBasis,
      policy: policy(),
    });
    const a = r.loads[0];
    expect(a && isUnknown(a) && a.unknownWhy).toMatch(/empty miles unknown \(routing failed\)/);
    expect(economicsOrder(r)).toEqual(["b"]);
  });

  it("miles that are not a trip are unknown", () => {
    const r = economics({ candidates: [load("z", 0, 10, 100)], basis: fullBasis, policy: policy() });
    expect(isUnknown(r.loads[0] as UnitAnswer<LoadEconomics>)).toBe(true);
  });

  it("days of truck time are carried and order nothing", () => {
    const quick = { ...load("quick", 400, 0, 1000), truckDays: 0.5 };
    const slow = { ...load("slow", 400, 0, 1100), truckDays: 3 };
    const r = economics({ candidates: [quick, slow], basis: fullBasis, policy: policy() });
    expect(economicsOrder(r)).toEqual(["slow", "quick"]);
    expect(known(r.loads[0]).truckDays).toBe(0.5);
  });
});

describe("LOG-5 policy is checked", () => {
  it.each([
    [{ bandEdges: [300, 150] }],
    [{ bandEdges: [0, 150] }],
    [{ minLoadsPerBand: 0 }],
    [{ minLoadsPerBand: 2.5 }],
    [{ lureCapRatio: 0 }],
  ])("refuses %j", (over) => {
    expect(() => economics({ candidates: [], basis: [], policy: policy(over) })).toThrow();
  });
});

describe("LOG-5 the policy Shadow starts with (MAIN's ruling, 2026-12-11)", () => {
  it("is M41's bands, 13 loads a band (M17), and no lure cap yet", async () => {
    const { SHADOW_ECONOMICS_POLICY } = await import("./economics.js");
    expect(SHADOW_ECONOMICS_POLICY).toEqual({ bandEdges: M41_BAND_EDGES, minLoadsPerBand: 13, lureCapRatio: null });
  });
});
