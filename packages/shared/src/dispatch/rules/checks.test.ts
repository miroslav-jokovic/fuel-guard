import { describe, expect, it } from "vitest";
import { HOS_CLOCK_FRESH_MS, type HosClockFact, type HosDriverFacts } from "../hours/hosTripPlan.js";
import type { TruckState } from "../research/truckState.js";
import { unknownAnswer, type UnitAnswer } from "../unit.js";
import { freshInputs, rulesAgain } from "./checks.js";
import type { Eligibility } from "./eligibility.js";

// Planted: made-up ids.
const result = (answers: Record<string, "pass" | "fail" | "unknown">, over: Partial<Eligibility> = {}): Eligibility => {
  const rules = Object.entries(answers).map(([rule, answer]) => ({ rule, kind: "hard" as const, answer, fact: `${rule}: ${answer}` }));
  const missingFacts = rules.filter((r) => r.answer === "unknown").map((r) => r.rule);
  const anyFail = rules.some((r) => r.answer === "fail");
  return {
    truckUnitNumber: "T1",
    loadId: "L1",
    rules,
    eligible: !anyFail && missingFacts.length === 0,
    passesWhereKnown: !anyFail,
    missingFacts,
    notChecked: [],
    ...over,
  };
};

describe("CHK-4 — LOG-3's rules run again", () => {
  it("clean: nothing changed and the fresh pair is eligible", () => {
    expect(rulesAgain(result({ hours: "pass", shop: "pass" }), result({ hours: "pass", shop: "pass" }))).toEqual({
      passed: true,
      changed: [],
      missingFacts: [],
    });
  });

  it("planted violation: the shop rule fails at check time — the check fails and names the change", () => {
    const r = rulesAgain(result({ hours: "pass", shop: "pass" }), result({ hours: "pass", shop: "fail" }));
    expect(r.passed).toBe(false);
    expect(r.changed).toEqual([{ rule: "shop", was: "pass", now: "fail", fact: "shop: fail" }]);
  });

  it("a fact gone missing at check time fails the check (D-DSW14) and is named", () => {
    const r = rulesAgain(result({ hours: "pass" }), result({ hours: "unknown" }));
    expect(r).toMatchObject({ passed: false, missingFacts: ["hours"] });
  });

  it("refuses to compare two different pairs", () => {
    expect(() => rulesAgain(result({ hours: "pass" }), result({ hours: "pass" }, { loadId: "L2" }))).toThrow(/L2/);
  });
});

const clock = (fetchedAt: string): HosClockFact => ({
  dutyStatus: "off_duty",
  driveLeftMs: 0,
  shiftLeftMs: 0,
  breakLeftMs: 0,
  cycleLeftMs: 0,
  cycleTomorrowMs: null,
  cycleStartedAt: null,
  fetchedAt,
});
const facts = (c: UnitAnswer<HosClockFact>, driverId = "d1"): HosDriverFacts => ({
  driverId,
  clock: c,
  dutyPeriods: [],
  logTimeZone: unknownAnswer("U63"),
});

const NOW = new Date("2027-03-10T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const truck = {} as TruckState; // the rule reads only whether RES-1 answered

describe("CHK-6 — our own inputs are fresh", () => {
  const fresh = { truck, drivers: [facts(clock(ago(60_000)))], booked: { next: null, read: ["mcleod" as const] } };

  it("clean: every input fresh", () => {
    expect(freshInputs(fresh, NOW)).toEqual({ fresh: true, stale: [] });
  });

  it("the clock bound is HOURS' own: exactly 15 minutes old is fresh, a millisecond more is stale", () => {
    expect(freshInputs({ ...fresh, drivers: [facts(clock(ago(HOS_CLOCK_FRESH_MS)))] }, NOW).fresh).toBe(true);
    const r = freshInputs({ ...fresh, drivers: [facts(clock(ago(HOS_CLOCK_FRESH_MS + 1)))] }, NOW);
    expect(r.fresh).toBe(false);
    expect(r.stale[0]).toMatch(/driver d1's clock is 900 s old/);
  });

  it("a team: one stale clock makes the proposal stale", () => {
    expect(freshInputs({ ...fresh, drivers: [facts(clock(ago(1000))), facts(clock(ago(HOS_CLOCK_FRESH_MS + 1)), "d2")] }, NOW).stale).toHaveLength(1);
  });

  it.each([
    ["no position (RES-1 unknown)", { truck: unknownAnswer("truck T1: no position") }, /truck: truck T1: no position/],
    ["no clock at all", { drivers: [facts(unknownAnswer("no clock"))] }, /hours: driver d1: no clock/],
    ["no driver's clock read", { drivers: [] }, /no driver's clock/],
    ["the mirror cannot be seen to be current (RES-7 unknown)", { booked: unknownAnswer("quiet window not measured (U46)") }, /next commitment/],
  ])("planted stale input: %s", (_name, over, why) => {
    const r = freshInputs({ ...fresh, ...over } as Parameters<typeof freshInputs>[0], NOW);
    expect(r.fresh).toBe(false);
    expect(r.stale.join("; ")).toMatch(why);
  });
});
