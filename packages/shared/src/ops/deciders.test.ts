import { describe, expect, it } from "vitest";
import { USER_ROLES } from "../constants.js";
import { callerCanManage } from "../auth.js";
import { FOLLOW_UP_CATEGORIES } from "../followUpRules.js";
import { FOLLOW_UP_CATEGORY_SECTION } from "../followUpDesks.js";
import { canDecideHeldAction, heldActionSection } from "./deciders.js";

const ME = "00000000-0000-4000-8000-000000000031";
const who = (role: (typeof USER_ROLES)[number], sections: Record<string, string> | null = null) => ({ role, sections: sections as never, userId: ME });

describe("canDecideHeldAction — Q-ORC23", () => {
  it("is the managers of the desk's section for every role and category, read off the matrix, never a list", () => {
    for (const category of FOLLOW_UP_CATEGORIES) {
      expect(heldActionSection(category)).toBe(FOLLOW_UP_CATEGORY_SECTION[category]);
      for (const role of USER_ROLES) {
        expect(canDecideHeldAction(who(role), { caseCategory: category, principal: "policy:idling" })).toBe(callerCanManage(role, FOLLOW_UP_CATEGORY_SECTION[category], null));
      }
    }
  });

  it("a safety manager decides a safety case and not a maintenance one; a technician the reverse; an admin both", () => {
    const p = { principal: "policy:x" };
    expect(canDecideHeldAction(who("safety_manager"), { caseCategory: "safety", ...p })).toBe(true);
    expect(canDecideHeldAction(who("safety_manager"), { caseCategory: "maintenance", ...p })).toBe(false);
    expect(canDecideHeldAction(who("technician"), { caseCategory: "maintenance", ...p })).toBe(true);
    expect(canDecideHeldAction(who("technician"), { caseCategory: "compliance", ...p })).toBe(false);
    for (const c of FOLLOW_UP_CATEGORIES) expect(canDecideHeldAction(who("admin"), { caseCategory: c, ...p })).toBe(true);
  });

  it("respects the member's own claim and never lets the preparer approve their own", () => {
    expect(canDecideHeldAction(who("technician", { safety: "manage" }), { caseCategory: "safety", principal: null })).toBe(true);
    expect(canDecideHeldAction(who("safety_manager", { safety: "view" }), { caseCategory: "safety", principal: null })).toBe(false);
    expect(canDecideHeldAction(who("admin"), { caseCategory: "safety", principal: `user:${ME}` })).toBe(false);
    expect(canDecideHeldAction(who("admin"), { caseCategory: "safety", principal: "user:00000000-0000-4000-8000-000000000099" })).toBe(true);
  });
});
