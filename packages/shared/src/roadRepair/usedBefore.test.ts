import { describe, expect, it } from "vitest";
import { summariseUsedBefore, type RepairAtLocationRow } from "./usedBefore.js";

const CODES: Record<string, string> = {
  COMP_BRAKE: "013-001-001", // brakes
  COMP_ABS: "013-005-001",   // brakes, another component of the same system
  COMP_LAMP: "034-002-001",  // lighting
  COMP_TIRE: "017-001-001",  // tires
  COMP_TOW: "TOW",           // FleetPal's own code, measured on 40 outside repairs (plan §1.5)
};
const codeOf = (id: string) => CODES[id] ?? null;

const row = (over: Partial<RepairAtLocationRow>): RepairAtLocationRow => ({
  vendor_location_id: "LOC_KNI", work_order_id: "WO", reference_number: null, completed: "2026-10-01T12:00:00Z",
  amount: 100, component_ids: [], later_component_ids: [], ...over,
});


describe("summariseUsedBefore — what a store has fixed for us", () => {
  it("groups by store and by system, most repairs first", () => {
    const [kni] = summariseUsedBefore([
      row({ work_order_id: "A", component_ids: ["COMP_BRAKE"], completed: "2026-08-01T00:00:00Z" }),
      row({ work_order_id: "B", component_ids: ["COMP_ABS"], completed: "2026-10-01T00:00:00Z" }),
      row({ work_order_id: "C", component_ids: ["COMP_TIRE"], completed: "2026-09-01T00:00:00Z" }),
    ], codeOf);
    expect(kni!.repairs).toBe(3);
    expect(kni!.lastAt).toBe("2026-10-01T00:00:00Z");
    expect(kni!.systems.map((s) => [s.system, s.repairs])).toEqual([["013", 2], ["017", 1]]);
    expect(kni!.systems[0]!.lastAt).toBe("2026-10-01T00:00:00Z");
  });

  it("⚠ a repair that touched two systems counts under each — a brake job that also replaced a lamp", () => {
    const [kni] = summariseUsedBefore([row({ component_ids: ["COMP_BRAKE", "COMP_LAMP"] })], codeOf);
    expect(kni!.repairs).toBe(1);
    expect(kni!.systems.map((s) => s.system).sort()).toEqual(["013", "034"]);
  });

  it("⚠ a comeback is the same SYSTEM again within the window — not any later work on the unit", () => {
    const [kni] = summariseUsedBefore([
      row({ work_order_id: "A", component_ids: ["COMP_BRAKE"], later_component_ids: ["COMP_ABS"] }), // brakes again: comeback
      row({ work_order_id: "B", component_ids: ["COMP_TIRE"], later_component_ids: ["COMP_LAMP"] }),  // lamps later: not a tire comeback
    ], codeOf);
    expect(kni!.systems.find((s) => s.system === "013")!.comebacks).toBe(1);
    expect(kni!.systems.find((s) => s.system === "017")!.comebacks).toBe(0);
  });

  it("the median is what we paid that store per repair; an odd and an even count", () => {
    const odd = summariseUsedBefore([100, 640, 300].map((amount, i) => row({ work_order_id: `W${i}`, amount, component_ids: ["COMP_BRAKE"] })), codeOf);
    expect(odd[0]!.systems[0]!.medianAmount).toBe(300);
    const even = summariseUsedBefore([100, 641].map((amount, i) => row({ work_order_id: `W${i}`, amount, component_ids: ["COMP_BRAKE"] })), codeOf);
    expect(even[0]!.systems[0]!.medianAmount).toBe(370.5);
  });

  it("an amount that arrives as a numeric string is a number; a missing one is left out, not a zero", () => {
    const [kni] = summariseUsedBefore([
      row({ work_order_id: "A", amount: "640.00", component_ids: ["COMP_BRAKE"] }),
      row({ work_order_id: "B", amount: null, component_ids: ["COMP_BRAKE"] }),
    ], codeOf);
    expect(kni!.systems[0]!.medianAmount).toBe(640);
    expect(kni!.systems[0]!.repairs).toBe(2);
  });

  it("a repair whose components do not resolve is still a repair — under 'unknown', never a comeback", () => {
    const [kni] = summariseUsedBefore([row({ component_ids: ["COMP_GONE"], later_component_ids: ["COMP_GONE"] })], codeOf);
    expect(kni!.systems).toEqual([{ system: "unknown", repairs: 1, lastAt: "2026-10-01T12:00:00Z", medianAmount: 100, comebacks: 0 }]);
  });

  it("FleetPal's own letter codes are systems too — a tow is a repair a store did for us", () => {
    const [kni] = summariseUsedBefore([row({ component_ids: ["COMP_TOW"] })], codeOf);
    expect(kni!.systems.map((s) => s.system)).toEqual(["TOW"]);
  });

  it("no rows → no stores", () => {
    expect(summariseUsedBefore([], codeOf)).toEqual([]);
  });
});
