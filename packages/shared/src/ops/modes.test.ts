import { describe, expect, it } from "vitest";
import {
  OPS_PROMOTION_RULES,
  effectiveMode,
  orgPlaybookMode,
  playbookCeiling,
  policyPrincipal,
  promotionVerdict,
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

  it("an empty pilot list applies the org mode fleet-wide", () => {
    expect(effectiveMode(base)).toBe("act");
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
    expect(effectiveMode({ ...base, actionRisk: "money" })).toBe("confirm");
    expect(effectiveMode({ ...base, actionRisk: "irreversible" })).toBe("confirm");
    expect(effectiveMode({ ...base, actionRisk: "read" })).toBe("act");
  });

  it("an org-level subject (no vehicle) ignores pilot and holdout lists", () => {
    expect(effectiveMode({ ...base, vehicleId: null, pilotVehicleIds: ["v-pilot"], holdoutVehicleIds: ["v-x"] })).toBe("act");
  });
});

const enough: OpsPromotionEvidence = { reviewed: 100, real: 95, confirmed: 100, approvedUnchanged: 98, harmful: 0 };

describe("promotionVerdict (D-ORC11, Q-ORC6)", () => {
  it("going down is always allowed, with no evidence at all", () => {
    const none = { reviewed: 0, real: 0, confirmed: 0, approvedUnchanged: 0, harmful: 3 };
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
    const v = promotionVerdict("watch", "act", { reviewed: 0, real: 0, confirmed: 0, approvedUnchanged: 0, harmful: 0 }, "act");
    expect(v).toEqual({ allowed: false, refusals: ["skips_a_rung", "too_few_confirmed", "unchanged_rate_below_threshold"] });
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
    expect(promotionVerdict("confirm", "act", enough, "act", ["reviewed", "real"])).toEqual({ allowed: true });
    expect(promotionVerdict("off", "watch", enough, "act", ["reviewed", "real", "harmful"])).toEqual({ allowed: true });
    expect(promotionVerdict("act", "watch", enough, "act", ["harmful"])).toEqual({ allowed: true });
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
