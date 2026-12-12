import { describe, it, expect } from "vitest";
import {
  runAllRules,
  reconcileAnomalies,
  correlateSignals,
  effectiveBaseline,
  learnOdometerOffset,
  learnTankSensorReliability,
  learnObservedMaxFill,
  effectiveCapacityGal,
  robustWindowMiles,
  milesSinceLast,
  isSystematicStationOffset,
  coldWeatherDeratePct,
  isOffHours,
  maxSeverity,
  type RuleContext,
  type RuleResult,
  type RuleId,
  type TxnView,
  type VehicleView,
  type SignalAxis,
  explainCaseOutcome,
  CORRELATION_THRESHOLDS,
  computedMpg,
  contaminatesBaseline,
} from "./index.js";
import { computeFillConfidence, summarizeFillGates } from "./fillConfidence.js";
import { resolveCapacity } from "./anomalyRules/capacityResolve.js";
// Rule BODY under test directly while the rule is catalog-suppressed (temporary until McLeod) — keeps
// the logic verified so flipping `suppressed` off later is safe.
import { ruleReeferFuelDiversion } from "./anomalyRules/rulesBehavioral.js";

const vehicle: VehicleView = { id: "v1", fuelType: "diesel", tankCapacityGal: 120, baselineMpg: 6.4 };
// A truck whose fills reconcile with the tank sensor — required for the per-fill volume/consumption rules
// (tank_space_exceeded, implausible_topoff, mpg_deviation, mpg_sustained_decline) to be evaluated at all.
const reliable: VehicleView = { ...vehicle, tankSensorReliable: true };

function txn(over: Partial<TxnView> = {}): TxnView {
  return {
    id: "t",
    vehicleId: "v1",
    driverId: "d1",
    fueledAt: "2026-06-10T17:00:00Z", // 12:00 Chicago (CDT) — within hours
    odometer: 100000,
    gallons: 90,
    pricePerGal: 3.9,
    totalCost: 351,
    ...over,
  };
}

function ctx(over: Partial<RuleContext> = {}): RuleContext {
  return {
    txn: txn(),
    vehicle,
    previousTxn: { ...txn(), id: "prev", fueledAt: "2026-06-08T17:00:00Z", odometer: 99400 }, // 600 mi, ~6.67 mpg
    recentTxns: [],
    thresholds: {
      mpgDropPct: 15,
      capacityTolerancePct: 5,
      rapidRefuelHours: 4,
      maxPlausibleMph: 85,
      costMinPerGal: null,
      costMaxPerGal: null,
      disabledRules: [],
    },
    operatingHours: { start: "05:00", end: "20:00", tz: "America/Chicago" },
    // WP3c: the fixture models a fill whose card IS identifiable (unmasked full number, or last-4 +
    // a control number). Card-keyed rules are hard-gated on this; the gate itself is covered below.
    cardIdentifiable: true,
    ...over,
  };
}

const ids = (c: RuleContext) => runAllRules(c).map((r) => r.ruleId);

describe("clean transaction", () => {
  it("fires nothing for a normal fill-up", () => {
    expect(runAllRules(ctx())).toEqual([]);
  });
});

describe("tank_space_exceeded (physical: can't add more than the tank holds)", () => {
  it("fires when billed gallons exceed the empty space before fueling (reliable-sensor truck)", () => {
    // 120 gal tank, 60% full before → only 48 gal of space, but billed 90 → impossible.
    expect(ids(ctx({ vehicle: reliable, tankPctBefore: 60 }))).toContain("tank_space_exceeded");
  });
  it("is suppressed for a truck whose sensor is not learned-reliable (dual-tank) — no false space alarm", () => {
    expect(ids(ctx({ tankPctBefore: 60 }))).not.toContain("tank_space_exceeded");
  });
  it("does not fire when the fill fits (near-empty tank)", () => {
    expect(ids(ctx({ tankPctBefore: 5 }))).not.toContain("tank_space_exceeded");
  });
  it("stays silent when the pre-fill level is unknown (no false alarm on missing data)", () => {
    expect(ids(ctx())).not.toContain("tank_space_exceeded");
  });
  it("suppresses when the tank was already nearly full — contradictory/mistimed reading", () => {
    // pb 99% ⇒ ~no space; a large billed fill can't fit a full tank, so the reading is stale → suppress.
    expect(ids(ctx({ vehicle: reliable, tankPctBefore: 99, txn: txn({ gallons: 150 }) }))).not.toContain("tank_space_exceeded");
  });
  it("uses the LEARNED combined capacity, not the under-entered nameplate (P-2)", () => {
    // Nameplate 120 (one tank) at 60% → 48 gal space; billed 90 → would false-fire. With learned combined
    // capacity 240, space is 96 gal → the both-tank fill fits and must NOT fire.
    const dualTank: VehicleView = { ...reliable, tankCapacityGal: 120, observedMaxFillGal: 240 };
    expect(ids(ctx({ vehicle: reliable, tankPctBefore: 60 }))).toContain("tank_space_exceeded"); // nameplate only
    expect(ids(ctx({ vehicle: dualTank, tankPctBefore: 60 }))).not.toContain("tank_space_exceeded"); // learned combined
  });
  it("is suppressed when the post-fill sensor shows the fuel actually FIT (stale pre-fill sample — audit A2.3)", () => {
    // Pre-fill sample says 60% (only 48 gal space) so billed 90 looks impossible — but the tank then ROSE 90
    // gal, so the fuel physically went in and the pre-fill reading was stale/mistimed. Must NOT fire.
    expect(ids(ctx({ vehicle: reliable, tankPctBefore: 60, tankObservedRiseGal: 90 }))).not.toContain("tank_space_exceeded");
  });
  it("still fires when the observed rise is SHORT (fuel didn't all go in → corroborates the overflow)", () => {
    // Billed 90 but the tank only rose ~40 gal → the rest didn't enter this truck. Corroborated → fire.
    expect(ids(ctx({ vehicle: reliable, tankPctBefore: 60, tankObservedRiseGal: 40 }))).toContain("tank_space_exceeded");
  });
  it("still fires on the pre-fill sample alone when no post-fill rise was measured (behaviour unchanged)", () => {
    expect(ids(ctx({ vehicle: reliable, tankPctBefore: 60, tankObservedRiseGal: null }))).toContain("tank_space_exceeded");
  });
});

describe("correlateSignals (multi-signal → one case)", () => {
  const sig = (ruleId: RuleId, severity: RuleResult["severity"] = "high"): RuleResult => ({
    ruleId,
    fired: true,
    severity,
    message: `${ruleId} fired`,
    evidence: {},
  });

  it("no signals → clear (no anomaly)", () => {
    expect(correlateSignals([]).level).toBe("clear");
  });
  it("a lone WEAK signal (odometer mismatch) → clear, not a red alert", () => {
    expect(correlateSignals([sig("odometer_mismatch")]).level).toBe("clear");
  });
  it("a lone location mismatch → clear (corroboration-only, never alerts alone)", () => {
    expect(correlateSignals([sig("location_mismatch")]).level).toBe("clear");
  });
  it("a lone STRONG volume signal (tank fill short) → review", () => {
    const c = correlateSignals([sig("tank_fill_short")]);
    expect(c.level).toBe("review");
    expect(c.severity).toBe("medium");
  });
  // How weights combine (overwhelming, two axes, the critical lead) is pinned against fixed weights in
  // anomalyRules/correlationMechanics.test.ts. Since CF5 no catalog rule pair reaches an alert, so
  // these cases assert the PRODUCT outcome instead (anomalyRules/approvedFillNotes.test.ts has the rest).
  it("CF5: more fuel than the tank had room for is a note on its own — no case", () => {
    const c = correlateSignals([sig("tank_space_exceeded", "critical")]);
    expect(c.level).toBe("clear");
    expect(c.unscoredSignals.map((s) => s.ruleId)).toEqual(["tank_space_exceeded"]);
  });
  it("CF5: a location signal beside a short tank rise stays a review", () => {
    const c = correlateSignals([sig("location_mismatch"), sig("tank_fill_short")]);
    expect(c.level).toBe("review");
    expect(c.axes).toEqual(["volume"]);
  });
  /**
   * Q-FUI11, answered (a) 2026-09-06: `cumulative_overfuel` is weight 0 and no longer accuses.
   *
   * It was 75 — above the 60 at which a signal raises a review UNACCOMPANIED — and that is what it
   * did: 52 of its 67 production cases were a lone signal and 51 of those 52 were dispositioned
   * false. It carried 64 of the whole queue's 95 false positives. What the ruling changes is its
   * AUTHORITY, not its detection: the rule body is untouched and still runs, which is why the
   * assertions below are about the case and not about whether it fires.
   */
  it("a lone cumulative_overfuel no longer raises a review — the ruling, in one assertion", () => {
    expect(correlateSignals([sig("cumulative_overfuel")]).level).toBe("clear");
  });

  it("contributes nothing to a case another signal is already making", () => {
    // Asserted as "the score is unchanged by adding it" rather than against a literal, so it keeps
    // meaning the same thing if another weight moves. Before the ruling this pair scored 50 + 75 over
    // two axes — 125, past the 110 alert line — and it was the overfuel signal that carried it there.
    const alone = correlateSignals([sig("location_mismatch")]);
    const withOverfuel = correlateSignals([sig("location_mismatch"), sig("cumulative_overfuel")]);
    expect(withOverfuel.score).toBe(alone.score);
    expect(withOverfuel.axes).toEqual(alone.axes);
    expect(withOverfuel.level).toBe(alone.level);
  });

  /**
   * Q-FUI17, answered (a) 2026-09-06: a rule that fires and scores zero is RECORDED, not erased.
   *
   * ⚠ The case this replaces was written the previous day to fail "loudly, and in the right file, the
   * day Q-FUI17 is answered". It did not fail. It asserted `signals` is empty for weight-0 rules —
   * which was true before the fix, is true after it, and always will be, because `signals` is the
   * SCORED list and the fix put the weightless ones somewhere else. **A marker for a known gap has to
   * assert the thing that will change, not a thing that happens to be true while the gap exists.**
   * Recorded rather than quietly replaced: the mistake is cheap to make and expensive to notice.
   */
  it("records a weight-0 rule as evidence instead of erasing it", () => {
    const c = correlateSignals([sig("cumulative_overfuel"), sig("odometer_entry_suspect")]);
    expect(c.level).toBe("clear");
    expect(c.signals).toEqual([]); // still nothing to accuse with
    expect(c.unscoredSignals.map((s) => s.ruleId).sort()).toEqual(["cumulative_overfuel", "odometer_entry_suspect"]);
    // The message travels with it — a reviewer needs the sentence, not just the rule name.
    expect(c.unscoredSignals[0]!.message).toContain("fired");
  });

  it("keeps them out of the score, the axes and the level — evidence is not accusation", () => {
    const withUnscored = correlateSignals([sig("tank_fill_short"), sig("cumulative_overfuel")]);
    const alone = correlateSignals([sig("tank_fill_short")]);
    expect(withUnscored.score).toBe(alone.score);
    expect(withUnscored.axes).toEqual(alone.axes);
    expect(withUnscored.level).toBe(alone.level);
    expect(withUnscored.signals).toEqual(alone.signals);
    // …and it is still carried, which is the whole point of keeping the two lists rather than one.
    expect(withUnscored.unscoredSignals.map((s) => s.ruleId)).toEqual(["cumulative_overfuel"]);
  });

  /**
   * ⚠ THE CORRECTNESS HALF, and the reason Q-FUI17 was not a display question.
   *
   * `contaminatesBaseline` tests `VOLUME_AXIS_RULE_IDS`, which contains `cumulative_overfuel`: a fill
   * carrying that signal is excluded from the window that trains `effectiveBaseline`. When the rule
   * went to weight 0 it fell out of `case_signals`, so over-fuelled fills silently began training the
   * baseline they had always been kept out of — a side effect of a weight change that nobody ruled on.
   */
  it("still contaminates the MPG baseline, which weight 0 had silently stopped it doing", () => {
    const c = correlateSignals([sig("cumulative_overfuel")]);
    expect(contaminatesBaseline(c.level, c.signals)).toBe(false); // the regression, on the scored list
    expect(contaminatesBaseline(c.level, [...c.signals, ...c.unscoredSignals])).toBe(true); // restored
  });

  it("two signals on the SAME axis do not over-count into an alert", () => {
    // both odometer axis, weights 55 + 45 → single-axis, top 55 < review → clear
    const c = correlateSignals([sig("odometer_regression"), sig("odometer_mismatch")]);
    expect(c.level).toBe("clear");
  });
});

describe("Tier 1 — odometer", () => {
  it("odometer_missing is suppressed (data-quality, not an anomaly)", () => {
    expect(ids(ctx({ txn: txn({ odometer: null }) }))).not.toContain("odometer_missing");
  });
  it("odometer_regression fires when below previous", () => {
    expect(ids(ctx({ txn: txn({ odometer: 99300 }) }))).toContain("odometer_regression");
  });
  it("odometer_stale fires when equal to previous with fuel dispensed", () => {
    expect(ids(ctx({ txn: txn({ odometer: 99400 }) }))).toContain("odometer_stale");
  });
  it("odometer_implausible_jump fires on impossible speed", () => {
    // 99400 → 200000 over 48h ⇒ ~2096 mph
    expect(ids(ctx({ txn: txn({ odometer: 200000 }) }))).toContain("odometer_implausible_jump");
  });
  // Regression: the rule measured elapsed time from fueledAt while the GATE that selects it measures
  // eventTime. For an EFS date-only row, fueledAt is a noon-UTC sentinel that telematics never
  // overwrites, so two corroborated fills on the same tran date gave hours = 0 and the rule went
  // silent — and because the gate is exclusive, odometer_daily_cap was not registered either
  // (audit 2026-08-09, finding 4.1b). Both cases below FAIL on the pre-fix code.
  it("odometer_implausible_jump fires on EFS date-only fills whose real times were recovered", () => {
    // Same noon-UTC sentinel on both rows; the recovered instants are 3h apart. 1200 mi / 3h = 400 mph.
    const prev = {
      ...txn(),
      id: "prev",
      fueledAt: "2026-06-10T12:00:00Z",
      eventAt: "2026-06-10T06:00:00Z",
      timeConfirmed: true,
      precision: "instant" as const,
      odometer: 100000,
    };
    const cur = {
      ...txn(),
      fueledAt: "2026-06-10T12:00:00Z",
      eventAt: "2026-06-10T09:00:00Z",
      timeConfirmed: true,
      precision: "instant" as const,
      odometer: 101200,
    };
    const out = ids(ctx({ txn: cur, previousTxn: prev }));
    expect(out).toContain("odometer_implausible_jump");
  });

  it("odometer_implausible_jump stays quiet when the recovered interval makes the distance plausible", () => {
    // Same shape, but 20 hours apart: 1200 mi / 20h = 60 mph, under the 85 mph threshold. This is the
    // control — it proves the test above is detecting the speed, not merely the fixture shape.
    const prev = {
      ...txn(),
      id: "prev",
      fueledAt: "2026-06-10T12:00:00Z",
      eventAt: "2026-06-09T13:00:00Z",
      timeConfirmed: true,
      precision: "instant" as const,
      odometer: 100000,
    };
    const cur = {
      ...txn(),
      fueledAt: "2026-06-10T12:00:00Z",
      eventAt: "2026-06-10T09:00:00Z",
      timeConfirmed: true,
      precision: "instant" as const,
      odometer: 101200,
    };
    expect(ids(ctx({ txn: cur, previousTxn: prev }))).not.toContain("odometer_implausible_jump");
  });

  it("does not fire odometer rules for a clean reading", () => {
    expect(ids(ctx())).not.toContain("odometer_regression");
  });
});

describe("Tier 2 — capacity (fuel vehicles only)", () => {
  it("exceeds_tank_capacity fires above tank+tolerance", () => {
    expect(ids(ctx({ txn: txn({ gallons: 150 }) }))).toContain("exceeds_tank_capacity");
  });
  it("suppresses implausible_topoff when capacity fires (precedence M9)", () => {
    const out = ids(ctx({ txn: txn({ gallons: 300, odometer: 99450 }) }));
    expect(out).toContain("exceeds_tank_capacity");
    expect(out).not.toContain("implausible_topoff");
  });
  it("implausible_topoff fires when gallons far exceed consumption (reliable-sensor truck)", () => {
    // only ~7 miles since last but 110 gal dispensed
    expect(ids(ctx({ vehicle: reliable, txn: txn({ gallons: 110, odometer: 99407 }) }))).toContain("implausible_topoff");
  });
  it("capacity rule is skipped for electric vehicles (gating H1)", () => {
    const ev: VehicleView = { id: "e1", fuelType: "electric", tankCapacityGal: 0, baselineMpg: null };
    expect(ids(ctx({ vehicle: ev, txn: txn({ gallons: 150 }) }))).not.toContain("exceeds_tank_capacity");
  });
});

describe("Phase 2 — learned combined tank capacity", () => {
  it("learnObservedMaxFill returns null until enough fills, then a robust high value", () => {
    expect(learnObservedMaxFill([100, 100, 100, 100, 100])).toBeNull(); // < 12 samples
    const twelve = Array(12).fill(100);
    expect(learnObservedMaxFill(twelve)!.gallons).toBe(100);
    // Mostly single-tank ~100 with regular both-tank ~200 fills → converges near the both-tank volume.
    const mixed = [100, 100, 100, 100, 100, 100, 200, 200, 200, 200, 200, 200];
    expect(learnObservedMaxFill(mixed)!.gallons).toBeGreaterThanOrEqual(190);
  });

  it("learnObservedMaxFill drops a lone pump/theft outlier at larger n", () => {
    // 29 normal ~200 fills + one 900-gal outlier → learned stays at the normal max, not the outlier.
    const vals = [...Array(29).fill(200), 900];
    expect(learnObservedMaxFill(vals)!.gallons).toBe(200);
  });

  it("learnObservedMaxFill: a lone outlier can't train capacity up even at the MINIMUM sample size (audit A2.1)", () => {
    // 11 normal 200s + one 900 typo = exactly 12 samples. The old p95 returned the 900 (index 11 = max);
    // corroboration (2nd-largest) keeps it at 200 because only ONE fill was that big.
    const vals = [...Array(11).fill(200), 900];
    expect(learnObservedMaxFill(vals)!.gallons).toBe(200);
  });

  it("learnObservedMaxFill requires ≥3 corroborating fills before raising capacity (WP5 anti-poisoning)", () => {
    // A single both-tank fill (240) among single-tank 120s must NOT raise capacity — could be a typo/fraud.
    const oneBig = [...Array(11).fill(120), 240];
    expect(learnObservedMaxFill(oneBig)!.gallons).toBe(120);
    // TWO matching big fills are still not enough (WP5): a repeated same-size theft pair can't teach the
    // system that's the tank — the first two keep firing the capacity rules.
    const twoBig = [...Array(10).fill(120), 240, 240];
    expect(learnObservedMaxFill(twoBig)!.gallons).toBe(120);
    // Three corroborating both-tank fills → capacity is the real combined volume.
    const threeBig = [...Array(9).fill(120), 240, 240, 240];
    expect(learnObservedMaxFill(threeBig)!.gallons).toBe(240);
  });

  it("learnObservedMaxFill discards non-physical fills above the nameplate ceiling", () => {
    // Even a TRIPLE of matching 800-gal outliers can't inflate a 200-gal-nameplate truck: ceiling
    // 2.1×200=420 filters them all, leaving the corroborated 200. (Without a nameplate, three matching
    // outliers would defeat corroboration — the ceiling is the second, independent safeguard.)
    const vals = [...Array(12).fill(200), 800, 800, 800];
    expect(learnObservedMaxFill(vals)!.gallons).toBe(800); // no nameplate → 3rd-largest is still the outlier
    expect(learnObservedMaxFill(vals, { nameplateGal: 200 })!.gallons).toBe(200); // ceiling rejects the outliers
    // Genuine dual-tank raise (240 on a 120 single-tank nameplate) survives the ceiling (2.1×120=252).
    const dual = [...Array(9).fill(120), 240, 240, 240];
    expect(learnObservedMaxFill(dual, { nameplateGal: 120 })!.gallons).toBe(240);
  });

  it("effectiveCapacityGal only RAISES capacity above an under-entered nameplate, never lowers it", () => {
    expect(effectiveCapacityGal({ ...vehicle, tankCapacityGal: 120 })).toBe(120); // nothing learned
    expect(effectiveCapacityGal({ ...vehicle, tankCapacityGal: 120, observedMaxFillGal: 210 })).toBe(210); // dual-tank raise
    expect(effectiveCapacityGal({ ...vehicle, tankCapacityGal: 240, observedMaxFillGal: 210 })).toBe(240); // never lowers
  });

  it("suppresses cumulative_overfuel when no capacity source exists", () => {
    const noCapacity = { ...vehicle, tankCapacityGal: 0 };
    expect(ids(ctx({ vehicle: noCapacity, windowGallons: 200, windowMiles: 1000 }))).not.toContain("cumulative_overfuel");
  });

  it("a legitimate both-tank fill fires exceeds_tank_capacity ONLY before capacity is learned", () => {
    const singleTankEntered: VehicleView = { ...vehicle, tankCapacityGal: 120 }; // one tank entered
    const bothTankFill = txn({ gallons: 200, odometer: 100000 }); // fills both saddle tanks
    // Cold-start (nameplate only) → false-fires on the legit both-tank fill (current behaviour).
    expect(ids(ctx({ vehicle: singleTankEntered, txn: bothTankFill }))).toContain("exceeds_tank_capacity");
    // After learning the true combined capacity → no longer fires.
    const learned: VehicleView = { ...singleTankEntered, observedMaxFillGal: 210 };
    expect(ids(ctx({ vehicle: learned, txn: bothTankFill }))).not.toContain("exceeds_tank_capacity");
  });
});

describe("Tier 3 — efficiency", () => {
  it("mpg_deviation fires when MPG is well below baseline (reliable-sensor truck)", () => {
    // 99400 → 99450 = 50 mi / 90 gal ≈ 0.56 mpg vs baseline 6.4
    expect(ids(ctx({ vehicle: reliable, txn: txn({ odometer: 99450 }) }))).toContain("mpg_deviation");
  });
  it("mpg_deviation is suppressed for a not-yet-reliable / dual-tank truck (per-fill MPG unreliable)", () => {
    expect(ids(ctx({ txn: txn({ odometer: 99450 }) }))).not.toContain("mpg_deviation");
  });
  it("mpg_deviation is suppressed on a TOO-SMALL fill even on a reliable truck (audit A2.4)", () => {
    // Both fills compute ~4.0 mpg (well below baseline 6.4); they differ ONLY in fill size (floor = 15 gal).
    // 20 gal / 80 mi is measurable → fires; 10 gal / 40 mi is too small to read a coarse sensor → suppressed.
    expect(ids(ctx({ vehicle: reliable, txn: txn({ odometer: 99480, gallons: 20 }) }))).toContain("mpg_deviation");
    expect(ids(ctx({ vehicle: reliable, txn: txn({ odometer: 99440, gallons: 10 }) }))).not.toContain("mpg_deviation");
  });
  it("cold-weather derate: a borderline drop fires in summer but not in deep winter", () => {
    // 450 mi / 90 gal = 5.0 mpg vs baseline 6.4. Summer floor 6.4×0.85=5.44 → fires; Dec floor 6.4×0.75=4.8 → not.
    const borderline = { odometer: 99850, gallons: 90 };
    expect(ids(ctx({ vehicle: reliable, txn: txn({ ...borderline, fueledAt: "2026-06-10T17:00:00Z" }) }))).toContain("mpg_deviation");
    expect(ids(ctx({ vehicle: reliable, txn: txn({ ...borderline, fueledAt: "2026-12-10T17:00:00Z" }) }))).not.toContain("mpg_deviation");
  });
  it("cold-weather derate never HIDES a severe drop even in winter", () => {
    // 0.56 mpg is catastrophic — still fires in December despite the +10% allowance.
    expect(ids(ctx({ vehicle: reliable, txn: txn({ odometer: 99450, fueledAt: "2026-12-10T17:00:00Z" }) }))).toContain("mpg_deviation");
  });
  it("coldWeatherDeratePct: 10% deep winter, 5% shoulder, 0% otherwise", () => {
    expect(coldWeatherDeratePct("2026-01-15T00:00:00Z")).toBe(10);
    expect(coldWeatherDeratePct("2026-12-15T00:00:00Z")).toBe(10);
    expect(coldWeatherDeratePct("2026-11-15T00:00:00Z")).toBe(5);
    expect(coldWeatherDeratePct("2026-03-15T00:00:00Z")).toBe(5);
    expect(coldWeatherDeratePct("2026-07-15T00:00:00Z")).toBe(0);
  });
  it("does not fire mpg_deviation for a normal economy fill", () => {
    expect(ids(ctx())).not.toContain("mpg_deviation");
  });
  it("mpg_sustained_decline fires on a downward trend with enough distance", () => {
    // build 6 prior fills: high mpg then low mpg, 100 gal each, 1 day apart
    const recent: TxnView[] = [];
    let odo = 90000;
    const mpgs = [7, 7, 7, 5, 5, 5];
    mpgs.forEach((m, i) => {
      odo += m * 100;
      recent.push(txn({ id: `r${i}`, odometer: odo, gallons: 100, fueledAt: `2026-05-${10 + i}T17:00:00Z` }));
    });
    const cur = txn({ odometer: odo + 500, gallons: 100, fueledAt: "2026-05-17T17:00:00Z" }); // 5 mpg
    expect(ids(ctx({ vehicle: reliable, txn: cur, previousTxn: recent[recent.length - 1]!, recentTxns: recent }))).toContain("mpg_sustained_decline");
  });

  it("mpg_sustained_decline stays silent when six intervals do not cover enough miles", () => {
    const recent: TxnView[] = [];
    let odo = 90000;
    const mpgs = [7, 7, 7, 5, 5, 5];
    mpgs.forEach((m, i) => {
      odo += m * 10;
      recent.push(txn({ id: `short${i}`, odometer: odo, gallons: 10, fueledAt: `2026-05-${10 + i}T17:00:00Z` }));
    });
    const cur = txn({ odometer: odo + 50, gallons: 10, fueledAt: "2026-05-17T17:00:00Z" });
    expect(ids(ctx({ vehicle: reliable, txn: cur, previousTxn: recent[recent.length - 1]!, recentTxns: recent }))).not.toContain("mpg_sustained_decline");
  });
});

describe("Audit fixes — P-1 (odometer typo can't poison 3 axes) & P-3 (no double-count)", () => {
  it("P-1: an odometer mismatch suppresses the miles-derived per-fill rules", () => {
    // entered 99450 vs OBD 99480 → mismatch; miles-since-last (50) would otherwise fire mpg_deviation +
    // implausible_topoff. With an untrustworthy odometer those miles-based rules must be suppressed.
    const out = ids(ctx({ vehicle: reliable, txn: txn({ odometer: 99450 }), crossSourceOdometer: 99480 }));
    expect(out).toContain("odometer_mismatch");
    expect(out).not.toContain("mpg_deviation");
    expect(out).not.toContain("implausible_topoff");
  });

  it("P-1: a huge diff (entry_suspect) also suppresses the miles-derived rules and stays low-severity", () => {
    const out = runAllRules(ctx({ vehicle: reliable, txn: txn({ odometer: 99450 }), crossSourceOdometer: 130000 }));
    const idList = out.map((r) => r.ruleId);
    expect(idList).toContain("odometer_entry_suspect");
    expect(idList).not.toContain("mpg_deviation");
    expect(idList).not.toContain("implausible_topoff");
  });

  it("P-3: implausible_topoff and mpg_deviation share one axis (can't be a 2-axis alert alone)", () => {
    const r = (ruleId: RuleId): RuleResult => ({ ruleId, fired: true, severity: "high", message: "", evidence: {} });
    const c = correlateSignals([r("implausible_topoff"), r("mpg_deviation")]);
    // Both lists: since CF5 both rules are notes and sit in `unscoredSignals`.
    expect(new Set([...c.signals, ...c.unscoredSignals].map((s) => s.axis)).size).toBe(1);
    expect(c.level).not.toBe("alert");
  });
});

describe("Tier 4 — behavioral", () => {
  it("rapid_repeat_fueling fires within the window", () => {
    expect(ids(ctx({ txn: txn({ fueledAt: "2026-06-08T18:00:00Z", odometer: 99450 }) }))).toContain("rapid_repeat_fueling");
  });
  it("off_hours_fueling fires at 2am local", () => {
    // 2026-06-10T07:00:00Z = 02:00 Chicago
    expect(ids(ctx({ txn: txn({ fueledAt: "2026-06-10T07:00:00Z" }) }))).toContain("off_hours_fueling");
  });
  it("unattributed_transaction is suppressed (data-quality, not an anomaly)", () => {
    expect(ids(ctx({ txn: txn({ vehicleId: null, driverId: null }), previousTxn: null }))).not.toContain("unattributed_transaction");
  });
  it("cost_outlier fires outside a configured band", () => {
    const c = ctx({ txn: txn({ pricePerGal: 9.5 }) });
    c.thresholds.costMaxPerGal = 6;
    expect(ids(c)).toContain("cost_outlier");
  });
  it("cost_outlier does not fire without a band", () => {
    expect(ids(ctx({ txn: txn({ pricePerGal: 9.5 }) }))).not.toContain("cost_outlier");
  });
});

describe("disabledRules + helpers", () => {
  it("honors disabledRules", () => {
    const c = ctx({ txn: txn({ gallons: 150 }) });
    c.thresholds.disabledRules = ["exceeds_tank_capacity"];
    expect(ids(c)).not.toContain("exceeds_tank_capacity");
  });
  it("effectiveBaseline falls back to the seeded value with too little history", () => {
    expect(effectiveBaseline(vehicle, [])).toBe(6.4);
  });
  it("isOffHours handles the org timezone", () => {
    expect(isOffHours("2026-06-10T07:00:00Z", { start: "05:00", end: "20:00", tz: "America/Chicago" })).toBe(true);
    expect(isOffHours("2026-06-10T17:00:00Z", { start: "05:00", end: "20:00", tz: "America/Chicago" })).toBe(false);
  });
  it("isOffHours: start === end means open 24/7 — nothing is ever off-hours", () => {
    const allDay = { start: "00:00", end: "00:00", tz: "America/Chicago" };
    expect(isOffHours("2026-06-10T07:00:00Z", allDay)).toBe(false); // 2am local
    expect(isOffHours("2026-06-10T09:00:00Z", allDay)).toBe(false); // 4am local
    expect(isOffHours("2026-06-11T05:30:00Z", allDay)).toBe(false); // 12:30am local
  });
  it("maxSeverity returns the highest", () => {
    expect(maxSeverity(runAllRules(ctx({ txn: txn({ gallons: 150 }) })))).toBe("critical");
  });
});

describe("hardening — precision gating (docs/09)", () => {
  it("suppresses off-hours + rapid-repeat for date-only (EFS) transactions", () => {
    // 02:00 Chicago would normally fire off_hours; date precision must suppress it.
    const c = ctx({
      txn: txn({ fueledAt: "2026-06-10T07:00:00Z", fueledAtPrecision: "date", odometer: 99450 }),
    });
    const out = ids(c);
    expect(out).not.toContain("off_hours_fueling");
    expect(out).not.toContain("rapid_repeat_fueling");
    expect(out).not.toContain("odometer_implausible_jump");
  });

  it("uses the daily-mileage cap instead of mph for date-only data", () => {
    // 600 mi over 2 days = 300 mi/day (ok); 6000 mi over 2 days trips the 1000/day cap
    const c = ctx({ txn: txn({ fueledAtPrecision: "date", odometer: 105400 }) });
    expect(ids(c)).toContain("odometer_daily_cap");
  });
});

describe("reefer tank split (Phase 0)", () => {
  it("does NOT run tractor volume rules on a reefer (ULSR) fill", () => {
    // 150 gal into a 120-gal tractor tank would fire exceeds_tank_capacity — but this is a reefer fill,
    // so tractor volume/consumption/tank rules are suppressed entirely.
    const reefer = ctx({ txn: txn({ gallons: 150, tankType: "reefer" }) });
    const out = ids(reefer);
    expect(out).not.toContain("exceeds_tank_capacity");
    expect(out).not.toContain("tank_space_exceeded");
    expect(out).not.toContain("mpg_deviation");
  });

  it("still runs tractor volume rules on a normal tractor fill", () => {
    expect(ids(ctx({ txn: txn({ gallons: 150, tankType: "tractor" }) }))).toContain("exceeds_tank_capacity");
  });

  it("fires reefer_exceeds_capacity when a ULSR fill exceeds the reefer tank", () => {
    // 80 gal reefer fill into a 50-gal reefer tank → can't fit.
    const c = ctx({ txn: txn({ gallons: 80, tankType: "reefer" }), reeferTankCapacityGal: 50 });
    const out = ids(c);
    expect(out).toContain("reefer_exceeds_capacity");
    expect(out).not.toContain("exceeds_tank_capacity"); // tractor rule stays off
  });

  it("does not fire reefer_exceeds_capacity for a normal reefer fill within the tank", () => {
    expect(ids(ctx({ txn: txn({ gallons: 40, tankType: "reefer" }), reeferTankCapacityGal: 50 }))).not.toContain("reefer_exceeds_capacity");
  });

  it("fires reefer_overfuel_rate when window reefer gallons exceed burn + a tank", () => {
    // 48h window, 1.5 gph → ~72 gal burnable + 50 tank = 122 max. 200 reefer gal → over.
    const c = ctx({ txn: txn({ gallons: 30, tankType: "reefer" }), reeferTankCapacityGal: 50, reeferWindowGallons: 200 });
    expect(ids(c)).toContain("reefer_overfuel_rate");
  });

  it("does NOT fire reefer rules when the reefer tank is unknown (no assumption → no false critical)", () => {
    // Big reefer fill but no paired reefer trailer → tank unknown → we must not accuse on an assumed 50 gal.
    const c = ctx({ txn: txn({ gallons: 90, tankType: "reefer" }) }); // reeferTankCapacityGal omitted → null
    const out = ids(c);
    expect(out).not.toContain("reefer_exceeds_capacity");
    expect(out).not.toContain("reefer_overfuel_rate");
  });

  it("reefer_exceeds_capacity is a note since CF5 (Q-F10): recorded on the reefer axis, no case", () => {
    const c = correlateSignals([{ ruleId: "reefer_exceeds_capacity", fired: true, severity: "critical", message: "m", evidence: {} }]);
    expect(c.unscoredSignals.map((s) => s.axis)).toEqual(["reefer"]);
    expect(c.level).toBe("clear");
  });
});

describe("reefer_fuel_diversion — TMS (McLeod) reefer-load gate", () => {
  // A context that WOULD fire the fuel-only heuristic: reefer-paired, org codes reefer fuel, plenty of ULSD
  // but zero ULSR in the window.
  const base = () =>
    ctx({
      txn: txn({ tankType: "tractor", gallons: 40 }),
      reeferPaired: true,
      orgUsesReeferFuel: true,
      reeferDiversionTractorGal: 200, // ≥ 150 default min
      reeferDiversionReeferGal: 0, // ≤ 0 default max → would fire
    });

  it("rule body: fires on the fuel-only heuristic when there is NO TMS feed (undefined)", () => {
    expect(ruleReeferFuelDiversion(base()).fired).toBe(true);
  });

  it("rule body: gates OFF when TMS shows no temperature-controlled load ran in the window (false)", () => {
    expect(ruleReeferFuelDiversion({ ...base(), reeferLoadInWindow: false }).fired).toBe(false);
  });

  it("rule body: fires and cites the load when TMS confirms a reefer load ran (true)", () => {
    const fired = ruleReeferFuelDiversion({ ...base(), reeferLoadInWindow: true });
    expect(fired.fired).toBe(true);
    expect(fired.evidence).toMatchObject({ reeferLoadInWindow: true });
  });

  it("TEMPORARILY SUPPRESSED at the engine level (catalog) — never reaches the alert pipeline until McLeod", () => {
    expect(ids(base())).not.toContain("reefer_fuel_diversion");
    expect(ids({ ...base(), reeferLoadInWindow: true })).not.toContain("reefer_fuel_diversion");
  });
});

describe("fuel_while_driver_home — TMS (McLeod) driver-home gate (opt-in, corroboration-only)", () => {
  const homeSig = (): RuleResult => ({ ruleId: "fuel_while_driver_home", fired: true, severity: "medium", message: "", evidence: {} });

  it("does NOT fire when there is no TMS feed (driverHomeAtFill undefined)", () => {
    expect(ids(ctx())).not.toContain("fuel_while_driver_home");
  });

  it("does NOT fire when the driver was on duty (false)", () => {
    expect(ids(ctx({ driverHomeAtFill: false }))).not.toContain("fuel_while_driver_home");
  });

  it("fires and cites the home-time window when the fill landed on home time (true)", () => {
    const fired = runAllRules(ctx({ driverHomeAtFill: true })).find((r) => r.ruleId === "fuel_while_driver_home");
    expect(fired).toBeDefined();
    expect(fired!.severity).toBe("medium");
    expect(fired!.evidence).toMatchObject({ driverHomeAtFill: true });
  });

  it("is corroboration-only — a lone driver-home signal never raises a case", () => {
    expect(correlateSignals([homeSig()]).level).toBe("clear");
  });

  it("since CF5 it no longer lifts a short tank rise into an alert — it stays a review", () => {
    const c = correlateSignals([homeSig(), { ruleId: "tank_fill_short", fired: true, severity: "medium", message: "", evidence: {} }]);
    expect(c.level).toBe("review");
    expect(c.axes).toEqual(["volume"]);
    expect(c.unscoredSignals.map((s) => s.ruleId)).toEqual(["fuel_while_driver_home"]);
  });
});

describe("hardening — time confidence (EFS auth-time vs telematics)", () => {
  it("suppresses off-hours + rapid-repeat when the posted time is UNcorroborated (timeConfirmed=false)", () => {
    // 02:00 Chicago posted time would fire off_hours, but we couldn't corroborate it (may be an EFS
    // authorization time, not the pump time) → suppress rather than flag a possibly-wrong clock.
    const c = ctx({ txn: txn({ fueledAt: "2026-06-10T07:00:00Z", timeConfirmed: false, odometer: 99450 }) });
    const out = ids(c);
    expect(out).not.toContain("off_hours_fueling");
    expect(out).not.toContain("rapid_repeat_fueling");
    expect(out).not.toContain("odometer_implausible_jump"); // implied-speed needs a reliable interval
  });

  it("uses the telematics eventAt (not the wrong posted time) for off-hours when corroborated", () => {
    // EFS posted 02:00 Chicago (would be off-hours), but telematics says the truck actually fueled at
    // 12:00 Chicago → eventAt governs and off_hours does NOT fire.
    const c = ctx({
      txn: txn({ fueledAt: "2026-06-10T07:00:00Z", eventAt: "2026-06-10T17:00:00Z", timeConfirmed: true }),
    });
    expect(ids(c)).not.toContain("off_hours_fueling");
  });

  it("still flags real off-hours fueling confirmed by telematics", () => {
    const c = ctx({
      txn: txn({ fueledAt: "2026-06-10T07:00:00Z", eventAt: "2026-06-10T07:00:00Z", timeConfirmed: true }),
    });
    expect(ids(c)).toContain("off_hours_fueling"); // 02:00 Chicago, corroborated → genuine
  });

  it("rapid-repeat measures the interval between telematics eventAt instants", () => {
    // Previous fill's true (telematics) time is 17:00; this one 18:00 → 1h apart → within the 4h window.
    const prev = { ...txn(), id: "prev", fueledAt: "2026-06-08T02:00:00Z", eventAt: "2026-06-08T17:00:00Z", odometer: 99400, timeConfirmed: true };
    const c = ctx({
      previousTxn: prev,
      txn: txn({ fueledAt: "2026-06-08T03:00:00Z", eventAt: "2026-06-08T18:00:00Z", odometer: 99450, timeConfirmed: true }),
    });
    expect(ids(c)).toContain("rapid_repeat_fueling");
  });
});

describe("hardening — odometer correctness (±5 cross-source)", () => {
  it("fires odometer_mismatch when the two sources differ by more than the tolerance", () => {
    const c = ctx({ crossSourceOdometer: 100020 }); // entered 100000, other source 100020 → 20 mi
    expect(ids(c)).toContain("odometer_mismatch");
  });
  it("does not fire within ±5 miles", () => {
    expect(ids(ctx({ crossSourceOdometer: 100003 }))).not.toContain("odometer_mismatch");
  });

  it("does NOT fire on a GPS-sourced odometer even with a large diff (GPS bias, display-only)", () => {
    // GPS-derived odometer carries a big per-truck bias a single offset can't absorb → never flag on it.
    expect(ids(ctx({ crossSourceOdometer: 100020, crossSourceOdometerSource: "gps" }))).not.toContain("odometer_mismatch");
    expect(ids(ctx({ crossSourceOdometer: 100020, crossSourceOdometerSource: "reconstructed" }))).not.toContain("odometer_mismatch");
  });
  it("still fires on an OBD-sourced odometer beyond tolerance", () => {
    expect(ids(ctx({ crossSourceOdometer: 100020, crossSourceOdometerSource: "obd" }))).toContain("odometer_mismatch");
  });

  it("a learned per-vehicle offset absorbs a constant dash↔Samsara gap (no false flag)", () => {
    // Truck's dash reads 1,200 mi above Samsara's OBD on every fill. Without calibration this fires; with
    // the learned offset applied it doesn't, because entered≈samsara+offset.
    const calibrated: VehicleView = { ...vehicle, odometerOffset: 1200 };
    expect(ids(ctx({ crossSourceOdometer: 98800 }))).toContain("odometer_mismatch"); // raw 1,200 gap
    expect(ids(ctx({ vehicle: calibrated, crossSourceOdometer: 98800 }))).not.toContain("odometer_mismatch");
  });

  it("still fires when a fill deviates from the established offset beyond tolerance", () => {
    const calibrated: VehicleView = { ...vehicle, odometerOffset: 1200 };
    // Expected entered ≈ 98800 + 1200 = 100000; this fill entered 100000 but samsara says 98750 → 50 off.
    expect(ids(ctx({ vehicle: calibrated, crossSourceOdometer: 98750 }))).toContain("odometer_mismatch");
  });
});

describe("Phase 5 — implausibly huge odometer diff is DATA QUALITY, not theft", () => {
  it("reclassifies a 27,000-mi diff as odometer_entry_suspect (low), not odometer_mismatch (high/theft)", () => {
    const c = ctx({ crossSourceOdometer: 127001 }); // entered 100000 vs 127001 → 27,001 mi
    const out = runAllRules(c);
    const idList = out.map((r) => r.ruleId);
    expect(idList).toContain("odometer_entry_suspect");
    expect(idList).not.toContain("odometer_mismatch");
    expect(out.find((r) => r.ruleId === "odometer_entry_suspect")!.severity).toBe("low");
  });

  it("odometer_entry_suspect carries zero theft weight (never inflates a correlated case)", () => {
    const r = (ruleId: RuleId): RuleResult => ({ ruleId, fired: true, severity: "low", message: "", evidence: {} });
    expect(correlateSignals([r("odometer_entry_suspect")]).level).toBe("clear");
    // Weight-0 → excluded from the correlated signal set entirely; adding it changes nothing.
    const alone = correlateSignals([r("tank_fill_short")]);
    const withSuspect = correlateSignals([r("odometer_entry_suspect"), r("tank_fill_short")]);
    expect(withSuspect.level).toBe(alone.level);
    expect(withSuspect.signals.some((s) => s.ruleId === "odometer_entry_suspect")).toBe(false);
  });

  it("a normal (theft-plausible) diff still fires odometer_mismatch", () => {
    expect(ids(ctx({ crossSourceOdometer: 100020 }))).toContain("odometer_mismatch");
  });

  it("is gated OBD-only like odometer_mismatch (no GPS/reconstructed)", () => {
    expect(ids(ctx({ crossSourceOdometer: 127001, crossSourceOdometerSource: "gps" }))).not.toContain("odometer_entry_suspect");
  });
});

describe("learnTankSensorReliability", () => {
  const fills = (ratios: number[]) => ratios.map((r) => ({ observedRiseGal: r * 100, billedGallons: 100 }));
  it("marks a single-tank truck reliable (ratio clusters ≈1)", () => {
    const r = learnTankSensorReliability(fills([0.98, 1.02, 1.0, 0.95, 1.05, 1.01, 0.99, 1.0]));
    expect(r).not.toBeNull();
    expect(r!.reliable).toBe(true);
    expect(r!.ratio).toBeCloseTo(1.0, 1);
  });
  it("marks a dual-independent-tank truck UNreliable (ratio ≈0.5)", () => {
    const r = learnTankSensorReliability(fills([0.5, 0.48, 0.52, 0.49, 0.51, 0.5, 0.47, 0.53]));
    expect(r!.reliable).toBe(false);
  });
  it("marks an erratic sensor UNreliable (wide swings)", () => {
    const r = learnTankSensorReliability(fills([1.9, 0.1, 1.0, 0.5, 1.4, 0.2, 1.7, 0.3]));
    expect(r!.reliable).toBe(false);
  });
  it("returns null until enough samples (evidence floor is 8 — audit A2.2)", () => {
    expect(learnTankSensorReliability(fills([1.0, 1.0]))).toBeNull();
    // A dual-tank truck that logs a few clean single-tank fills early must NOT be prematurely trusted: at the
    // old floor of 4 these 5 clean fills flipped it reliable → false-fired tank_space_exceeded on later
    // both-tank fills. Now it stays null (rules suppressed) until 8 fills of evidence accumulate.
    expect(learnTankSensorReliability(fills([1.0, 0.99, 1.01, 1.0, 0.98]))).toBeNull();
    // With 8 clean fills there IS enough evidence → reliable.
    expect(learnTankSensorReliability(fills([1.0, 0.99, 1.01, 1.0, 0.98, 1.02, 1.0, 0.97]))!.reliable).toBe(true);
  });
  it("marks a swinging dual-tank truck UNreliable even when the MEDIAN lands in-band (real unit 706)", () => {
    // Actual 706 fills: observed/billed ratios swing 0.66–1.21 while the median (1.14) sits in-band; anchoring
    // on 1.0 (not the median) correctly rejects it. (8 fills to clear the evidence floor.)
    const r = learnTankSensorReliability([
      { observedRiseGal: 93.6, billedGallons: 124.61 },
      { observedRiseGal: 40.8, billedGallons: 62.06 },
      { observedRiseGal: 112.8, billedGallons: 95.5 },
      { observedRiseGal: 148.8, billedGallons: 122.57 },
      { observedRiseGal: 117.6, billedGallons: 103.07 },
      { observedRiseGal: 88.2, billedGallons: 118.4 },
      { observedRiseGal: 130.1, billedGallons: 110.2 },
      { observedRiseGal: 51.0, billedGallons: 78.9 },
    ]);
    expect(r!.reliable).toBe(false);
  });
  it("treats physically-impossible ratios (>1: rose more than bought) as NOT reconciling", () => {
    // Overstated capacity / non-linear sensor makes observed rise exceed billed — must not count as reliable.
    expect(learnTankSensorReliability(fills([1.3, 1.25, 1.35, 1.28, 1.4, 1.32, 1.27, 1.31]))!.reliable).toBe(false);
  });
  it("marks a MOSTLY-single-tank truck UNreliable when it has a tail of both-tank (short) fills", () => {
    // 9 single-tank fills reconcile near 1.0 (median stays ~1.0), but 3 both-tank fills only rise ~0.7 of
    // billed — those false-fire tank_space_exceeded (real Freightliner dual-tank case). 3/12 = 25% short.
    const r = learnTankSensorReliability(fills([1.0, 0.98, 1.02, 1.0, 0.97, 1.03, 1.0, 0.99, 1.01, 0.7, 0.68, 0.72]));
    expect(r!.ratio).toBeGreaterThan(0.9); // median still looks fine
    expect(r!.reliable).toBe(false); // …but the both-tank tail makes it unreliable for per-fill checks
  });
  it("stays reliable for a genuine single-tank truck with just one odd fill", () => {
    // 11 good fills + 1 short outlier (1/12 ≈ 8% ≤ 12%) → still reliable; a lone anomaly can still be flagged.
    const r = learnTankSensorReliability(fills([1.0, 0.98, 1.02, 1.0, 0.97, 1.03, 1.0, 0.99, 1.01, 0.96, 1.04, 0.6]));
    expect(r!.reliable).toBe(true);
  });
});

describe("learnOdometerOffset", () => {
  const P = (entered: number, samsara: number) => ({ entered, samsara });

  it("returns the median offset once enough tightly-clustered pairs exist", () => {
    const r = learnOdometerOffset([P(1200, 0), P(1201, 0), P(1199, 0), P(1200, 0)]);
    expect(r).toEqual({ offset: 1200, samples: 4 });
  });

  it("returns null below the minimum sample count", () => {
    expect(learnOdometerOffset([P(1200, 0), P(1201, 0)])).toBeNull();
  });

  it("returns null when pairs don't cluster (noisy, no stable offset)", () => {
    expect(learnOdometerOffset([P(1200, 0), P(50, 0), P(900, 0), P(-300, 0)])).toBeNull();
  });

  it("ignores outliers via the median and clustered majority", () => {
    const r = learnOdometerOffset([P(1200, 0), P(1200, 0), P(1200, 0), P(9999, 0)]);
    expect(r).toEqual({ offset: 1200, samples: 4 }); // 3 of 4 within tolerance → accepted
  });

  it("only considers the most recent `window` pairs", () => {
    const old = Array.from({ length: 8 }, () => P(0, 0)); // stale zero-offset era
    const recent = [P(500, 0), P(501, 0), P(499, 0), P(500, 0)]; // shifted to +500
    const r = learnOdometerOffset([...old, ...recent], { window: 4 });
    expect(r).toEqual({ offset: 500, samples: 4 });
  });
});

describe("hardening — cumulative overfuel", () => {
  it("uses tank-balance mode instead of MPG fallback when confirmed tank evidence exists", () => {
    const c = ctx({
      windowGallons: 386.01,
      windowMiles: 1386.8,
      fuelBalance: {
        mode: "tank_balance", purchasedGallons: 386.01, canonicalTransactionCount: 2,
        startTankGallons: 24, endTankGallons: 192, consumedGallons: 218,
        capacityGallons: 240, sampleCount: 2, mileageBasis: "samsara_obd",
        baselineMpg: 6.5, baselineSource: "vehicle_configured", duplicateGallonsExcluded: 0,
      },
    });
    expect(ids(c)).not.toContain("cumulative_overfuel");
  });

  it("uses the configured vehicle baseline for the MPG fallback", () => {
    const c = ctx({ vehicle: { ...vehicle, tankCapacityGal: 240, baselineMpg: 6.5 }, windowGallons: 386.01, windowMiles: 1386.8 });
    expect(ids(c)).not.toContain("cumulative_overfuel");
  });

  it("fires when window gallons exceed burnable + a tank", () => {
    // 120 gal tank, baseline 6.4 → 100 mi window burns ~15.6 gal; ceiling ≈ 135.6. 400 gal > ceiling.
    const c = ctx({ windowGallons: 400, windowMiles: 100 });
    expect(ids(c)).toContain("cumulative_overfuel");
  });
  it("does not fire for legitimate high-mileage fueling", () => {
    // 2000 mi window can burn ~312 gal; 300 gal purchased is fine.
    const c = ctx({ windowGallons: 300, windowMiles: 2000 });
    expect(ids(c)).not.toContain("cumulative_overfuel");
  });
  it("does not fire when miles are unknown (untrustworthy window → suppressed)", () => {
    const c = ctx({ windowGallons: 400, windowMiles: null });
    expect(ids(c)).not.toContain("cumulative_overfuel");
  });
});

describe("Phase 3 — robust over-fuel window miles", () => {
  const row = (enteredOdometer: number | null, samsaraOdometer: number | null = null, samsaraSource: string | null = null) =>
    ({ enteredOdometer, samsaraOdometer, samsaraSource });

  it("prefers the clean OBD Samsara odometer span over the noisy entered span", () => {
    const rows = [row(100000, 500000, "obd"), row(100050, 500600, "obd")]; // entered barely moves; OBD shows 600 mi
    const r = robustWindowMiles(rows);
    expect(r.basis).toBe("samsara_obd");
    expect(r.miles).toBe(600);
  });

  it("ignores GPS/reconstructed Samsara odometer (different baseline) and uses a clean entered span", () => {
    const rows = [row(100000, 900000, "gps"), row(100600, 930000, "reconstructed")];
    const r = robustWindowMiles(rows);
    expect(r.basis).toBe("entered");
    expect(r.miles).toBe(600);
  });

  it("suppresses (null) when the entered odometer regresses — a bad entry, not real miles", () => {
    const rows = [row(100600), row(100000)]; // later reading below the earlier one
    expect(robustWindowMiles(rows).miles).toBeNull();
  });

  it("returns null when fewer than two usable readings exist", () => {
    expect(robustWindowMiles([row(100000)]).miles).toBeNull();
    expect(robustWindowMiles([row(null, null, "obd")]).miles).toBeNull();
  });

  it("suppresses (null) a NON-ADVANCING entered odometer — the constant-placeholder false-alarm class", () => {
    // The production failure: a stale/placeholder odometer echoed unchanged across two real fuel
    // purchases (e.g. "736" on every fill). It is monotonic, but the span is 0 → NOT usable distance.
    // Returning 0 here made burnable 0 and false-fired cumulative_overfuel on every backfilled fill.
    expect(robustWindowMiles([row(736), row(736)]).miles).toBeNull();
    // …and anything inside the ±1 noise floor is equally not-a-distance.
    expect(robustWindowMiles([row(100000), row(100000.4)]).miles).toBeNull();
  });

  it("still fires on a SMALL but real span — lots of fuel, few miles is exactly the theft signal", () => {
    // A 20-mile span with a big purchase must NOT be suppressed; that is the pattern the rule exists
    // for. The fix targets non-movement only, never genuine low-mileage-high-volume.
    const r = robustWindowMiles([row(100000), row(100020)]);
    expect(r.basis).toBe("entered");
    expect(r.miles).toBe(20);
  });

  it("suppresses (null) when the CLEAN OBD odometer shows no movement, without falling back to entered", () => {
    // OBD is authoritative: if the despiked baseline says the truck didn't move, a noisier entered
    // span must not resurrect a distance. 0-mile windows are ambiguous (yard top-off) → suppress.
    expect(robustWindowMiles([row(100000, 500000, "obd"), row(100600, 500000, "obd")]).miles).toBeNull();
  });
});

// End-to-end: the constant-odometer window must NOT raise cumulative_overfuel through the rule engine.
describe("cumulative_overfuel — constant/stale odometer window (regression for the SOAP backfill flood)", () => {
  it("stays silent when the window's miles are 0 because the odometer never advanced", () => {
    // robustWindowMiles([{736},{736}]) → null (proven in the Phase 3 suite above). The scorer passes
    // that null straight into windowMiles, so the rule must suppress rather than treat burnable as 0.
    const windowMiles = robustWindowMiles([
      { enteredOdometer: 736, samsaraOdometer: null, samsaraSource: null },
      { enteredOdometer: 736, samsaraOdometer: null, samsaraSource: null },
    ]).miles;
    expect(windowMiles).toBeNull();
    const c = ctx({ windowGallons: 259.52, windowMiles });
    expect(ids(c)).not.toContain("cumulative_overfuel");
  });
});

describe("Phase 4 — systematic station-offset (wrong-pin) detection", () => {
  it("flags a station whose fills are consistently ~the same distance away (bad coordinate)", () => {
    // Truck always ~62 mi from the station's stored pin across 5 visits → the pin is wrong, not theft.
    expect(isSystematicStationOffset([61, 63, 62, 62, 64])).toBe(true);
  });

  it("does NOT flag when distances vary trip-to-trip (genuine 'truck was elsewhere')", () => {
    expect(isSystematicStationOffset([60, 5, 120, 3, 200])).toBe(false);
  });

  it("does NOT flag when the truck is essentially at the station (no offset to explain)", () => {
    expect(isSystematicStationOffset([0.2, 0.3, 0.1, 0.4, 0.2])).toBe(false);
  });

  it("requires enough visits before concluding it is systematic", () => {
    expect(isSystematicStationOffset([62, 62])).toBe(false); // < minSamples
  });

  it("tolerates a single outlier within an otherwise tight cluster", () => {
    expect(isSystematicStationOffset([62, 61, 63, 62, 5, 62])).toBe(true); // 5/6 within band
  });
});

describe("hardening — card sharing", () => {
  it("fires card_multi_vehicle when one card fuels 2+ vehicles", () => {
    const c = ctx({ txn: txn({ cardRef: "93509" }), cardVehicleCountInWindow: 3 });
    expect(ids(c)).toContain("card_multi_vehicle");
  });
  it("does not fire for a single-vehicle card", () => {
    expect(ids(ctx({ txn: txn({ cardRef: "93509" }), cardVehicleCountInWindow: 1 }))).not.toContain("card_multi_vehicle");
  });
});

describe("location mismatch (precise state comparison)", () => {
  it("fires (high) only when telematics confirms a different state at the fueling time", () => {
    const fired = runAllRules(ctx({ samsaraLocationMatched: false, locationEvidence: { efsState: "GA", samsaraState: "TX" } }));
    const loc = fired.find((r) => r.ruleId === "location_mismatch");
    expect(loc).toBeTruthy();
    expect(loc!.severity).toBe("high");
    expect(loc!.evidence.samsaraState).toBe("TX");
  });
  it("does not fire when the state matches or is unknown", () => {
    expect(ids(ctx({ samsaraLocationMatched: true }))).not.toContain("location_mismatch");
    expect(ids(ctx({ samsaraLocationMatched: null }))).not.toContain("location_mismatch");
    expect(ids(ctx())).not.toContain("location_mismatch");
  });
});

describe("hardening — tank fill short (Samsara, advisory)", () => {
  // The check only runs for a truck with a configured MONITORED (sensed) tank capacity.
  const monitored: VehicleView = { ...vehicle, tankSensorReliable: true };
  it("fires (low) when the tank rose far less than billed gallons (monitored tank configured)", () => {
    const fired = runAllRules(ctx({ vehicle: monitored, tankFillShortGal: 65, tankObservedRiseGal: 25 }));
    const tank = fired.find((r) => r.ruleId === "tank_fill_short");
    expect(tank).toBeTruthy();
    expect(tank!.severity).toBe("low");
  });
  it("does NOT fire when the sensor is not learned-reliable (dual-tank/unknown) — even on a large shortfall", () => {
    // Default vehicle has tankSensorReliable falsy → single sensor can't reconcile a possibly-two-tank fill
    // → suppress rather than false-flag.
    expect(ids(ctx({ tankFillShortGal: 65, tankObservedRiseGal: 25 }))).not.toContain("tank_fill_short");
  });
  it("does not fire when the shortfall is absent or zero", () => {
    expect(ids(ctx())).not.toContain("tank_fill_short");
    expect(ids(ctx({ tankFillShortGal: 0 }))).not.toContain("tank_fill_short");
  });
  it("does NOT fire on a small sensor-noise shortfall within tolerance (monitored tank configured)", () => {
    // 0.4 gal short on a 90-gal fill (~27 gal sensor tolerance) is noise, not siphoning — must stay quiet.
    expect(ids(ctx({ vehicle: monitored, tankFillShortGal: 0.4, tankObservedRiseGal: 89.6 }))).not.toContain("tank_fill_short");
    // Just under the tolerance still doesn't fire.
    expect(ids(ctx({ vehicle: monitored, tankFillShortGal: 20 }))).not.toContain("tank_fill_short");
  });
});

describe("hardening — expected odometer band (padding)", () => {
  // The truck arrives with fuel in it. `expectedMiles` = (span + one full tank) x baseline — which is
  // `cumulative_overfuel`'s own allowance applied to the miles side — and the rule fires past TWICE
  // that. Fixtures below: 120 gal tank, 6.4 MPG baseline, 90 gal bought → expectedMiles 1,344, so the
  // firing threshold is 2,688 mi.
  it("flags miles far exceeding what the fuel could cover", () => {
    // 99,400 → 130,000 = 30,600 mi, eleven times a ceiling that already grants a full tank. This is
    // the shape of what survives in production: 801,772 miles between two fills, an implied 1,974 MPG.
    expect(ids(ctx({ txn: txn({ odometer: 130000 }) }))).toContain("expected_odometer_band");
  });

  // ⚠ THIS FIXTURE USED TO BE THE ONE ABOVE, and it was itself a false positive. 1,600 miles on 90
  // gal reads as 17.8 MPG only if the tank started empty; on 90 bought plus 120 carried it is 7.6 MPG,
  // which is an ordinary week for a tractor. The old ceiling ignored the carried fuel, so the rule
  // accused every truck that bought less than it drove — measured at 86.8% of fills under 5 gal and
  // 82.4% of fills under 20, against 1.8% of full-tank fills.
  it("stays silent when the miles are covered by fuel the truck was already carrying", () => {
    expect(ids(ctx({ txn: txn({ odometer: 101000 }) }))).not.toContain("expected_odometer_band");
  });

  // The loudest instance of the same defect, and the one that put this on the queue: unit 634 bought
  // 0.03 gal on 2026-05-28 and moved 31 miles, so the old ceiling was 0.03 x 6.15 x 2 = 0.37 mi and
  // ANY movement cleared it. 46 fills fleet-wide are under 5 gallons; each was a guaranteed fire.
  it("stays silent on a splash purchase, which measures how partial the fill was and nothing else", () => {
    const c = ctx({ txn: txn({ gallons: 0.03, odometer: 99431 }) });
    expect(ids(c)).not.toContain("expected_odometer_band");
  });

  // `cumulative_overfuel`'s argument, verbatim: without a capacity source the rule cannot grant the
  // legitimate one-tank reserve, and judging with a 0-gallon tank IS the defect being fixed rather
  // than a conservative fallback. Costs one of today's 430 production fires.
  it("suppresses itself on a truck with no capacity source rather than judging it against an empty tank", () => {
    const noTank: VehicleView = { ...vehicle, tankCapacityGal: 0 };
    expect(resolveCapacity(noTank).confidence).toBe("none");
    expect(ids(ctx({ vehicle: noTank, txn: txn({ odometer: 130000 }) }))).not.toContain("expected_odometer_band");
  });

  it("shows the reviewer the allowance it granted, and which source granted it", () => {
    // A ceiling nobody can decompose is a ceiling nobody trusts: the tank and its provenance are named
    // beside the total rather than folded into it.
    const fired = runAllRules(ctx({ txn: txn({ odometer: 130000 }) }))
      .find((r) => r.ruleId === "expected_odometer_band")!;
    expect(fired.evidence).toMatchObject({ tankGallons: 120, capacitySource: "entered", expectedMiles: 1344 });
    expect(fired.message).toContain("plus a full 120 gal tank");
  });

  // ⚠ THE ALLOWANCE COMES FROM `resolveCapacity`, NOT FROM `vehicle.tankCapacityGal`, and without this
  // case the two are indistinguishable — every other fixture here has only an entered capacity, so
  // swapping the resolver for the raw field passes all of them. It matters because a truck whose
  // ENTERED tank is wrong is exactly the truck this rule would misjudge: 101 of 145 disagreed with the
  // sensor-learned value when §0.3a measured it. Physics wins, so the ceiling is built on 240.
  it("grants the sensor-learned tank, not the entered one, when the two disagree", () => {
    const learned: VehicleView = { ...vehicle, tankCapacityGal: 120, sensorCapacityGal: 240 };
    expect(resolveCapacity(learned)).toMatchObject({ gallons: 240, source: "sensor", divergent: true });
    // 3,000 mi on 90 gal: over the entered tank's ceiling (2,688) and under the learned one (4,224).
    const c = ctx({ vehicle: learned, txn: txn({ odometer: 102400 }) });
    expect(ids(c)).not.toContain("expected_odometer_band");
    // …and the entered-capacity truck beside it, same fill, IS accused — so the assertion above is
    // about the resolver and not about the number happening to be large.
    expect(ids(ctx({ txn: txn({ odometer: 102400 }) }))).toContain("expected_odometer_band");
  });

  // The change may only ever REMOVE accusations. `cap >= 0`, so the new ceiling is never lower than
  // the old one — asserted rather than asserted-in-a-comment, because a later edit that reintroduced
  // a divisor or dropped the tank term would be invisible to every case above.
  it("never accuses a fill the old, tank-blind ceiling would have cleared", () => {
    for (const [gallons, odo] of [[90, 130000], [0.03, 99431], [90, 101000], [150, 104000]] as const) {
      const c = ctx({ txn: txn({ gallons, odometer: odo }) });
      const fires = ids(c).includes("expected_odometer_band");
      const miles = odo - 99400;
      const oldWouldFire = miles > gallons * 6.4 * 2;
      expect(!fires || oldWouldFire).toBe(true);
    }
  });
});

describe("reconcileAnomalies (audit M5)", () => {
  it("inserts new fired rules and supersedes stale open ones", () => {
    const fired = runAllRules(ctx({ txn: txn({ odometer: 99300 }) })); // regression (+ mpg)
    const existing = [
      { id: "a1", rule_id: "off_hours_fueling", status: "open", source: "rules" },
      { id: "a2", rule_id: "odometer_regression", status: "investigating", source: "rules" },
    ];
    const { toInsert, toSupersedeIds } = reconcileAnomalies(existing, fired);
    // regression already has an active (investigating) anomaly → not re-inserted, not superseded
    expect(toInsert.map((r) => r.ruleId)).not.toContain("odometer_regression");
    // off_hours no longer fires and is open → superseded
    expect(toSupersedeIds).toContain("a1");
  });

  it("does not let a closed historical case suppress a new recurrence", () => {
    const fired: RuleResult = { ruleId: "theft_case" as RuleId, fired: true, severity: "high", message: "repeat", evidence: {} };
    const result = reconcileAnomalies(
      [{ id: "closed", rule_id: "theft_case", status: "dismissed", source: "rules" }],
      [fired],
    );
    expect(result.toInsert).toEqual([fired]);
  });
});

describe("milesSinceLast — OBD odometer source of truth", () => {
  const obd = (odometer: number, samsaraOdometer: number): TxnView =>
    txn({ odometer, samsaraOdometer, samsaraOdometerSource: "obd" });

  it("prefers the OBD odometer span when BOTH fills have an OBD reading", () => {
    // Entered span says 500 mi (noisy); OBD span says 480 mi (precise) → use OBD.
    const prev = obd(99_000, 500_000);
    const cur = obd(99_500, 500_480);
    expect(milesSinceLast(cur, prev)).toBe(480);
  });

  it("does NOT mix sources — falls back to the entered span when either fill lacks an OBD reading", () => {
    const prevObd = obd(99_000, 500_000);
    const curEntered = txn({ odometer: 99_600 }); // no OBD
    // Must use the entered span (600), never OBD-cur vs entered-prev (which would be a wrong scale).
    expect(milesSinceLast(curEntered, prevObd)).toBe(600);
  });

  it("falls back to the entered span when the OBD span is non-positive (reconstruction gap/rollback)", () => {
    const prev = obd(99_000, 500_500); // OBD reads HIGHER than cur (bad) → span ≤ 0
    const cur = obd(99_400, 500_400);
    expect(milesSinceLast(cur, prev)).toBe(400); // entered span governs
  });

  it("ignores a GPS/reconstructed cross-source odometer (only 'obd' is trusted for miles)", () => {
    const prev = txn({ odometer: 99_000, samsaraOdometer: 500_000, samsaraOdometerSource: "gps" });
    const cur = txn({ odometer: 99_700, samsaraOdometer: 500_480, samsaraOdometerSource: "gps" });
    expect(milesSinceLast(cur, prev)).toBe(700); // entered span, GPS odometer not used
  });
});

describe("reefer fuel diversion (ULSD pumped into the reefer)", () => {
  const div = (over = {}) =>
    ctx({
      txn: txn({ gallons: 80, tankType: "tractor" }),
      reeferPaired: true,
      orgUsesReeferFuel: true,
      reeferDiversionTractorGal: 300,
      reeferDiversionReeferGal: 0,
      ...over,
    });

  it("rule body: fires when a reefer-hauling, active truck buys ULSD but no reefer fuel (fleet uses ULSR)", () => {
    expect(ruleReeferFuelDiversion(div()).fired).toBe(true);
  });

  it("rule body: does NOT fire when the fleet never codes reefer (ULSR) fuel — no basis to accuse", () => {
    expect(ruleReeferFuelDiversion(div({ orgUsesReeferFuel: false })).fired).toBe(false);
  });

  it("rule body: does NOT fire when the truck does not haul a reefer", () => {
    expect(ruleReeferFuelDiversion(div({ reeferPaired: false })).fired).toBe(false);
  });

  it("rule body: does NOT fire when the truck IS buying reefer fuel", () => {
    expect(ruleReeferFuelDiversion(div({ reeferDiversionReeferGal: 45 })).fired).toBe(false);
  });

  it("rule body: does NOT fire when the truck is inactive (little ULSD → parked reefer needs no fuel)", () => {
    expect(ruleReeferFuelDiversion(div({ reeferDiversionTractorGal: 40 })).fired).toBe(false);
  });

  it("rule body: does NOT fire on a reefer (ULSR) fill itself", () => {
    expect(ruleReeferFuelDiversion(div({ txn: txn({ gallons: 40, tankType: "reefer" }) })).fired).toBe(false);
  });

  it("engine: temporarily suppressed — a would-fire context produces NO anomaly (until McLeod)", () => {
    expect(ids(div())).not.toContain("reefer_fuel_diversion");
  });

  it("a lone diversion signal is a review", () => {
    const c = correlateSignals([{ ruleId: "reefer_fuel_diversion", fired: true, severity: "medium", message: "m", evidence: {} }]);
    expect(c.level).toBe("review");
    expect(c.axes).toContain("reefer");
  });

  it("diversion + tank_fill_short (two axes) escalates to an alert", () => {
    const c = correlateSignals([
      { ruleId: "reefer_fuel_diversion", fired: true, severity: "medium", message: "m", evidence: {} },
      { ruleId: "tank_fill_short", fired: true, severity: "low", message: "m", evidence: {} },
    ]);
    expect(c.level).toBe("alert");
    expect(c.axes).toEqual(expect.arrayContaining(["reefer", "volume"]));
  });
});

// ── WP2 — evasion-vector closure + the exported "why" surface ─────────────────────────────────────
describe("WP2 P-1 hardening — OBD-basis miles survive a bad odometer entry", () => {
  // Both fills carry OBD readings → milesSinceLast uses the OBD span (600 mi), which is INDEPENDENT
  // of the garbage entered odometer. Suppressing the consumption rules here was the evasion vector:
  // enter a wildly wrong odometer (weight-0 entry_suspect) and mpg/topoff/band go silent for free.
  const obdTxn = txn({ odometer: 250000, samsaraOdometer: 100000, samsaraOdometerSource: "obd", gallons: 200 });
  const obdPrev: TxnView = { ...txn(), id: "prev", fueledAt: "2026-06-08T17:00:00Z", odometer: 99400, samsaraOdometer: 99400, samsaraOdometerSource: "obd" };

  it("entry_suspect with an OBD miles basis does NOT suppress the consumption rules", () => {
    // entered 250,000 vs OBD 100,000 → entry_suspect; OBD span = 600 mi, 200 gal → 3 mpg ≪ baseline.
    const out = runAllRules(ctx({ vehicle: reliable, txn: obdTxn, previousTxn: obdPrev, crossSourceOdometer: 100000, crossSourceOdometerSource: "obd" }));
    const idList = out.map((r) => r.ruleId);
    expect(idList).toContain("odometer_entry_suspect");
    expect(idList).toContain("mpg_deviation"); // stayed alive — miles came from OBD, not the bad entry
  });

  it("entered-basis miles still suppress (no trustworthy fallback) — prior behavior preserved", () => {
    const out = runAllRules(ctx({ vehicle: reliable, txn: txn({ odometer: 99450 }), crossSourceOdometer: 130000 }));
    const idList = out.map((r) => r.ruleId);
    expect(idList).toContain("odometer_entry_suspect");
    expect(idList).not.toContain("mpg_deviation");
  });
});

describe("WP2 — explainCaseOutcome (every outcome is explainable, including clear)", () => {
  const sig = (ruleId: RuleId, axis: string, weight: number) =>
    ({ ruleId, axis, weight }) as { ruleId: RuleId; axis: SignalAxis; weight: number };

  it("no signals → plain sentence", () => {
    expect(explainCaseOutcome("clear", 0, [])).toMatch(/No detection signals/);
  });
  it("clear with a sub-threshold signal names it and shows the threshold math", () => {
    const s = explainCaseOutcome("clear", 55, [sig("odometer_regression", "odometer", 55)]);
    expect(s).toContain("odometer_regression (55)");
    expect(s).toContain(`< ${CORRELATION_THRESHOLDS.review}`);
    expect(s).toContain(`< ${CORRELATION_THRESHOLDS.alertScore}`);
  });
  it("review explains the missing corroboration", () => {
    const s = explainCaseOutcome("review", 60, [sig("card_multi_vehicle", "behavior", 60)]);
    expect(s).toMatch(/review/);
    expect(s).toContain(`${CORRELATION_THRESHOLDS.alertScore}`);
  });
  it("alert explains overwhelming vs corroborated", () => {
    expect(explainCaseOutcome("alert", 90, [sig("tank_space_exceeded", "volume", 90)])).toMatch(/overwhelming/i);
    expect(
      explainCaseOutcome("alert", 125, [sig("cumulative_overfuel", "consumption", 75), sig("location_mismatch", "location", 50)]),
    ).toMatch(/independent signal axes/);
  });
});

// ── WP3/WP3b — card_multi_vehicle: true card identity; learned = evidence-only, manual = ground truth ─
describe("WP3b card_multi_vehicle (169-false-alarm regression suite)", () => {
  it("THE 169 CLASS: a LEARNED-assignment mismatch alone (count 1) NEVER fires — era changes and", () => {
    // slip-seat secondary trucks are not misuse; statistical inference can't raise an alarm by itself.
    const c = ctx({ txn: txn({ cardRef: "7083050099023917521" }), cardVehicleCountInWindow: 1, cardAssignedVehicleId: "other-truck" });
    expect(runAllRules(c).find((r) => r.ruleId === "card_multi_vehicle")).toBeUndefined();
  });
  it("a MANUAL (human-declared) assignment mismatch fires even as a single event", () => {
    const c = ctx({ txn: txn({ cardRef: "7083050099023917521" }), cardVehicleCountInWindow: 1, cardManualAssignedVehicleId: "other-truck" });
    const out = runAllRules(c).find((r) => r.ruleId === "card_multi_vehicle");
    expect(out).toBeTruthy();
    expect(out!.evidence.manualAssignedVehicleId).toBe("other-truck");
  });
  it("manual assignment matching the fill's truck stays silent", () => {
    expect(ids(ctx({ txn: txn({ cardRef: "7083050099023917521" }), cardVehicleCountInWindow: 1, cardManualAssignedVehicleId: "v1" }))).not.toContain("card_multi_vehicle");
  });
  it("the classic ≥2-vehicles split-use signal still fires, enriched by the as-of assignment", () => {
    const out = runAllRules(ctx({ txn: txn({ cardRef: "93509" }), cardVehicleCountInWindow: 2, cardAssignedVehicleId: "other-truck" })).find((r) => r.ruleId === "card_multi_vehicle");
    expect(out).toBeTruthy();
    expect(out!.message).toContain("other than the card's usual one");
  });
  it("count 1 with no assignments of any kind → silent", () => {
    expect(ids(ctx({ txn: txn({ cardRef: "93509" }), cardVehicleCountInWindow: 1 }))).not.toContain("card_multi_vehicle");
  });
  it("an unattributed fill never fires the manual-mismatch variant", () => {
    expect(
      ids(ctx({ txn: txn({ cardRef: "93509", vehicleId: null }), previousTxn: null, cardVehicleCountInWindow: 1, cardManualAssignedVehicleId: "other-truck" })),
    ).not.toContain("card_multi_vehicle");
  });
});

// ── WP3c — EFS masked the PAN: a card we cannot NAME is a card we never accuse ───────────────────
describe("WP3c card_multi_vehicle identifiability gate (masked-card false-alert class)", () => {
  it("an unidentifiable card (masked ref, no control number) never fires, whatever the count says", () => {
    const c = ctx({ txn: txn({ cardRef: "708305XXXXXX1234" }), cardIdentifiable: false, cardVehicleCountInWindow: 4 });
    expect(ids(c)).not.toContain("card_multi_vehicle");
  });
  it("…and never fires the manual-mismatch variant either", () => {
    const c = ctx({ txn: txn({ cardRef: "708305XXXXXX1234" }), cardIdentifiable: false, cardVehicleCountInWindow: 1, cardManualAssignedVehicleId: "other-truck" });
    expect(ids(c)).not.toContain("card_multi_vehicle");
  });
  it("fails CLOSED when the caller never resolved card context at all", () => {
    const c = ctx({ txn: txn({ cardRef: "93509" }), cardVehicleCountInWindow: 3 });
    delete (c as { cardIdentifiable?: boolean }).cardIdentifiable;
    expect(runAllRules(c).find((r) => r.ruleId === "card_multi_vehicle")).toBeUndefined();
  });
  it("still fires normally once the card IS identifiable", () => {
    const c = ctx({ txn: txn({ cardRef: "7083050099023917521" }), cardIdentifiable: true, cardVehicleCountInWindow: 3 });
    expect(ids(c)).toContain("card_multi_vehicle");
  });
});

// ── WP4 — odometer hardening: tolerance, OBD arbitration, basis-gated caps, span gallons ──────────
describe("WP4 odometer_regression (tolerance + OBD arbitration)", () => {
  it("a regression within the odometer tolerance (10 mi) is entry noise — silent", () => {
    expect(ids(ctx({ txn: txn({ odometer: 99395 }) }))).not.toContain("odometer_regression"); // −5 mi
  });
  it("a regression beyond tolerance still fires (no OBD to arbitrate)", () => {
    expect(ids(ctx({ txn: txn({ odometer: 99300 }) }))).toContain("odometer_regression"); // −100 mi
  });
  it("OBD agrees with THIS entry → the previous entry was wrong — silent (data-quality on prev)", () => {
    const out = ids(ctx({ txn: txn({ odometer: 99300 }), crossSourceOdometer: 99302, crossSourceOdometerSource: "obd" }));
    expect(out).not.toContain("odometer_regression");
  });
  it("OBD disagrees with THIS entry → the mismatch classifies the defect; regression never double-shows", () => {
    const out = ids(ctx({ txn: txn({ odometer: 99300 }), crossSourceOdometer: 99500, crossSourceOdometerSource: "obd" }));
    expect(out).toContain("odometer_mismatch");
    expect(out).not.toContain("odometer_regression");
  });
});

describe("WP4 daily-cap / implausible-jump are ENTERED-basis checks (team drivers on OBD never flag)", () => {
  it("an OBD miles basis (real driving) suppresses the implied-speed check", () => {
    // Entered span implies 50,000 mi in 48h, but both fills carry OBD — the OBD span (600 mi) governs.
    const cur = txn({ odometer: 150000, samsaraOdometer: 100000, samsaraOdometerSource: "obd" });
    const prev: TxnView = { ...txn(), id: "prev", fueledAt: "2026-06-08T17:00:00Z", odometer: 100000, samsaraOdometer: 99400, samsaraOdometerSource: "obd" };
    const out = ids(ctx({ txn: cur, previousTxn: prev }));
    expect(out).not.toContain("odometer_implausible_jump");
    expect(out).not.toContain("odometer_daily_cap");
  });
  it("a genuine team-style OBD span (1,200 mi/day) never fires the daily cap", () => {
    const cur = txn({ fueledAt: "2026-06-09T17:00:00Z", odometer: 101800, samsaraOdometer: 101800, samsaraOdometerSource: "obd", fueledAtPrecision: "date" });
    const prev: TxnView = { ...txn(), id: "prev", fueledAt: "2026-06-08T17:00:00Z", odometer: 99400, samsaraOdometer: 99400, samsaraOdometerSource: "obd", fueledAtPrecision: "date" };
    expect(ids(ctx({ txn: cur, previousTxn: prev }))).not.toContain("odometer_daily_cap");
  });
  it("entered-basis implausible jump still fires (fraud check preserved)", () => {
    expect(ids(ctx({ txn: txn({ odometer: 200000 }) }))).toContain("odometer_implausible_jump");
  });
});

describe("WP4 intermediate (skipped-fill) gallons enter the consumption math", () => {
  // 600 mi span; current fill 90 gal → 6.67 mpg (normal). But a skipped blank-odometer fill added
  // 60 gal inside the span → true MPG = 600/150 = 4.0, a 40% drop below the 6.4 baseline.
  it("mpg_deviation catches a drop that vanished gallons used to hide", () => {
    const out = ids(ctx({ vehicle: reliable, intermediateGallons: 60 }));
    expect(out).toContain("mpg_deviation");
  });
  it("without the intermediate fuel the same fill reads clean (control)", () => {
    expect(ids(ctx({ vehicle: reliable }))).not.toContain("mpg_deviation");
  });
  it("computedMpg includes extra gallons", () => {
    expect(computedMpg(txn(), { ...txn(), id: "p", odometer: 99400 }, 60, 0)).toBeCloseTo(4.0, 1);
    expect(computedMpg(txn(), { ...txn(), id: "p", odometer: 99400 }, 0, 0)).toBeCloseTo(6.67, 1);
  });
});

// ── WP6 — MPG/baseline integrity ──────────────────────────────────────────────────────────────────
describe("WP6 temperature-aware cold derate (real cold governs; calendar is the floor)", () => {
  it("real deep cold outside winter months now earns the allowance (Oct cold snap)", () => {
    expect(coldWeatherDeratePct("2026-10-15T12:00:00Z", 15)).toBe(10); // ≤20°F
    expect(coldWeatherDeratePct("2026-10-15T12:00:00Z", 28)).toBe(5); // ≤32°F
    expect(coldWeatherDeratePct("2026-10-15T12:00:00Z", 60)).toBe(0);
  });
  it("a warm winter day KEEPS the calendar leniency — the derate only ever widens vs pre-WP6", () => {
    expect(coldWeatherDeratePct("2026-01-15T12:00:00Z", 65)).toBe(10); // max(calendar 10, temp 0)
    expect(coldWeatherDeratePct("2026-01-15T12:00:00Z", null)).toBe(10); // no temp → calendar
    expect(coldWeatherDeratePct("2026-06-15T12:00:00Z")).toBe(0);
  });
  it("mpg_deviation consumes the fill's ambient temperature", () => {
    // 600 mi / 150 gal = 4.0 mpg vs baseline 6.4 → 37.5% drop; even 15% + 10 cold = 25% floor still fires,
    // but a summer-temp fill vs a deep-cold fill differ in the evidence derate.
    const cold = runAllRules(ctx({ vehicle: reliable, intermediateGallons: 60, ambientTempF: 10 })).find((r) => r.ruleId === "mpg_deviation");
    expect(cold!.evidence.coldWeatherDeratePct).toBe(10);
    const warm = runAllRules(ctx({ vehicle: reliable, intermediateGallons: 60, ambientTempF: 70 })).find((r) => r.ruleId === "mpg_deviation");
    expect(warm!.evidence.coldWeatherDeratePct).toBe(0);
  });
});

describe("WP6 contaminatesBaseline (sustained theft can't self-normalize)", () => {
  it("volume-axis signals contaminate; alert-level cases contaminate", () => {
    expect(contaminatesBaseline("clear", [{ ruleId: "tank_space_exceeded" }])).toBe(true);
    expect(contaminatesBaseline("clear", [{ ruleId: "cumulative_overfuel" }])).toBe(true);
    expect(contaminatesBaseline("alert", [])).toBe(true);
  });
  it("a lone consumption-axis deviation does NOT contaminate (legit efficiency change must move the median)", () => {
    expect(contaminatesBaseline("clear", [{ ruleId: "mpg_deviation" }])).toBe(false);
    expect(contaminatesBaseline("review", [{ ruleId: "card_multi_vehicle" }])).toBe(false);
    expect(contaminatesBaseline("clear", [])).toBe(false);
    expect(contaminatesBaseline(null, null)).toBe(false);
  });
});

describe("WP6 summarizeFillGates (honest-absence surface)", () => {
  it("unreliable sensor → tank/MPG rules listed ineligible", () => {
    const gates = summarizeFillGates(computeFillConfidence(ctx()));
    expect(gates.tankSensor).toBe("unreliable");
    expect(gates.ineligible).toEqual(expect.arrayContaining(["tank_space_exceeded", "tank_fill_short", "mpg_deviation", "implausible_topoff", "mpg_sustained_decline"]));
  });
  it("reliable sensor + measurable fill + OBD odometer → nothing gated", () => {
    const gates = summarizeFillGates(computeFillConfidence(ctx({ vehicle: reliable, crossSourceOdometerSource: "obd" })));
    expect(gates.ineligible).toEqual([]);
  });
  it("GPS-derived odometer source gates the absolute mismatch checks", () => {
    const gates = summarizeFillGates(computeFillConfidence(ctx({ vehicle: reliable, crossSourceOdometerSource: "gps" })));
    expect(gates.ineligible).toEqual(expect.arrayContaining(["odometer_mismatch", "odometer_entry_suspect"]));
  });
});

// ── WP7 — behavioral rules: same-site exemption, truck-local off-hours, market cost outlier ───────
describe("WP7 rapid_repeat_fueling (same-station split purchases exempt)", () => {
  const prevAt = { id: "prev", fueledAt: "2026-06-10T16:30:00Z", odometer: 99400 };
  it("two swipes at the SAME station minutes apart (pre-auth split) never fire", () => {
    const prev: TxnView = { ...txn(), ...prevAt, locationText: "PILOT RAYVILLE 335", state: "LA", city: "RAYVILLE" };
    const cur = txn({ locationText: "Pilot Rayville 335 ", state: "LA", city: "RAYVILLE", odometer: 99400 });
    expect(ids(ctx({ txn: cur, previousTxn: prev }))).not.toContain("rapid_repeat_fueling");
  });
  it("same city/state fallback also exempts when site names are missing", () => {
    const prev: TxnView = { ...txn(), ...prevAt, city: "Dallas", state: "TX" };
    expect(ids(ctx({ txn: txn({ city: "DALLAS", state: "tx", odometer: 99400 }), previousTxn: prev }))).not.toContain("rapid_repeat_fueling");
  });
  it("DIFFERENT stations inside the window still fire, with combined gallons in evidence", () => {
    const prev: TxnView = { ...txn(), ...prevAt, locationText: "PILOT RAYVILLE 335", city: "RAYVILLE", state: "LA" };
    const out = runAllRules(ctx({ txn: txn({ locationText: "LOVES #646", city: "WILLINGTON", state: "CT", odometer: 99400 }), previousTxn: prev })).find((r) => r.ruleId === "rapid_repeat_fueling");
    expect(out).toBeTruthy();
    expect(out!.evidence.combinedGallons).toBe(180);
  });
  it("unknown location never exempts (fires as before)", () => {
    const prev: TxnView = { ...txn(), ...prevAt };
    expect(ids(ctx({ txn: txn({ odometer: 99400 }), previousTxn: prev }))).toContain("rapid_repeat_fueling");
  });
});

describe("WP7 off_hours_fueling (judged in the STATION state's timezone)", () => {
  // Org window 05:00–20:00 America/Chicago. 2026-06-10T11:30:00Z = 06:30 Chicago (in hours) but
  // 04:30 in Nevada (America/Los_Angeles) — off-hours where the truck actually is.
  it("a fill inside office hours but before dawn at the STATION fires (station-local)", () => {
    const out = runAllRules(ctx({ txn: txn({ fueledAt: "2026-06-10T11:30:00Z", state: "NV" }) })).find((r) => r.ruleId === "off_hours_fueling");
    expect(out).toBeTruthy();
    expect(out!.evidence.tz).toBe("America/Los_Angeles");
  });
  it("the same instant with no station state falls back to the org timezone (no fire)", () => {
    expect(ids(ctx({ txn: txn({ fueledAt: "2026-06-10T11:30:00Z" }) }))).not.toContain("off_hours_fueling");
  });
  it("the 24/7 sentinel (unset org config) disables the rule entirely", () => {
    expect(
      ids(ctx({ txn: txn({ fueledAt: "2026-06-10T07:00:00Z" }), operatingHours: { start: "00:00", end: "00:00", tz: "America/Chicago" } })),
    ).not.toContain("off_hours_fueling");
  });
});

describe("WP7 cost_outlier (market variant on the posted-price layer)", () => {
  it("≥35% over the regional posted median fires without any org config", () => {
    const out = runAllRules(ctx({ txn: txn({ pricePerGal: 6.5 }), marketPricePerGal: 4.2 })).find((r) => r.ruleId === "cost_outlier");
    expect(out).toBeTruthy();
    expect(out!.evidence.marketMedianPerGal).toBe(4.2);
  });
  it("a normal spread over the median stays silent; below-market never fires", () => {
    expect(ids(ctx({ txn: txn({ pricePerGal: 4.6 }), marketPricePerGal: 4.2 }))).not.toContain("cost_outlier");
    expect(ids(ctx({ txn: txn({ pricePerGal: 2.0 }), marketPricePerGal: 4.2 }))).not.toContain("cost_outlier");
  });
  it("no market data → variant silent (static org bounds still work)", () => {
    expect(ids(ctx({ txn: txn({ pricePerGal: 9.99 }) }))).not.toContain("cost_outlier");
    const c = ctx({ txn: txn({ pricePerGal: 9.99 }) });
    c.thresholds = { ...c.thresholds, costMaxPerGal: 6 };
    expect(ids(c)).toContain("cost_outlier");
  });
});

// ── WP-CAP — capacity resolver drives the capacity rules ──────────────────────────────────────────
describe("WP-CAP — exceeds_tank_capacity on resolved capacity + confidence tiers", () => {
  it("sensor-VERIFIED capacity fires at the tight org tolerance (5%)", () => {
    const verified: VehicleView = { ...vehicle, sensorCapacityGal: 122 }; // agrees with entered 120 → high
    expect(ids(ctx({ vehicle: verified, txn: txn({ gallons: 130 }) }))).toContain("exceeds_tank_capacity"); // >128.1
    expect(ids(ctx({ vehicle: verified, txn: txn({ gallons: 127 }) }))).not.toContain("exceeds_tank_capacity");
  });

  it("UNVERIFIED (entered-only) capacity needs a 15% overage for the alert-alone critical", () => {
    expect(ids(ctx({ txn: txn({ gallons: 137 }) }))).not.toContain("exceeds_tank_capacity"); // 14% over — not critical
    expect(ids(ctx({ txn: txn({ gallons: 150 }) }))).toContain("exceeds_tank_capacity"); // 25% over — fires
  });

  it("the unverified 5–15% band fires the companion rule instead, a note since CF5", () => {
    const out = runAllRules(ctx({ txn: txn({ gallons: 137 }) }));
    const unverified = out.find((r) => r.ruleId === "exceeds_capacity_unverified");
    expect(unverified).toBeTruthy();
    expect(unverified!.severity).toBe("medium");
    // Since CF5 a note (weight 0): the fill is clear and the rule is recorded, not lost.
    expect(correlateSignals(out).level).toBe("clear");
    expect(correlateSignals(out).unscoredSignals.map((s) => s.ruleId)).toContain("exceeds_capacity_unverified");
    // Once the sensor verifies the capacity the band disappears — main rule governs at tight tolerance.
    const verified: VehicleView = { ...vehicle, sensorCapacityGal: 122 };
    const v = runAllRules(ctx({ vehicle: verified, txn: txn({ gallons: 137 }) }));
    expect(v.map((r) => r.ruleId)).not.toContain("exceeds_capacity_unverified");
    expect(v.map((r) => r.ruleId)).toContain("exceeds_tank_capacity");
  });

  it("sensor-below-entered NO LONGER shrinks the judging capacity (2026-08) — entered governs at low confidence", () => {
    // Someone typed 300 gal; the sensor measures 200. Pre-incident policy let the sensor win and a
    // 240-gal bill fired — but sensor-below-entered is exactly the plateau-peak bias direction, and in
    // production it mass-fired on a healthy 240-gal fleet measured ~177–203. Now the ENTERED value
    // governs at LOW confidence (15% tol → limit 345 → silent), and the disagreement surfaces on
    // Coverage as a divergence for a human to resolve — not as alerts.
    const overEntered: VehicleView = { ...vehicle, tankCapacityGal: 300, sensorCapacityGal: 200 };
    const out = runAllRules(ctx({ vehicle: overEntered, txn: txn({ gallons: 240 }) }));
    expect(out.find((r) => r.ruleId === "exceeds_tank_capacity")).toBeUndefined();
    const rc = resolveCapacity(overEntered);
    expect(rc.gallons).toBe(300);
    expect(rc.confidence).toBe("low");
    expect(rc.divergent).toBe(true); // the Coverage surface still sees the contradiction
    // The bias-free direction is unchanged: a sensor ABOVE the entered record still wins.
    const underEntered: VehicleView = { ...vehicle, tankCapacityGal: 150, sensorCapacityGal: 208 };
    const up = runAllRules(ctx({ vehicle: underEntered, txn: txn({ gallons: 260 }) }));
    expect(up.find((r) => r.ruleId === "exceeds_tank_capacity")).toBeTruthy();
  });

  it("sensor capacity REVIVES detection when no capacity was ever entered (was silently dead)", () => {
    const noEntry: VehicleView = { ...vehicle, tankCapacityGal: 0, sensorCapacityGal: 200 };
    expect(ids(ctx({ vehicle: noEntry, txn: txn({ gallons: 260 }) }))).toContain("exceeds_tank_capacity");
    expect(ids(ctx({ vehicle: { ...vehicle, tankCapacityGal: 0 }, txn: txn({ gallons: 260 }) }))).not.toContain("exceeds_tank_capacity");
  });

  it("self-corroboration: an unverified record + this fill's own big plausible rise → record error, not theft", () => {
    // Entered 120 (unverified). 165 gal billed, tank rose 42→92 (50 pts) → implied ~330 gal — a real
    // (dual/saddle) tank the record under-states. Suppressed; divergence surfacing fixes the record.
    const out = ids(ctx({ txn: txn({ gallons: 165 }), tankPctBefore: 42, tankPctAfter: 92 }));
    expect(out).not.toContain("exceeds_tank_capacity");
    expect(out).not.toContain("exceeds_capacity_unverified");
  });

  it("self-corroboration does NOT rescue a fill whose rise is too small for the bill (fuel didn't go in)", () => {
    // 165 gal billed but the tank only rose 22 points → implied ~750 gal (impossible) → theft stands.
    expect(ids(ctx({ txn: txn({ gallons: 165 }), tankPctBefore: 40, tankPctAfter: 62 }))).toContain("exceeds_tank_capacity");
  });

  it("self-corroboration is NEVER applied to sensor-verified capacity (one fill can't outvote physics history)", () => {
    const verified: VehicleView = { ...vehicle, sensorCapacityGal: 122 };
    // Same big-rise shape as the record-error case above, but capacity is verified → the alert stands.
    expect(ids(ctx({ vehicle: verified, txn: txn({ gallons: 165 }), tankPctBefore: 42, tankPctAfter: 92 }))).toContain("exceeds_tank_capacity");
  });

  it("rise-short corroboration is carried in evidence for the reviewer", () => {
    const out = runAllRules(ctx({ txn: txn({ gallons: 165 }), tankObservedRiseGal: 40 })).find((r) => r.ruleId === "exceeds_tank_capacity");
    expect(out).toBeTruthy();
    expect(out!.evidence.riseCorroborates).toBe(true);
  });

  it("precedence: the capacity signals suppress the redundant top-off, and never double-fire each other", () => {
    const both = runAllRules(ctx({ txn: txn({ gallons: 150 }) })).map((r) => r.ruleId);
    expect(both).toContain("exceeds_tank_capacity");
    expect(both).not.toContain("exceeds_capacity_unverified");
    expect(both).not.toContain("implausible_topoff");
  });

  it("tank_space_exceeded and cumulative_overfuel judge against the ENTERED capacity when the sensor reads lower (2026-08)", () => {
    // Pre-incident these fired off the sensor's 200 against an entered 300 — the biased-low direction.
    // Precision-first now: the entered value sizes free space and the over-fuel ceiling, so neither
    // fires here; the divergence goes to Coverage. Once a HUMAN corrects the record to 200, both
    // tighten to exactly the old detection.
    const overEntered: VehicleView = { ...vehicle, tankCapacityGal: 300, sensorCapacityGal: 200, tankSensorReliable: true };
    expect(ids(ctx({ vehicle: overEntered, txn: txn({ gallons: 160 }), tankPctBefore: 45 }))).not.toContain("tank_space_exceeded");
    const c = ctx({ vehicle: overEntered, windowGallons: 320, windowMiles: 600 });
    expect(ids(c)).not.toContain("cumulative_overfuel");
    // Human-corrected record (entered 200, sensor agrees) → detection is tight again.
    const corrected: VehicleView = { ...vehicle, tankCapacityGal: 200, sensorCapacityGal: 200, tankSensorReliable: true };
    expect(ids(ctx({ vehicle: corrected, txn: txn({ gallons: 160 }), tankPctBefore: 45 }))).toContain("tank_space_exceeded");
    expect(ids(ctx({ vehicle: corrected, windowGallons: 320, windowMiles: 600 }))).toContain("cumulative_overfuel");
  });
});

// ── WP-ATTR — attribution-suspect fills (driver-changed-truck false-alert class) ──────────────────
describe("WP-ATTR — logbook-contradicted attribution gates the vehicle-physics rules", () => {
  it("an attribution-suspect fill fires NO vehicle-relative rules (data-quality, not fraud)", () => {
    // Without the gate this context fires exceeds_tank_capacity + cumulative_overfuel.
    const c = ctx({ txn: txn({ gallons: 150 }), windowGallons: 400, windowMiles: 600, attributionSuspect: true });
    const out = ids(c);
    expect(out).not.toContain("exceeds_tank_capacity");
    expect(out).not.toContain("cumulative_overfuel");
    expect(out).not.toContain("mpg_deviation");
    expect(out).not.toContain("implausible_topoff");
  });

  it("vehicle-independent checks stay alive for a suspect fill", () => {
    const c = ctx({ txn: txn({ pricePerGal: 9.99 }), attributionSuspect: true });
    c.thresholds = { ...c.thresholds, costMaxPerGal: 6 };
    expect(ids(c)).toContain("cost_outlier");
  });

  it("2026-08: MEASURED idle burn widens the over-fuel ceiling; no idle data leaves it unchanged", () => {
    // The truck-6652 incident profile: 269.31 gal bought in 48h, 84 mi driven, 240-gal tank, ~6.6 gal
    // over the old ceiling — while the truck measurably idled for days. burnable = 84/6.63 ≈ 12.67;
    // ceiling(no idle) = 12.67 + 240 + 10 = 262.67 → fires; +10 gal of measured idling → silent.
    const overIdleCtx = (idleGal: number | undefined) =>
      ctx({
        vehicle: { ...vehicle, tankCapacityGal: 240, baselineMpg: 6.63 },
        windowGallons: 269.31,
        windowMiles: 84,
        windowIdleGallons: idleGal,
      });
    expect(ids(overIdleCtx(undefined))).toContain("cumulative_overfuel"); // no measurement → old behavior
    expect(ids(overIdleCtx(0))).toContain("cumulative_overfuel");
    const out = runAllRules(overIdleCtx(10));
    expect(out.find((r) => r.ruleId === "cumulative_overfuel")).toBeUndefined(); // measured idling explains it
    // And when it still fires, the allowance is visible in evidence (a granted-but-insufficient case).
    const still = runAllRules(overIdleCtx(2)).find((r) => r.ruleId === "cumulative_overfuel");
    expect(still).toBeTruthy();
    expect(still!.evidence.idleAllowanceGal).toBe(2);
  });

  it("cumulative_overfuel evidence reports the gallons excluded as attribution-suspect", () => {
    // Window still blows the ceiling on CONFIRMED fills alone → fires, with the exclusion visible.
    const c = ctx({ windowGallons: 400, windowMiles: 600, windowSuspectGallons: 120 });
    const fired = runAllRules(c).find((r) => r.ruleId === "cumulative_overfuel");
    expect(fired).toBeTruthy();
    expect(fired!.evidence.attributionSuspectExcludedGal).toBe(120);
  });

  it("a clean window keeps cumulative_overfuel silent exactly as before (no evidence key when 0 excluded)", () => {
    const c = ctx({ windowGallons: 150, windowMiles: 600 });
    expect(ids(c)).not.toContain("cumulative_overfuel");
  });
});

// ── WP-BEH — behavioral batch hardening ───────────────────────────────────────────────────────────
describe("WP-BEH — rapid_repeat same-site by real distance", () => {
  const at = (lat: number, lng: number, over: Partial<TxnView> = {}) => txn({ stationLat: lat, stationLng: lng, ...over });
  const prev = (lat: number, lng: number) => ({ ...txn(), id: "prev", fueledAt: "2026-06-10T16:30:00Z", odometer: 99990, stationLat: lat, stationLng: lng });

  it("two pins across the road (<1 mi) are ONE site → exempt, even with different names", () => {
    const c = ctx({ txn: at(41.13, -104.8, { locationText: "FJ-CHEYENNE 759" }), previousTxn: { ...prev(41.135, -104.8), locationText: "Pilot Cheyenne" } });
    expect(ids(c)).not.toContain("rapid_repeat_fueling");
  });
  it("two stations in the SAME city but miles apart now fire (string fallback wrongly exempted them)", () => {
    const c = ctx({ txn: at(41.13, -104.8, { city: "Cheyenne", state: "WY", locationText: null }), previousTxn: { ...prev(41.2, -104.6), city: "Cheyenne", state: "WY", locationText: null } });
    expect(ids(c)).toContain("rapid_repeat_fueling");
  });
  it("no coordinates → string fallback behaves exactly as before", () => {
    const c = ctx({ txn: txn({ locationText: "SITE A" }), previousTxn: { ...txn(), id: "prev", fueledAt: "2026-06-10T16:30:00Z", odometer: 99990, locationText: "SITE A" } });
    expect(ids(c)).not.toContain("rapid_repeat_fueling");
  });
});

describe("WP-BEH — impossible_travel (card in two places one truck can't be)", () => {
  const fillAt = (isoTime: string, lat: number, lng: number, over: Partial<TxnView> = {}): TxnView =>
    ({ ...txn(), fueledAt: isoTime, stationLat: lat, stationLng: lng, ...over });

  it("fires when the implied speed between distant pins is impossible, and supersedes rapid_repeat", () => {
    // Cheyenne WY → Denver CO is ~100 mi; 30 minutes apart → ~200 mph.
    const c = ctx({
      txn: fillAt("2026-06-10T17:00:00Z", 41.14, -104.82),
      previousTxn: { ...fillAt("2026-06-10T16:30:00Z", 39.74, -104.99), id: "prev", odometer: 99990 },
    });
    const out = ids(c);
    expect(out).toContain("impossible_travel");
    expect(out).not.toContain("rapid_repeat_fueling"); // superseded, never double-shown
  });
  it("a feasible pair stays silent; pins under 60 mi apart never fire (pin-noise guard)", () => {
    const feasible = ctx({
      txn: fillAt("2026-06-10T17:00:00Z", 41.14, -104.82),
      previousTxn: { ...fillAt("2026-06-10T14:00:00Z", 39.74, -104.99), id: "prev", odometer: 99850 },
    });
    expect(ids(feasible)).not.toContain("impossible_travel");
    const near = ctx({
      txn: fillAt("2026-06-10T17:00:00Z", 41.14, -104.82),
      previousTxn: { ...fillAt("2026-06-10T16:55:00Z", 41.5, -104.82), id: "prev", odometer: 99990 }, // ~25 mi in 5 min but < 60 mi
    });
    expect(ids(near)).not.toContain("impossible_travel");
  });
});

describe("WP-BEH — distance-tier location_mismatch", () => {
  it("same-state but far from the station now fires, tiered by distance", () => {
    const near = runAllRules(ctx({ truckToStationMiles: 40 })).find((r) => r.ruleId === "location_mismatch");
    expect(near).toBeTruthy();
    expect(near!.severity).toBe("medium");
    const far = runAllRules(ctx({ truckToStationMiles: 150 })).find((r) => r.ruleId === "location_mismatch");
    expect(far!.severity).toBe("high");
  });
  it("inside the threshold, on a suspect station pin, or without a reliable instant → silent", () => {
    expect(ids(ctx({ truckToStationMiles: 10 }))).not.toContain("location_mismatch");
    expect(ids(ctx({ truckToStationMiles: 40, locationEvidence: { dataQuality: "station_coordinate_suspect" } }))).not.toContain("location_mismatch");
    expect(ids(ctx({ truckToStationMiles: 40, txn: txn({ timeConfirmed: false }) }))).not.toContain("location_mismatch");
  });
  it("the state-level mismatch still fires exactly as before", () => {
    expect(ids(ctx({ samsaraLocationMatched: false }))).toContain("location_mismatch");
  });
});

describe("WP-BEH — precision-scaled tank_fill_short + chronic shortfall", () => {
  it("a clean sensor (tight sigma) tightens the tolerance: a 25-gal short on 100 gal now fires", () => {
    const clean: VehicleView = { ...reliable, tankRatioSigma: 0.02 }; // 3σ=6% → clamped to 8% → tol max(15, 8)
    const c = ctx({ vehicle: clean, txn: txn({ gallons: 100 }), tankFillShortGal: 25, tankObservedRiseGal: 75 });
    expect(ids(c)).toContain("tank_fill_short");
    // Same short on an unlearned truck stays inside the legacy 30% blanket → silent (unchanged).
    const legacy = ctx({ vehicle: reliable, txn: txn({ gallons: 100 }), tankFillShortGal: 25, tankObservedRiseGal: 75 });
    expect(ids(legacy)).not.toContain("tank_fill_short");
  });
  it("a noisy sensor keeps the wide band (sigma never widens beyond 30%, never tightens below 8%)", () => {
    const noisy: VehicleView = { ...reliable, tankRatioSigma: 0.2 }; // 3σ=60% → clamped to 30%
    const c = ctx({ vehicle: noisy, txn: txn({ gallons: 100 }), tankFillShortGal: 25, tankObservedRiseGal: 75 });
    expect(ids(c)).not.toContain("tank_fill_short");
  });
  it("chronic shortfall fires on a persistent one-direction residual across the window", () => {
    const clean: VehicleView = { ...reliable, tankRatioSigma: 0.03 };
    // 8 fills, 800 gal billed, 70 gal cumulative short — each fill's ~9 gal short is inside per-fill tolerance.
    const c = ctx({ vehicle: clean, tankResidualWindow: { fills: 8, sumShortGal: 70, totalBilledGal: 800 } });
    const fired = runAllRules(c).find((r) => r.ruleId === "tank_chronic_short");
    expect(fired).toBeTruthy();
    expect(fired!.severity).toBe("high");
  });
  it("symmetric noise (residual ≈ 0), few fills, or an unreliable sensor stay silent", () => {
    const clean: VehicleView = { ...reliable, tankRatioSigma: 0.03 };
    expect(ids(ctx({ vehicle: clean, tankResidualWindow: { fills: 8, sumShortGal: 5, totalBilledGal: 800 } }))).not.toContain("tank_chronic_short");
    expect(ids(ctx({ vehicle: clean, tankResidualWindow: { fills: 4, sumShortGal: 70, totalBilledGal: 400 } }))).not.toContain("tank_chronic_short");
    expect(ids(ctx({ vehicle: { ...vehicle, tankRatioSigma: 0.03 }, tankResidualWindow: { fills: 8, sumShortGal: 70, totalBilledGal: 800 } }))).not.toContain("tank_chronic_short"); // not learned-reliable
  });
});

describe("WP-BEH — cost line-math integrity (visible fact, never a case alone)", () => {
  it("a material total-vs-line mismatch FIRES (persists in the why-surface) but stays a clear case", () => {
    // 90 gal × $3.90 = $351; billed $450 → $99 off. Audit fix: weight 10 (was suppressed weight-0,
    // which filtered it out before persistence — invisible everywhere).
    const out = runAllRules(ctx({ txn: txn({ totalCost: 450 }) }));
    const fired = out.find((r) => r.ruleId === "cost_line_mismatch");
    expect(fired).toBeTruthy();
    expect(fired!.severity).toBe("low");
    expect(correlateSignals([fired!]).level).toBe("clear"); // weight 10 ≪ 60 — never a case alone
  });
  it("fees/rounding inside max($5, 2%) never fire", () => {
    expect(ids(ctx({ txn: txn({ totalCost: 354 }) }))).not.toContain("cost_line_mismatch"); // $3 off
    expect(ids(ctx())).not.toContain("cost_line_mismatch"); // exact
  });
});

describe("WP-BEH — driver-not-working from the ELD logbook", () => {
  it("fires from the ELD source alone, from TMS alone, and reports the source", () => {
    const eld = runAllRules(ctx({ driverOffDutyAtFill: true })).find((r) => r.ruleId === "fuel_while_driver_home");
    expect(eld).toBeTruthy();
    expect(eld!.evidence.source).toBe("eld");
    const tms = runAllRules(ctx({ driverHomeAtFill: true })).find((r) => r.ruleId === "fuel_while_driver_home");
    expect(tms!.evidence.source).toBe("tms");
    expect(ids(ctx({}))).not.toContain("fuel_while_driver_home");
  });
});

// ── 2026-08 chronic-short hardening (unit-737 field case) ─────────────────────────────────────────
describe("tank_chronic_short — majority-direction guard (marginal sums stop re-flagging)", () => {
  const clean: VehicleView = { ...reliable, tankRatioSigma: 0.042 };
  it("a total dragged over the line by a minority of short fills does NOT fire", () => {
    // 7 fills, 4 short (57%) — below the 70% majority floor even though the sum clears the threshold.
    const c = ctx({ vehicle: clean, tankResidualWindow: { fills: 7, sumShortGal: 58, totalBilledGal: 874, shortFills: 4 } });
    expect(ids(c)).not.toContain("tank_chronic_short");
  });
  it("a genuine persistent pattern (most fills short) still fires", () => {
    const c = ctx({ vehicle: clean, tankResidualWindow: { fills: 7, sumShortGal: 58, totalBilledGal: 874, shortFills: 6 } });
    expect(ids(c)).toContain("tank_chronic_short");
  });
  it("windows without the shortFills count (legacy shape) behave as before", () => {
    const c = ctx({ vehicle: clean, tankResidualWindow: { fills: 7, sumShortGal: 58, totalBilledGal: 874 } });
    expect(ids(c)).toContain("tank_chronic_short");
  });
});
