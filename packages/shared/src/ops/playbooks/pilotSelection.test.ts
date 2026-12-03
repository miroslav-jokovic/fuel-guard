import { describe, expect, it } from "vitest";
import { PILOT_MDE_Z, PILOT_PAIRS, selectPilot, type PilotCandidate } from "./pilotSelection.js";

// ORC-P2, Q-ORC5: 20 pilot + 20 matched holdout, matched by model year and lane, including MY2027. The fleet below
// is synthetic (no list is ever invented for production: the query in the log entry produces the real input).

function fleet(): PilotCandidate[] {
  const out: PilotCandidate[] = [];
  let n = 0;
  const add = (modelYear: number | null, lane: string | null, count: number, base: number) => {
    for (let i = 0; i < count; i++) {
      n += 1;
      out.push({ vehicleId: `v${String(n).padStart(3, "0")}`, unit: String(500 + n), modelYear, lane, idleHoursPerDay: base + (i % 7) * 0.3 });
    }
  };
  add(2022, "IL>TX", 24, 2);
  add(2022, "IL>GA", 13, 1.5);
  add(2024, "IL>TX", 18, 2.5);
  add(2024, "IL>CA", 9, 3);
  add(2025, "IL>GA", 12, 1);
  add(2027, "IL>TX", 3, 2.2);
  add(2027, "IL>GA", 1, 2.0);
  return out;
}

describe("pilot selection (Q-ORC5)", () => {
  it("proposes 20 pilot and 20 holdout trucks, disjoint, each pilot paired with a truck of its own model year", () => {
    const s = selectPilot(fleet(), { seed: "2026-12-03" });
    expect(s.pilot).toHaveLength(PILOT_PAIRS);
    expect(s.holdout).toHaveLength(PILOT_PAIRS);
    expect(s.short).toBe(false);
    const ids = [...s.pilot, ...s.holdout].map((t) => t.vehicleId);
    expect(new Set(ids).size).toBe(40);
    for (const p of s.pairs) {
      expect(p.pilot.modelYear).toBe(p.holdout.modelYear);
      if (p.matchedOn === "year_and_lane") expect(p.pilot.lane).toBe(p.holdout.lane);
    }
  });

  it("includes MY2027 trucks even where their share of the fleet would round to nothing", () => {
    const s = selectPilot(fleet(), { seed: "2026-12-03" });
    expect(s.modelYearPairs["2027"]).toBeGreaterThanOrEqual(1);
    expect([...s.pilot, ...s.holdout].some((t) => t.modelYear === 2027)).toBe(true);
  });

  it("allots pairs to model years by their share of the fleet", () => {
    const s = selectPilot(fleet(), { seed: "x" });
    expect(Object.values(s.modelYearPairs).reduce((a, b) => a + b, 0)).toBe(PILOT_PAIRS);
    // 2022 holds ~46% of the pairable trucks, 2025 ~15%: the shares follow.
    expect(s.modelYearPairs["2022"]).toBeGreaterThan(s.modelYearPairs["2025"]!);
  });

  it("matches within the lane first; a lone truck pairs within its model year, labelled year_only", () => {
    const s = selectPilot(
      [
        { vehicleId: "a", unit: "1", modelYear: 2027, lane: "IL>TX", idleHoursPerDay: 2 },
        { vehicleId: "b", unit: "2", modelYear: 2027, lane: "IL>GA", idleHoursPerDay: 2.1 },
        { vehicleId: "c", unit: "3", modelYear: 2024, lane: "IL>TX", idleHoursPerDay: 3 },
        { vehicleId: "d", unit: "4", modelYear: 2024, lane: "IL>TX", idleHoursPerDay: 3.2 },
      ],
      { seed: "s", pairs: 2 },
    );
    const byYear = Object.fromEntries(s.pairs.map((p) => [p.pilot.modelYear, p.matchedOn]));
    expect(byYear).toEqual({ 2024: "year_and_lane", 2027: "year_only" });
  });

  it("pairs neighbours in idle hours, so the two groups idle alike", () => {
    const s = selectPilot(fleet(), { seed: "2026-12-03" });
    for (const p of s.pairs) if (p.matchedOn === "year_and_lane") expect(Math.abs(p.pilot.idleHoursPerDay! - p.holdout.idleHoursPerDay!)).toBeLessThanOrEqual(0.3001);
    expect(Math.abs(s.balance.standardizedDifference)).toBeLessThan(0.25);
  });

  it("is the same list for the same seed and input, and the seed alone decides which twin is the pilot", () => {
    const a = selectPilot(fleet(), { seed: "one" });
    expect(selectPilot([...fleet()].reverse(), { seed: "one" })).toEqual(a);
    const b = selectPilot(fleet(), { seed: "two" });
    const pairKey = (p: (typeof a.pairs)[number]) => [p.pilot.vehicleId, p.holdout.vehicleId].sort().join("+");
    expect(b.pairs.map(pairKey)).toEqual(a.pairs.map(pairKey));
    expect(b.pilot.map((t) => t.vehicleId)).not.toEqual(a.pilot.map((t) => t.vehicleId));
  });

  it("leaves out a truck it cannot match, and says why; with too few trucks it proposes fewer pairs and says so", () => {
    const s = selectPilot(
      [
        { vehicleId: "a", unit: "1", modelYear: null, lane: "IL>TX", idleHoursPerDay: 2 },
        { vehicleId: "b", unit: "2", modelYear: 2024, lane: null, idleHoursPerDay: 2 },
        { vehicleId: "c", unit: "3", modelYear: 2024, lane: "IL>TX", idleHoursPerDay: null },
        { vehicleId: "d", unit: "4", modelYear: 2024, lane: "IL>TX", idleHoursPerDay: 1 },
        { vehicleId: "e", unit: "5", modelYear: 2024, lane: "IL>TX", idleHoursPerDay: 1.2 },
      ],
      { seed: "s" },
    );
    expect(s.excluded).toEqual([
      { vehicleId: "a", unit: "1", reason: "no_model_year" },
      { vehicleId: "b", unit: "2", reason: "no_lane" },
      { vehicleId: "c", unit: "3", reason: "no_idle_data" },
    ]);
    expect(s.pairs).toHaveLength(1);
    expect(s.short).toBe(true);
  });

  it("states the minimum detectable effect from the pairs' baseline differences, before the pilot starts (D-ORC44)", () => {
    const s = selectPilot(fleet(), { seed: "2026-12-03" });
    const diffs = s.pairs.map((p) => p.pilot.idleHoursPerDay! - p.holdout.idleHoursPerDay!);
    const m = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const sd = Math.sqrt(diffs.reduce((a, b) => a + (b - m) ** 2, 0) / (diffs.length - 1));
    const mde = s.minimumDetectableEffect;
    expect(mde.pairs).toBe(PILOT_PAIRS);
    expect(mde.pairDifferenceSd).toBeCloseTo(sd, 10);
    expect(mde.hoursPerDay).toBeCloseTo((PILOT_MDE_Z * sd) / Math.sqrt(PILOT_PAIRS), 10);
    expect(mde.shareOfPilotMean).toBeCloseTo(mde.hoursPerDay! / s.balance.pilotMeanIdleHours, 10);
    expect(mde.detects20pct).toBe(mde.shareOfPilotMean! <= 0.2);
  });

  it("says plainly when twins differ too much for 20% to show, and when too few pairs leave no figure at all", () => {
    // Pairs whose twins differ by a lot relative to how much they idle: a 20% reduction is inside the noise.
    const noisy = Array.from({ length: 12 }, (_, i): PilotCandidate => ({ vehicleId: `n${i}`, unit: String(i), modelYear: 2024, lane: "IL>TX", idleHoursPerDay: i % 2 ? 0.2 + i : 0.1 }));
    expect(selectPilot(noisy, { seed: "s" }).minimumDetectableEffect.detects20pct).toBe(false);
    const one = selectPilot([{ vehicleId: "a", unit: "1", modelYear: 2027, lane: "IL>TX", idleHoursPerDay: 2 }, { vehicleId: "b", unit: "2", modelYear: 2027, lane: "IL>TX", idleHoursPerDay: 2.1 }], { seed: "s" });
    expect(one.minimumDetectableEffect).toEqual({ pairs: 1, pairDifferenceSd: null, hoursPerDay: null, shareOfPilotMean: null, detects20pct: false });
  });

  it("an empty selection is an empty pilot — nobody (D-ORC34) — and pilot ∩ holdout = ∅ whatever the seed", () => {
    const none = selectPilot([], { seed: "s" });
    expect({ pilot: none.pilot, holdout: none.holdout, short: none.short }).toEqual({ pilot: [], holdout: [], short: true });
    for (const seed of ["a", "b", "c", "2026-12-03"]) {
      const s = selectPilot(fleet(), { seed });
      const holdout = new Set(s.holdout.map((t) => t.vehicleId));
      expect(s.pilot.filter((t) => holdout.has(t.vehicleId))).toEqual([]);
    }
  });
});
