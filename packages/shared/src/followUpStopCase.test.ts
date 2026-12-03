import { describe, expect, it } from "vitest";
import { FOLLOW_UP_CATEGORIES } from "./followUpRules.js";
import { FOLLOW_UP_CATEGORY_SECTION } from "./followUpDesks.js";
import { playbookOfRuleKey } from "./followUpEscalation.js";
import { playbookCaseLabel } from "./followUpCaseAction.js";
import { driverStopCaseCategory, driverStopCaseLabel, driverStopRuleKey } from "./followUpStopCase.js";

describe("a driver's STOP case (Q-ORC22)", () => {
  it("every category keys its own case, takes its own desk, and reads as a STOP on the desk", () => {
    for (const c of FOLLOW_UP_CATEGORIES) {
      expect(driverStopRuleKey(c)).toBe(`stop:${c}`);
      expect(FOLLOW_UP_CATEGORY_SECTION[driverStopCaseCategory(c)]).toBe(FOLLOW_UP_CATEGORY_SECTION[c]);
      expect(driverStopCaseLabel(driverStopRuleKey(c))).toMatch(/^Replied STOP to [a-z]+ texts$/);
    }
    expect(driverStopCaseLabel("stop:idling")).toBe("Replied STOP to idling texts");
  });

  it("a STOP to an uncategorised text is a compliance case on the safety desk, apart from every category's", () => {
    expect(driverStopRuleKey(null)).toBe("stop:uncategorised");
    expect(driverStopCaseCategory(null)).toBe("compliance");
    expect(FOLLOW_UP_CATEGORY_SECTION[driverStopCaseCategory(null)]).toBe("safety");
    expect(driverStopCaseLabel("stop:uncategorised")).toBe("Replied STOP to our texts");
  });

  it("is no playbook's case: no ladder climbs it and no playbook label names it", () => {
    expect(playbookOfRuleKey(driverStopRuleKey("idling"))).toBeNull();
    expect(playbookCaseLabel(driverStopRuleKey("idling"))).toBeNull();
    expect(driverStopCaseLabel("play:idling")).toBeNull();
    expect(driverStopCaseLabel("stop:fuel")).toBeNull();
  });
});
