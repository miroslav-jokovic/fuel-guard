import { describe, expect, it } from "vitest";
import { componentChoices, pickComponent } from "./vmrsPick.js";

const codes = new Map<string, string | null>([["c-tow", "TOW-000-000"], ["c-brake", "013-001-001"], ["c-gone", null], ["c-odd", "not a code"]]);
const jobs = [{ componentId: "c-brake" }, { componentId: "c-tow" }, { componentId: "c-brake" }, { componentId: "c-gone" }, { componentId: "c-odd" }, { componentId: null }];

describe("componentChoices", () => {
  it("lists each code the fleet's jobs carried, most used first, and leaves out what did not resolve to a code", () => {
    expect(componentChoices(jobs, codes)).toEqual([
      { code: "013-001-001", componentId: "c-brake", uses: 2 },
      { code: "TOW-000-000", componentId: "c-tow", uses: 1 },
    ]);
  });
});

describe("pickComponent", () => {
  const choices = componentChoices(jobs, codes);

  it("maps a proposed code in our table to FleetPal's component id", () => {
    expect(pickComponent(" tow-000-000 ", choices)).toEqual({ kind: "component", code: "TOW-000-000", componentId: "c-tow" });
  });

  it("hands off a code this fleet never used, a proposal that is not a code, and no proposal", () => {
    expect(pickComponent("013-002-001", choices)).toEqual({ kind: "hand_off", reason: "not_in_our_table" });
    expect(pickComponent("brakes", choices)).toEqual({ kind: "hand_off", reason: "not_a_vmrs_code" });
    expect(pickComponent(null, choices)).toEqual({ kind: "hand_off", reason: "no_component" });
  });
});
