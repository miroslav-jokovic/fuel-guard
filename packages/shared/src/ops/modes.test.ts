import { describe, expect, it } from "vitest";
import {
  OPS_PROMOTION_RULES,
  effectiveMode,
  orgPlaybookMode,
  playbookCeiling,
  policyPrincipal,
  promotionVerdict,
  wilsonLowerBound,
  type ModeInputs,
  type OpsPromotionEvidence,
} from "./modes.js";

const base: ModeInputs = {
  globalDisabled: false,
  orgMode: "act",
  pilotVehicleIds: [],
  holdoutVehicleIds: [],
  vehicleId: "v-pilot",
  actionRisk: "reversible",
};

describe("effectiveMode (D-ORC11)", () => {
  it("the global kill switch wins over everything", () => {
    expect(effectiveMode({ ...base, globalDisabled: true })).toBe("off");
  });

  it("an empty pilot list is nobody: every vehicle stays in watch (D-ORC34)", () => {
    expect(effectiveMode(base)).toBe("watch");
    expect(effectiveMode({ ...base, orgMode: "confirm" })).toBe("watch");
  });

  it("pilot: all is the explicit fleet-wide act, and the holdout still holds under it", () => {
    expect(effectiveMode({ ...base, pilotAll: true })).toBe("act");
    expect(effectiveMode({ ...base, pilotAll: true, holdoutVehicleIds: ["v-pilot"] })).toBe("watch");
  });

  it("a non-empty pilot list keeps every other vehicle in watch", () => {
    const i = { ...base, pilotVehicleIds: ["v-pilot"] };
    expect(effectiveMode(i)).toBe("act");
    expect(effectiveMode({ ...i, vehicleId: "v-other" })).toBe("watch");
  });

  it("a holdout vehicle is at most watch, even when it is also on the pilot list", () => {
    expect(effectiveMode({ ...base, pilotVehicleIds: ["v-pilot"], holdoutVehicleIds: ["v-pilot"] })).toBe("watch");
  });

  it("never raises a mode: an org in off stays off for a pilot vehicle", () => {
    expect(effectiveMode({ ...base, orgMode: "off", pilotVehicleIds: ["v-pilot"] })).toBe("off");
  });

  it("money and irreversible actions never run above confirm", () => {
    const pilot = { ...base, pilotVehicleIds: ["v-pilot"] };
    expect(effectiveMode({ ...pilot, actionRisk: "money" })).toBe("confirm");
    expect(effectiveMode({ ...pilot, actionRisk: "irreversible" })).toBe("confirm");
    expect(effectiveMode({ ...pilot, actionRisk: "read" })).toBe("act");
  });

  it("an org-level subject (no vehicle) ignores pilot and holdout lists", () => {
    expect(effectiveMode({ ...base, vehicleId: null, pilotVehicleIds: ["v-pilot"], holdoutVehicleIds: ["v-x"] })).toBe("act");
  });
});

const enough: OpsPromotionEvidence = { reviewed: 100, real: 95, reviewedDays: 7, confirmed: 100, approvedUnchanged: 98, confirmedDays: 7, harmful: 0, harmUnchecked: 0 };
const nothing: OpsPromotionEvidence = { reviewed: 0, real: 0, reviewedDays: 0, confirmed: 0, approvedUnchanged: 0, confirmedDays: 0, harmful: 0, harmUnchecked: 0 };

describe("promotionVerdict (D-ORC11, Q-ORC6)", () => {
  it("going down is always allowed, with no evidence at all", () => {
    const none = { ...nothing, harmful: 3 };
    expect(promotionVerdict("act", "off", none, "act")).toEqual({ allowed: true });
    expect(promotionVerdict("confirm", "watch", none, "act")).toEqual({ allowed: true });
  });

  it("off → watch needs nothing, because watch sends nothing", () => {
    expect(promotionVerdict("off", "watch", { ...enough, reviewed: 0, real: 0 }, "act")).toEqual({ allowed: true });
  });

  it("watch → confirm passes at exactly the thresholds and fails one below each", () => {
    expect(promotionVerdict("watch", "confirm", enough, "act")).toEqual({ allowed: true });
    expect(promotionVerdict("watch", "confirm", { ...enough, reviewed: 99, real: 95 }, "act")).toEqual({ allowed: false, refusals: ["too_few_reviewed"] });
    expect(promotionVerdict("watch", "confirm", { ...enough, real: 94 }, "act")).toEqual({ allowed: false, refusals: ["real_rate_below_threshold"] });
  });

  it("confirm → act needs ≥ 98% unchanged AND zero harmful sends", () => {
    expect(promotionVerdict("confirm", "act", enough, "act")).toEqual({ allowed: true });
    expect(promotionVerdict("confirm", "act", { ...enough, approvedUnchanged: 97 }, "act")).toEqual({ allowed: false, refusals: ["unchanged_rate_below_threshold"] });
    expect(promotionVerdict("confirm", "act", { ...enough, harmful: 1 }, "act")).toEqual({ allowed: false, refusals: ["harmful_sends"] });
    expect(OPS_PROMOTION_RULES.confirmToAct.maxHarmful).toBe(0);
  });

  it("refuses skipping a rung, and reports every missing thing at once", () => {
    const v = promotionVerdict("watch", "act", nothing, "act");
    expect(v).toEqual({ allowed: false, refusals: ["skips_a_rung", "too_few_confirmed", "unchanged_rate_below_threshold", "span_too_short"] });
  });

  it("refuses a promotion above the playbook's risk ceiling", () => {
    expect(promotionVerdict("confirm", "act", enough, "confirm")).toEqual({ allowed: false, refusals: ["above_risk_ceiling"] });
  });

  it("refuses evidence that contradicts itself", () => {
    expect(promotionVerdict("watch", "confirm", { ...enough, real: 101 }, "act")).toMatchObject({ allowed: false, refusals: ["evidence_inconsistent"] });
  });

  it("refuses moving to the same mode", () => {
    expect(promotionVerdict("watch", "watch", enough, "act")).toEqual({ allowed: false, refusals: ["same_mode"] });
  });

  it("evidence nothing records is refused as unrecorded, never counted as zero — even when the numbers would pass (ORC-K4b)", () => {
    expect(promotionVerdict("watch", "confirm", enough, "act", ["reviewed", "real"])).toEqual({ allowed: false, refusals: ["evidence_not_recorded"] });
    // Zero harmful sends would PASS confirm → act; unrecorded, it must not.
    expect(promotionVerdict("confirm", "act", enough, "act", ["harmful"])).toEqual({ allowed: false, refusals: ["evidence_not_recorded"] });
    // A rung that does not read the field is not held back by it; going down and off → watch read nothing.
    expect(promotionVerdict("confirm", "act", enough, "act", ["reviewed", "real", "reviewedDays"])).toEqual({ allowed: true });
    expect(promotionVerdict("off", "watch", enough, "act", ["reviewed", "real", "harmful"])).toEqual({ allowed: true });
    expect(promotionVerdict("act", "watch", enough, "act", ["harmful"])).toEqual({ allowed: true });
  });
});

describe("D-ORC32 — the span, harm on both rungs, and the Wilson bound (ORC-K5)", () => {
  it("a sample under seven calendar days is refused on either rung, whatever the rate", () => {
    expect(promotionVerdict("watch", "confirm", { ...enough, reviewed: 400, real: 400, reviewedDays: 6 }, "act")).toEqual({ allowed: false, refusals: ["span_too_short"] });
    expect(promotionVerdict("confirm", "act", { ...enough, confirmedDays: 6 }, "act")).toEqual({ allowed: false, refusals: ["span_too_short"] });
  });

  it("a harmful send or a send nobody could check refuses watch → confirm as well as confirm → act", () => {
    expect(promotionVerdict("watch", "confirm", { ...enough, harmful: 1 }, "act")).toEqual({ allowed: false, refusals: ["harmful_sends"] });
    expect(promotionVerdict("confirm", "act", { ...enough, harmUnchecked: 1 }, "act")).toEqual({ allowed: false, refusals: ["harm_unchecked"] });
  });

  it("95 of 100 reads as at least ~89%: the bound is shown, the threshold is on the rate", () => {
    expect(wilsonLowerBound(95, 100)).toBeCloseTo(0.8883, 3);
    expect(wilsonLowerBound(0, 0)).toBeNull();
    expect(wilsonLowerBound(10, 10)!).toBeLessThan(1);
    expect(promotionVerdict("watch", "confirm", enough, "act")).toEqual({ allowed: true });
  });
});

describe("playbookCeiling", () => {
  it("is the highest any action allows; no actions means watch", () => {
    expect(playbookCeiling([])).toBe("watch");
    expect(playbookCeiling(["money"])).toBe("confirm");
    expect(playbookCeiling(["money", "reversible"])).toBe("act");
  });
});

it("names the policy principal policy:<key>", () => {
  expect(policyPrincipal("idling")).toBe("policy:idling");
});

describe("orgPlaybookMode — the playbook's row under the org cap", () => {
  it("defaults to watch with no row, and no cap leaves the row as it is", () => {
    expect(orgPlaybookMode(null, null)).toBe("watch");
    expect(orgPlaybookMode("act", null)).toBe("act");
  });
  it("the cap only ever lowers", () => {
    expect(orgPlaybookMode("act", "off")).toBe("off");
    expect(orgPlaybookMode("act", "confirm")).toBe("confirm");
    expect(orgPlaybookMode("watch", "act")).toBe("watch");
  });
});
