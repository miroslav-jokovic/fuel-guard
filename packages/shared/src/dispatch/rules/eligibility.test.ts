import { describe, expect, it } from "vitest";
import type { HosTripPlan } from "../hours/hosTripPlan.js";
import type { DriverFile } from "../research/driverFile.js";
import type { ShopDue } from "../research/unitShop.js";
import { unknownAnswer } from "../unit.js";
import { eligibility } from "./eligibility.js";
import { ELIGIBILITY_RULES, type EligibilityInput } from "./eligibilityRules.js";

// Every fixture is planted: made-up ids, no real driver, truck or load.
const DELIVERY = "2027-03-10T22:00:00Z"; // delivery day (UTC) 2027-03-10

const plan = (reachesEveryStop: boolean): HosTripPlan => ({
  stops: [],
  pauses: [],
  reachesEveryStop,
  hoursLeftAfter: [],
  cycleChecks: [],
  factsNotUsed: [],
  stopTimesBasis: "planted",
});

const driver = (over: Partial<DriverFile> = {}): DriverFile => ({
  driverId: "d1",
  cdlGoodUntil: "2028-01-01",
  medicalCardGoodUntil: "2028-01-01",
  endorsements: [{ code: "H", goodUntil: "2028-01-01" }],
  twicGoodUntil: "2028-01-01",
  restrictions: [],
  clearedForDispatch: true,
  ...over,
});

const nothingDue: ShopDue = { annual: null, pmDue: [], openWorkOrder: false };

const clean = (over: Partial<EligibilityInput> = {}): EligibilityInput => ({
  truckUnitNumber: "T1",
  loadId: "L1",
  hours: plan(true),
  trailer: { trailerId: "tr1", unitNumber: "TR1", type: "dry_van", lengthFt: 53 },
  loadTrailerTypes: ["dry_van", "reefer"],
  loadLengthFt: 53,
  loadWeightLbs: 40_000,
  companyMaxWeightLbs: 45_000,
  requirements: [],
  drivers: { drivers: [driver()] },
  shop: { outOfService: false, truck: nothingDue, trailer: nothingDue },
  booked: { next: null, read: ["mcleod"] },
  broker: { brokerAuthorityActive: true, bondOnFile: true },
  deliveryBy: DELIVERY,
  tripMiles: 600,
  ...over,
});

const answerOf = (input: EligibilityInput, rule: string) => eligibility(input).rules.find((r) => r.rule === rule);

describe("LOG-3 — a clean pair", () => {
  it("passes every rule, is eligible, and names nothing missing", () => {
    const e = eligibility(clean());
    expect(e.rules.map((r) => r.answer)).toEqual(ELIGIBILITY_RULES.map(() => "pass"));
    expect(e).toMatchObject({ eligible: true, passesWhereKnown: true, missingFacts: [], notChecked: [] });
  });

  it("answers every rule of the table, in its order, each with a fact", () => {
    const e = eligibility(clean());
    expect(e.rules.map((r) => r.rule)).toEqual(ELIGIBILITY_RULES.map((r) => r.id));
    for (const r of e.rules) expect(r.fact.length).toBeGreaterThan(0);
  });
});

describe("LOG-3 — a hard rule's unknown removes the pair and is counted (D-DSW14, D-DSW92, D-DSW98)", () => {
  it("unknown hours: not eligible, still passes where known, the fact named", () => {
    const e = eligibility(clean({ hours: unknownAnswer("clock older than 15 minutes") }));
    expect(e).toMatchObject({ eligible: false, passesWhereKnown: true, missingFacts: ["hours"] });
    expect(answerOf(clean({ hours: unknownAnswer("clock older than 15 minutes") }), "hours")?.fact).toMatch(/clock older/);
  });

  it("a fail is not eligible and does not pass where known", () => {
    expect(eligibility(clean({ hours: plan(false) }))).toMatchObject({ eligible: false, passesWhereKnown: false, missingFacts: [] });
  });
});

describe("LOG-3 — a general rule with no data is a named gap, not a removal (D-DSW71)", () => {
  it("unknown weight limit: still eligible, listed as not checked", () => {
    const e = eligibility(clean({ companyMaxWeightLbs: unknownAnswer("no company rule typed for dry_van") }));
    expect(e).toMatchObject({ eligible: true, notChecked: ["weight"], missingFacts: [] });
  });

  it("licence restrictions as 360 holds them today (always unknown, M21): eligible, not checked", () => {
    const e = eligibility(clean({ drivers: { drivers: [driver({ restrictions: unknownAnswer("not recorded (M21)") })] } }));
    expect(e).toMatchObject({ eligible: true, notChecked: ["licence_restrictions"] });
  });

  it("a general rule that FAILS still removes the pair", () => {
    expect(eligibility(clean({ loadWeightLbs: 46_000 })).eligible).toBe(false);
  });
});

describe("LOG-3 rule by rule — each boundary on both sides", () => {
  it("hours", () => {
    expect(answerOf(clean({ hours: plan(true) }), "hours")?.answer).toBe("pass");
    expect(answerOf(clean({ hours: plan(false) }), "hours")?.answer).toBe("fail");
  });

  it("trailer type: in the load's list, not in it, either side unknown", () => {
    expect(answerOf(clean({ loadTrailerTypes: ["reefer"] }), "trailer_type")?.answer).toBe("fail");
    expect(answerOf(clean({ trailer: unknownAnswer("no single meaning until DSW-P0b") }), "trailer_type")?.answer).toBe("unknown");
    expect(answerOf(clean({ loadTrailerTypes: unknownAnswer("U65") }), "trailer_type")?.answer).toBe("unknown");
  });

  it("trailer length: equal passes, a foot short fails, none stated passes, unknown length is unknown", () => {
    expect(answerOf(clean({ loadLengthFt: 53 }), "trailer_length")?.answer).toBe("pass");
    expect(answerOf(clean({ loadLengthFt: 54 }), "trailer_length")?.answer).toBe("fail");
    expect(answerOf(clean({ loadLengthFt: null }), "trailer_length")?.answer).toBe("pass");
    const noLength = clean({ trailer: { trailerId: "tr1", unitNumber: "TR1", type: "dry_van", lengthFt: unknownAnswer("M20") } });
    expect(answerOf(noLength, "trailer_length")?.answer).toBe("unknown");
  });

  it("weight: at the limit passes, a pound over fails", () => {
    expect(answerOf(clean({ loadWeightLbs: 45_000 }), "weight")?.answer).toBe("pass");
    expect(answerOf(clean({ loadWeightLbs: 45_001 }), "weight")?.answer).toBe("fail");
  });

  describe("endorsements", () => {
    const hazmat = { requirements: ["hazmat"] as const };
    it("a load needing none passes even with no endorsement on file", () => {
      expect(answerOf(clean({ drivers: { drivers: [driver({ endorsements: unknownAnswer("none on file (M9)") })] } }), "endorsements")?.answer).toBe("pass");
    });
    it("hazmat with none on file is unknown — such loads are left out today (D-DSW14, M9)", () => {
      const i = clean({ ...hazmat, drivers: { drivers: [driver({ endorsements: unknownAnswer("none on file (M9)") })] } });
      expect(answerOf(i, "endorsements")?.answer).toBe("unknown");
      expect(eligibility(i).eligible).toBe(false);
    });
    it("hazmat: H passes, X passes, N alone fails", () => {
      expect(answerOf(clean({ ...hazmat }), "endorsements")?.answer).toBe("pass");
      expect(answerOf(clean({ ...hazmat, drivers: { drivers: [driver({ endorsements: [{ code: "X", goodUntil: null }] })] } }), "endorsements")?.answer).toBe("pass");
      expect(answerOf(clean({ ...hazmat, drivers: { drivers: [driver({ endorsements: [{ code: "N", goodUntil: null }] })] } }), "endorsements")?.answer).toBe("fail");
    });
    it("good on the delivery day passes; lapsing the day before fails", () => {
      const on = clean({ ...hazmat, drivers: { drivers: [driver({ endorsements: [{ code: "H", goodUntil: "2027-03-10" }] })] } });
      const before = clean({ ...hazmat, drivers: { drivers: [driver({ endorsements: [{ code: "H", goodUntil: "2027-03-09" }] })] } });
      expect(answerOf(on, "endorsements")?.answer).toBe("pass");
      expect(answerOf(before, "endorsements")?.answer).toBe("fail");
    });
    it("a team needs it on BOTH drivers", () => {
      const i = clean({ ...hazmat, drivers: { drivers: [driver(), driver({ driverId: "d2", endorsements: [{ code: "N", goodUntil: null }] })] } });
      expect(answerOf(i, "endorsements")?.fact).toMatch(/d2/);
    });
    it("TWIC: good through delivery passes, lapsed fails, none on file unknown, on file with no date passes", () => {
      const twic = { requirements: ["twic"] as const };
      expect(answerOf(clean({ ...twic }), "endorsements")?.answer).toBe("pass");
      expect(answerOf(clean({ ...twic, drivers: { drivers: [driver({ twicGoodUntil: "2027-03-09" })] } }), "endorsements")?.answer).toBe("fail");
      expect(answerOf(clean({ ...twic, drivers: { drivers: [driver({ twicGoodUntil: unknownAnswer("no TWIC on file") })] } }), "endorsements")?.answer).toBe("unknown");
      expect(answerOf(clean({ ...twic, drivers: { drivers: [driver({ twicGoodUntil: null })] } }), "endorsements")?.answer).toBe("pass");
    });
    it("tanker: N passes, H alone fails", () => {
      expect(answerOf(clean({ requirements: ["tanker"], drivers: { drivers: [driver({ endorsements: [{ code: "N", goodUntil: null }] })] } }), "endorsements")?.answer).toBe("pass");
      expect(answerOf(clean({ requirements: ["tanker"] }), "endorsements")?.answer).toBe("fail");
    });
  });

  it("team: two drivers pass, one fails, not asked passes", () => {
    expect(answerOf(clean({ requirements: ["team"], drivers: { drivers: [driver(), driver({ driverId: "d2" })] } }), "team")?.answer).toBe("pass");
    expect(answerOf(clean({ requirements: ["team"] }), "team")?.answer).toBe("fail");
    expect(answerOf(clean(), "team")?.answer).toBe("pass");
  });

  it("tarps and port: asked is unknown (no fact held), not asked passes", () => {
    expect(answerOf(clean({ requirements: ["tarp"] }), "tarps")?.answer).toBe("unknown");
    expect(answerOf(clean({ requirements: ["port"] }), "port")?.answer).toBe("unknown");
    expect(answerOf(clean(), "tarps")?.answer).toBe("pass");
    expect(answerOf(clean(), "port")?.answer).toBe("pass");
  });

  it("credentials: good on the delivery day passes, the day before fails, none on file unknown", () => {
    expect(answerOf(clean({ drivers: { drivers: [driver({ cdlGoodUntil: "2027-03-10" })] } }), "credentials")?.answer).toBe("pass");
    expect(answerOf(clean({ drivers: { drivers: [driver({ medicalCardGoodUntil: "2027-03-09" })] } }), "credentials")?.answer).toBe("fail");
    expect(answerOf(clean({ drivers: { drivers: [driver({ cdlGoodUntil: unknownAnswer("no CDL in the DQ file") })] } }), "credentials")?.answer).toBe("unknown");
  });

  it("credentials: the delivery day is the UTC day, so a late-evening US delivery is checked against the later day", () => {
    // 2027-03-10 20:00 Central is 2027-03-11 02:00 UTC: a card good until 03-10 does not pass.
    const i = clean({ deliveryBy: "2027-03-11T02:00:00Z", drivers: { drivers: [driver({ cdlGoodUntil: "2027-03-10" })] } });
    expect(answerOf(i, "credentials")?.answer).toBe("fail");
  });

  it("cleared for dispatch: a blocked driver fails, and the reason is never in the fact (D-DSW70)", () => {
    const v = answerOf(clean({ drivers: { drivers: [driver({ clearedForDispatch: false })] } }), "cleared_for_dispatch");
    expect(v).toMatchObject({ answer: "fail", fact: "cleared for dispatch: driver d1 is not" });
  });

  it("no driver seated: every driver rule is unknown", () => {
    const i = clean({ drivers: unknownAnswer("truck T1: no driver seated") });
    for (const rule of ["credentials", "cleared_for_dispatch", "licence_restrictions"]) expect(answerOf(i, rule)?.answer).toBe("unknown");
  });

  describe("shop", () => {
    const warn = (over: object) => ({ unit: "truck" as const, kind: "six_month" as const, verdict: "due" as const, dueOn: null, milesLeft: null, ...over });
    it("out of service fails", () => {
      expect(answerOf(clean({ shop: { outOfService: true, truck: nothingDue, trailer: null } }), "shop")?.answer).toBe("fail");
    });
    it("due the day after delivery passes; due on the delivery day fails; overdue fails", () => {
      const at = (w: object) => clean({ shop: { outOfService: false, truck: { ...nothingDue, pmDue: [warn(w)] }, trailer: null } });
      expect(answerOf(at({ dueOn: "2027-03-11" }), "shop")?.answer).toBe("pass");
      expect(answerOf(at({ dueOn: "2027-03-10" }), "shop")?.answer).toBe("fail");
      expect(answerOf(at({ verdict: "overdue" }), "shop")?.answer).toBe("fail");
    });
    it("due in miles: exactly the trip passes, a mile short fails", () => {
      const at = (milesLeft: number) => clean({ shop: { outOfService: false, truck: { ...nothingDue, pmDue: [warn({ kind: "oil", milesLeft })] }, trailer: null } });
      expect(answerOf(at(600), "shop")?.answer).toBe("pass");
      expect(answerOf(at(599), "shop")?.answer).toBe("fail");
    });
    it("the trailer's annual due before delivery fails; a trailer not matched in FleetPal is unknown", () => {
      const annual = { ...nothingDue, annual: warn({ unit: "trailer", kind: "annual", dueOn: "2027-03-01" }) };
      expect(answerOf(clean({ shop: { outOfService: false, truck: nothingDue, trailer: annual } }), "shop")?.answer).toBe("fail");
      expect(answerOf(clean({ shop: { outOfService: false, truck: nothingDue, trailer: unknownAnswer("not matched") } }), "shop")?.answer).toBe("unknown");
    });
    it("an open work order alone is not a shop date", () => {
      expect(answerOf(clean({ shop: { outOfService: false, truck: { ...nothingDue, openWorkOrder: true }, trailer: null } }), "shop")?.answer).toBe("pass");
    });
  });

  it("booked: nothing next passes; next starting at delivery fails, a minute after passes; no time is unknown", () => {
    const next = (firstStopAt: string | null) => clean({ booked: { next: { source: "mcleod", loadId: "L9", ref: null, firstStopAt }, read: ["mcleod"] } });
    expect(answerOf(next(DELIVERY), "booked")?.answer).toBe("fail");
    expect(answerOf(next("2027-03-10T22:01:00Z"), "booked")?.answer).toBe("pass");
    expect(answerOf(next(null), "booked")?.answer).toBe("unknown");
    expect(answerOf(clean({ booked: unknownAnswer("mirror quiet window not measured (U46)") }), "booked")?.answer).toBe("unknown");
  });

  it("broker: our own load skips it; no authority fails; no bond fails; unknown is unknown", () => {
    expect(answerOf(clean({ broker: null }), "broker")?.answer).toBe("pass");
    expect(answerOf(clean({ broker: { brokerAuthorityActive: false, bondOnFile: true } }), "broker")?.answer).toBe("fail");
    expect(answerOf(clean({ broker: { brokerAuthorityActive: true, bondOnFile: false } }), "broker")?.answer).toBe("fail");
    expect(answerOf(clean({ broker: unknownAnswer("FMCSA lookup not set up (U18)") }), "broker")?.answer).toBe("unknown");
  });
});
